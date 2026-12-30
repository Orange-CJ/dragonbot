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
WHALE_DIRECTION = (
    '保持参考音里说话人的音色和自然音高，像坐在身边和熟人聊天一样，轻快亲昵，带一点笑意。'
    '咬字清晰，气息平稳，语速适中，语调起伏柔和。'
)
WHALE_TONES = {'quiet': '轻声', 'warm': '亲切', 'tease': '调皮', 'bright': '惊喜', 'soft': '安慰'}


def whale_direction(tone):
    # Never concatenate model output with either the instruction or the words.
    # The fixed greeting and missing/invalid cues retain the original D preset.
    return WHALE_TONES.get(tone, WHALE_DIRECTION) if isinstance(tone, str) else WHALE_DIRECTION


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
    directed = (os.environ.get('ASTRA_BUNDLED_REFERENCE') == '1' and
                os.environ.get('ASTRA_REFERENCE_ID') == 'whale')
    reference = tts_runtime.setup(Path(sys.argv[1]).resolve())
    guidance = 4.0 if directed else 1.0
    if os.environ.pop('ASTRA_TTS_LANGUAGE', '') != 'zh':
        raise ValueError('language')
    first = json.loads(sys.stdin.buffer.readline(8192))
    transcript = first.get('refText')
    dynamic_tone = directed and first.get('emotion') is True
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
                                     temperature=0.65 if directed else None)
        rt = FastBreezeStreamingRuntime(model, codec, config, tokenizer=tokenizer)
        if fast:
            # Voice direction needs both the directed and reference-only
            # branches. Capture just the bucket used by this worker.
            branches = 2 if directed else 1
            with torch.inference_mode():
                rt._ensure_graphs(branches, guidance, depth_bucket_sizes=[branches])
                depth = rt._depth_decoder_graph
                depth.no_graph = False
                depth.capture()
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
    template = templates.get_template('ref_edit_tata' if directed else 'ref_clone_tata')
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
        if directed:
            request['instruction'] = whale_direction(tone if dynamic_tone else None)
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
