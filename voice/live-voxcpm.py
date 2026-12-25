"""Offline Mandarin rendering for one Astra phone call. No microphone or files on the output path."""
import base64, contextlib, io, json, os, re, subprocess, sys, time
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve()
PROJECT = ROOT / 'VoxCPM'
STYLE = '自然的标准普通话，音色清冷空灵，带些柔和的气声，语速自然，吐字清晰。'
HELLO = '喂，听得见吗？我在呢。'
PIPE = sys.stdout.buffer
FFMPEG = os.environ.get('ASTRA_FFMPEG', '')


def send(kind, **fields):
    data = json.dumps(dict(type=kind, **fields), ensure_ascii=True, separators=(',', ':'))
    PIPE.write(data.encode('ascii') + b'\n')
    PIPE.flush()


def encode(samples, sr, np, sf, wave_only=False):
    if samples.ndim != 1 or sr != 48000 or not .23 * sr < len(samples) < 24 * sr or not np.isfinite(samples).all():
        raise ValueError('audio')
    peak = float(np.max(np.abs(samples)))
    if peak < .003:
        raise ValueError('silent')
    # Drop long empty lead-ins only. Keep the initial breath and every pause
    # inside the sentence. Preserve the original pitch and tempo.
    rise = int(np.argmax(np.abs(samples) >= peak * .005))
    samples = samples[max(0, rise - int(.09 * sr)):]
    if len(samples) < .23 * sr:
        raise ValueError('empty')
    samples = samples * min(.76 / peak, 4.)
    out = io.BytesIO()
    sf.write(out, samples, sr, format='WAV', subtype='PCM_16')
    buf, fmt = out.getvalue(), 'wav'
    if not wave_only and FFMPEG and Path(FFMPEG).is_file():
        try:
            p = subprocess.run([FFMPEG, '-nostdin', '-v', 'error', '-i', 'pipe:0', '-map_metadata', '-1',
                                '-f', 'mp3', '-c:a', 'libmp3lame', '-b:a', '160k', 'pipe:1'],
                               input=buf, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               timeout=3, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            if p.returncode == 0 and len(p.stdout) > 1000:
                buf, fmt = p.stdout, 'mp3'
        except (OSError, subprocess.TimeoutExpired):
            pass
    return dict(sound=base64.b64encode(buf).decode('ascii'), fmt=fmt, duration=round(1000 * len(samples) / sr))


def graphs(model):
    import vox_graphs
    vox_graphs.install(model)
    # The encoder also gets a variable-length prefix. Only the single-patch
    # generation path has fixed shapes and is eligible for graph replay.
    encoder = model.tts_model.feat_encoder
    eager = encoder.forward
    replay = vox_graphs._replay(eager)
    def run(x, *args, **kw):
        return (replay if x.shape[1] == 1 else eager)(x, *args, **kw)
    encoder.forward = run


def start():
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import tts_runtime
    reference = tts_runtime.setup(ROOT)
    os.chdir(PROJECT)
    sys.path.insert(0, str(PROJECT / 'src'))
    import numpy as np, soundfile as sf, torch
    if not torch.cuda.is_available():
        raise RuntimeError('gpu')
    from voxcpm import VoxCPM
    import voxcpm.model.voxcpm2 as vm
    vm.tqdm = lambda it, *a, **kw: it
    model = VoxCPM.from_pretrained(str(ROOT / 'models' / 'VoxCPM2'), device='cuda', optimize=False,
                                   load_denoiser=False, local_files_only=True)
    lm = model.tts_model
    prompt = lm.build_prompt_cache(reference_wav_path=str(reference))
    accelerated = False
    if sys.argv[2:] == ['--accelerated'] and torch.cuda.mem_get_info()[0] >= 1536 * 1024**2:
        try:
            graphs(model)
            accelerated = True
        except (ImportError, AttributeError, RuntimeError):
            pass

    def synth(text, wave_only=False):
        if not isinstance(text, str) or not 1 <= len(text) <= 110 or re.search(r'[\x00-\x1f<>\\\[\]]|https?:', text, re.I):
            raise ValueError('text')
        # Only this worker supplies style directives. Keep the original
        # caption untouched and use natural Mandarin for the spoken name.
        words = re.sub(r'[（）()]', '，', text).strip('， ')
        words = re.sub(r'(?<![a-zA-Z])Astra(?![a-zA-Z])', '阿斯特拉', words, flags=re.I)
        if not re.search(r'[\w\u3400-\u9fff]', words):
            raise ValueError('no speech')
        # Maintain a stable cross-language identity; punctuation supplies
        # expression. No additional model call or external voice service.
        # With this reference the first seed can stretch a standalone hum.
        seeds = (2406, 1720) if re.fullmatch(r'嗯+[。！？!?…，,]*', words) else (1720, 2406)
        for seed in seeds:
            max_patches = min(144, max(28, 4 * len(words) + 18))
            audio, _, _ = lm.generate_with_prompt_cache(
                target_text='(' + STYLE + ')' + words, prompt_cache=prompt,
                min_len=2, max_len=max_patches, inference_timesteps=8, cfg_value=2.,
                retry_badcase=False, seed=seed)
            samples = audio.float().cpu().numpy().squeeze()
            if len(samples) >= int(lm.sample_rate) * .16 * max_patches:
                continue
            try:
                return dict(accelerated=accelerated, **encode(samples, int(lm.sample_rate), np, sf, wave_only))
            except ValueError:
                if seed == seeds[-1]:
                    raise
        raise RuntimeError('bounded speech')
    return synth


def run():
    started = time.monotonic()
    synth = start()
    send('ready', **synth(HELLO, wave_only=os.environ.get('ASTRA_WAVE_GREETING') == '1'), ms=round((time.monotonic() - started) * 1000))
    for line in sys.stdin.buffer:
        if len(line) > 2500:
            break
        try:
            job = json.loads(line)
            if job.get('stop'):
                return
            started = time.monotonic()
            chunk = synth(job.get('text'))
            send('reply', id=job['id'], **chunk, ms=round((time.monotonic() - started) * 1000))
        except Exception as ex:
            send('error', kind=type(ex).__name__)


if __name__ == '__main__':
    with open(os.devnull, 'w') as quiet, contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        try:
            run()
        except Exception as ex:
            send('fatal', kind=type(ex).__name__)
            sys.exit(1)
