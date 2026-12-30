"""Breeze TTS 2 Mandarin cloning for one verified local reference.

The executable, model and upstream inference code come from the selected
local installation. No studio server, network request or audio file output.
"""
import base64
from contextlib import closing
from functools import lru_cache
import json
import os
from pathlib import Path
import re
import sys

HELLO = '喂，听得见吗？我在呢。'
MAX_FRAMES = 300  # 12.5 codec frames/s, at most 24 s per short reply.
WHALE = json.loads(Path(__file__).with_name('style-presets.json').read_text(encoding='utf-8'))['zh']
WHALE_DIRECTION = WHALE['prompt']
WHALE_TONES = WHALE['tones']


def style_text(text, limit):
    if not isinstance(text, str) or len(text) > limit or re.search(r'[\x00-\x1f\x7f<>]', text):
        raise ValueError('style')
    return text.strip()


class VoiceStyle:
    def __init__(self, first, bundled_whale):
        # Only untouched presets inherit the old D direction and temperature.
        # Saving a blank style explicitly chooses plain reference cloning.
        if 'style' not in first:
            self.prompt = WHALE_DIRECTION if bundled_whale else ''
            self.tones = WHALE_TONES if bundled_whale and first.get('emotion') is True else {}
            self.temperature = WHALE['temperature'] if bundled_whale else None
            return
        style = first['style']
        if not isinstance(style, dict):
            raise ValueError('style')
        self.prompt = style_text(style.get('prompt', ''), 240)
        dynamic, tones = style.get('dynamic', False), style.get('tones', {})
        if not isinstance(dynamic, bool) or not isinstance(tones, dict) or tones.keys() - WHALE_TONES.keys():
            raise ValueError('style')
        labels = {key: style_text(value, 160) for key, value in tones.items()}
        self.tones = {key: text for key, text in labels.items() if dynamic and text}
        self.temperature = style.get('temperature')
        if self.temperature is not None and (type(self.temperature) not in (int, float) or
                                             not 0.1 <= self.temperature <= 2.0):
            raise ValueError('temperature')

    def direction(self, tone):
        # The model may select a known cue, never supply instruction text.
        return self.tones.get(tone, self.prompt) if isinstance(tone, str) else self.prompt

    def configure(self, request, tone):
        direction = self.direction(tone)
        if direction:
            request['instruction'] = direction
            return 'ref_edit_tata', 4.0
        return 'ref_clone_tata', 1.0

    def capture(self, runtime):
        # With only some cues filled, the greeting and uncued lines use a
        # single branch, while directed lines require a guided pair.
        buckets = [2] if self.prompt else ([1, 2] if self.tones else [1])
        for branches in buckets:
            runtime._ensure_graphs(branches, 4.0 if branches == 2 else 1.0, depth_bucket_sizes=buckets)
        depth = runtime._depth_decoder_graph
        depth.no_graph = False
        depth.capture()


FADE = 120  # 5 ms at 24 kHz


def fade_tail(audio, np):
    # A codec EOS can land on a voiced sample. Never fade a normal join.
    tail = audio[-FADE:]
    tail *= np.linspace(1., 0., len(tail), dtype=np.float32)


def stream_pcm(chunks, np, emit, cancelled):
    """Send mono 24 kHz S16LE. Keep 5 ms for the true end or a gain change."""
    frames = samples = sent = index = 0
    lead = tail = np.empty(0, dtype=np.float32)
    audible = False
    gain = 2.2  # about +7 dB max while the full sentence peak is unknown

    def write(audio):
        nonlocal index, sent
        for offset in range(0, len(audio), 48000):
            if cancelled():
                return
            pcm = (audio[offset:offset + 48000] * 32767).astype('<i2')
            emit(index, base64.b64encode(pcm).decode('ascii'))
            index += 1
            sent += len(pcm)

    # Generator finalization releases Breeze's codec request on early exit.
    with closing(chunks):
        if cancelled():
            return
        for chunk in chunks:
            if cancelled():
                return
            frames += chunk.codec_frames
            audio = np.asarray(chunk.audio, dtype=np.float32).reshape(-1)
            samples += len(audio)
            if (chunk.codec_frames <= 0 or frames >= MAX_FRAMES or chunk.sample_rate != 24000 or
                    not 0 < len(audio) <= 48000 or samples >= 24 * 24000 or not np.isfinite(audio).all()):
                raise ValueError('bounded speech')
            if not index:
                lead = np.concatenate((lead, audio))
                if not audible:
                    loud = np.abs(lead) >= .003
                    if not loud.any():
                        lead = lead[-2160:]  # 90 ms of breath before speech
                        continue
                    audible = True
                    lead = lead[max(0, int(np.argmax(loud)) - 2160):]
                if len(lead) <= 5520:  # 230 ms after trimming
                    continue
                audio = lead

            # Match the whole-clip peak ceiling. Only lower gain on a new
            # peak, ramping over the unsent tail. Pauses never boost gain.
            peak = float(np.max(np.abs(audio)))
            if peak * gain > .76:
                lower = .76 / peak
                tail *= np.linspace(1., lower / gain, len(tail), dtype=np.float32)
                gain = lower
            ready = np.concatenate((tail, audio * gain))
            write(ready[:-FADE])
            if cancelled():
                return
            tail = ready[-FADE:]
    # EOS can fall exactly on a codec frame without a separate is_final chunk.
    if cancelled():
        return
    if not index:
        raise ValueError('empty or silent')
    fade_tail(tail, np)
    write(tail)
    return sent


def start():
    # setup consumes and verifies these flags. A user-defined "whale" may
    # refer to a different recording and must keep normal voice cloning.
    bundled_whale = (os.environ.get('ASTRA_BUNDLED_REFERENCE') == '1' and
                     os.environ.get('ASTRA_REFERENCE_ID') == 'whale')
    reference = tts_runtime.setup(Path(sys.argv[1]).resolve())
    if os.environ.pop('ASTRA_TTS_LANGUAGE', '') != 'zh':
        raise ValueError('language')
    first = json.loads(sys.stdin.buffer.readline(32768))
    transcript = first.get('refText')
    style = VoiceStyle(first, bundled_whale)
    if not isinstance(transcript, str) or not transcript.strip() or len(transcript) > 1000:
        raise ValueError('transcript')
    home = Path(os.environ.pop('ASTRA_BREEZE_HOME')).resolve()
    code = home / 'engine'
    os.chdir(code)
    sys.path.insert(0, str(code))
    import numpy as np
    import soundfile as sf
    import torch
    from breeze_infer.runtime import load_runtime, set_all_seeds, update_generation_config_for_breeze
    from breeze_infer import templates
    from models.fast_streaming import FastBreezeStreamingRuntime, FastStreamingConfig
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise RuntimeError('gpu')
    tokenizer, model, codec = load_runtime(home / 'models' / 'Breeze-TTS-2', device='cuda:0',
                                           attn_implementation='eager')
    update_generation_config_for_breeze(model)

    def runtime(fast):
        config = FastStreamingConfig(max_new_tokens=MAX_FRAMES, max_seq_len=2048,
                                     fast_backbone_decode=fast, repetition_penalty=1.1,
                                     temperature=style.temperature)
        rt = FastBreezeStreamingRuntime(model, codec, config, tokenizer=tokenizer)
        if fast:
            with torch.inference_mode():
                style.capture(rt)
        return rt

    accelerated = sys.argv[2:] == ['--accelerated']
    try:
        stream = runtime(accelerated)
    except (AttributeError, ImportError, RuntimeError):
        if not accelerated:
            raise
        accelerated = False
        stream = runtime(False)
    if stream.sample_rate != 24000:
        raise ValueError('sample rate')
    # The upstream template normally reopens the WAV on every turn. This
    # process owns one verified reference. Keep its CPU codes after warm-up
    # so a library edit cannot change or interrupt an ongoing call.
    if hasattr(templates, 'encode_prompt_audio'):
        templates.encode_prompt_audio = lru_cache(maxsize=1)(templates.encode_prompt_audio)

    @torch.inference_mode()
    def synth(text, wave_only=False, *, tone=None, emit=None, cancelled=None):
        if (not isinstance(text, str) or not 1 <= len(text) <= 110 or
                re.search(r'[\x00-\x1f<>\\\[\]]|https?:', text, re.I) or not re.search(r'\w', text)):
            raise ValueError('text')
        words = re.sub(r'(?<![a-zA-Z])Astra(?![a-zA-Z])', '阿斯特拉', text, flags=re.I)
        request = dict(id='local', speaker='S0', text=words, ref_audio_path=str(reference), ref_text=transcript)
        template_name, guidance = style.configure(request, tone)
        template = templates.get_template(template_name)
        seed = 827
        set_all_seeds(seed)
        inputs = templates.prepare_inputs(tokenizer, codec, model, [request], template,
                                          guidance_scale=guidance, guidance_scale_ref=None, guidance_scale_ins=None)
        if inputs['input_ids'].shape[-1] + MAX_FRAMES > stream.config.max_seq_len:
            raise ValueError('context')
        chunks = stream.iter_audio_chunks(inputs, request_id='local', seed=seed)
        if emit is not None:
            return stream_pcm(chunks, np, emit, cancelled)
        audio = []
        frames = 0
        for chunk in chunks:
            frames += chunk.codec_frames
            audio.append(np.asarray(chunk.audio, dtype=np.float32).reshape(-1).copy())
        if not audio or frames >= MAX_FRAMES:
            raise ValueError('bounded speech')
        samples = np.concatenate(audio)
        fade_tail(samples, np)
        return dict(accelerated=accelerated,
                    **tts_runtime.encode(samples, stream.sample_rate, np, sf, wave_only))
    return synth


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import tts_runtime
    tts_runtime.run_worker(start, HELLO, streaming=True, tones=True)
