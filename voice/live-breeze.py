"""Breeze TTS 2 Mandarin cloning for one verified local reference.

The executable, model and upstream inference code come from the selected
local installation. No studio server, network request or audio file output.
"""
from functools import lru_cache
import json
import os
from pathlib import Path
import re
import sys

HELLO = '喂，听得见吗？我在呢。'
MAX_FRAMES = 300  # 12.5 codec frames/s, at most 24 s per short reply.


def start():
    reference = tts_runtime.setup(Path(sys.argv[1]).resolve())
    if os.environ.pop('ASTRA_TTS_LANGUAGE', '') != 'zh':
        raise ValueError('language')
    first = sys.stdin.buffer.readline(8192)
    transcript = json.loads(first).get('refText')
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
                                     fast_backbone_decode=fast, repetition_penalty=1.1)
        rt = FastBreezeStreamingRuntime(model, codec, config, tokenizer=tokenizer)
        if fast:
            # Capture the native kernels without the Linux-only compilation
            # toolchain. Only the single unconditioned-guidance bucket is used.
            with torch.inference_mode():
                rt._ensure_graphs(1, 1.0, depth_bucket_sizes=[1])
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
    template = templates.get_template('ref_clone_tata')
    # The upstream template normally reopens the WAV on every turn. This
    # process owns one verified reference. Keep its CPU codes after warm-up
    # so a library edit cannot change or interrupt an ongoing call.
    if hasattr(templates, 'encode_prompt_audio'):
        templates.encode_prompt_audio = lru_cache(maxsize=1)(templates.encode_prompt_audio)

    @torch.inference_mode()
    def synth(text, wave_only=False):
        if (not isinstance(text, str) or not 1 <= len(text) <= 110 or
                re.search(r'[\x00-\x1f<>\\\[\]]|https?:', text, re.I) or not re.search(r'\w', text)):
            raise ValueError('text')
        words = re.sub(r'(?<![a-zA-Z])Astra(?![a-zA-Z])', '阿斯特拉', text, flags=re.I)
        request = dict(id='local', speaker='S0', text=words, ref_audio_path=str(reference), ref_text=transcript)
        seed = 827
        set_all_seeds(seed)
        inputs = templates.prepare_inputs(tokenizer, codec, model, [request], template,
                                          guidance_scale=1.0, guidance_scale_ref=None, guidance_scale_ins=None)
        if inputs['input_ids'].shape[-1] + MAX_FRAMES > stream.config.max_seq_len:
            raise ValueError('context')
        audio = []
        frames = 0
        for chunk in stream.iter_audio_chunks(inputs, request_id='local', seed=seed):
            frames += chunk.codec_frames
            audio.append(np.asarray(chunk.audio, dtype=np.float32).reshape(-1).copy())
        if not audio or frames >= MAX_FRAMES:
            raise ValueError('bounded speech')
        return dict(accelerated=accelerated,
                    **tts_runtime.encode(np.concatenate(audio), stream.sample_rate, np, sf, wave_only))
    return synth


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import tts_runtime
    tts_runtime.run_worker(start, HELLO)
