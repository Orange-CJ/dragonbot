"""Offline voice worker for a single reference. Stdout is a private protocol pipe, never a log."""
from pathlib import Path
from dataclasses import replace
import sys, os, json, io, time, contextlib, base64, subprocess, re, math

root=Path(sys.argv[1]).resolve()
project=root/'Irodori-TTS'
ffmpeg=os.environ.get('ASTRA_FFMPEG','')
protocol=sys.stdout.buffer
style={
    'quiet': ('gentle, breathy','夜更け、すぐそばの大切な人に静かに話しかける。息の混じった透明感のある声で、言葉の最後だけそっと微笑む。'),
    'warm': ('tender, breathy','隣にいる親しい人に心から優しく語りかける。静かで自然なテンポ。小さな笑みがこぼれる。'),
    'tease': ('playful, teasing','ほんの少し得意げに、照れ隠しで相手をからかう。静かな声で、語尾にだけ笑みを含ませる。'),
    'bright': ('cheerful, smiling tone','小さな発見に思わず声が弾む。大げさにせず、親しげに伝える。'),
    'soft': ('gentle, reassuring','少し心配しながら、柔らかくゆっくり寄り添って、安心させるように。'),
}

goodnight=re.compile(r'お(?:やす|休)み(?=なさい|なよ|[ねよっー～〜]|[^\w]|$)|(?:いい|良い|よい)(?:夢|ゆめ)(?:を(?=[^\w]|$)|を?(?:見て|みて))')

def delivery(voice_id,text,tone):
    """Keep Iro's breathy timbre across all three Japanese speech routes."""
    tag,how=style.get(tone,style['quiet'])
    if voice_id=='iro':
        # Both the reassurance tag and a short exclamatory goodnight can
        # shift this reference into a different register. Captions stay intact.
        if goodnight.search(text):
            # Leave exclamations in other sentences alone.
            text=re.sub(r'[^。!?！？]+[!！]+',
                        lambda m:m[0].rstrip('!！')+'。' if goodnight.search(m[0]) else m[0],text)
            tag,how=style['warm']
        elif tone=='soft':
            tag=style['warm'][0]  # Keep the reassuring style caption.
    return text,tag,how

def emit(**values):
    protocol.write(json.dumps(values,ensure_ascii=True,separators=(',',':')).encode('ascii')+b'\n')
    protocol.flush()

class CallReference:
    """Keep the verified speaker in this worker until hangup, without a second WAV."""
    def __init__(self, cache, path):
        self.cache = cache
        self.path = str(path)
        self.encoded = None

    def encode(self, codec, wav_paths, **options):
        # Irodori normally stats the source file even on cache hits. All
        # utterances in one worker use the same reference and encoder settings.
        if wav_paths != [self.path]:
            return self.cache.encode(codec, wav_paths, **options)
        if self.encoded is None:
            self.encoded = self.cache.encode(codec, wav_paths, **options)
        return self.encoded

def start():
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import tts_runtime
    ref=tts_runtime.setup(root)
    os.chdir(project)
    sys.path.insert(0,str(project))
    import numpy as np, soundfile as sf, torch
    if not torch.cuda.is_available():raise RuntimeError('gpu')
    from irodori_tts import audio_io
    def read_wav(path):
        samples,rate=sf.read(path,dtype='float32',always_2d=True)
        return torch.from_numpy(samples.T.copy()),rate
    audio_io.load_audio=read_wav
    from irodori_tts.inference_runtime import InferenceRuntime,RuntimeKey,SamplingRequest,download_hf_checkpoint
    from irodori_tts import reference,codec
    reference.load_audio=codec.load_audio=read_wav
    model=InferenceRuntime.from_key(RuntimeKey(checkpoint=str(download_hf_checkpoint('Aratako/Irodori-TTS-v5-Small')),
        model_device='cuda',codec_device='cuda',model_precision='bf16',codec_precision='fp32',
        low_vram=torch.cuda.mem_get_info()[0]<7*1024**3))
    if not model.watermarker.ready:raise RuntimeError('watermark')
    if hasattr(model, '_reference_wavs'):
        model._reference_wavs = CallReference(model._reference_wavs, ref)
    # One worker serves one utterance at a time. Fall back for a busy GPU or
    # an unsupported driver, keeping the sample count and the encoder unchanged.
    graph_ok=(sys.argv[2:]==['--accelerated']) and not model.key.low_vram and torch.version.hip is None
    def synth(text,tone,wave_only=False):
        nonlocal graph_ok
        if not isinstance(text,str) or not 1<=len(text)<=110 or re.search(r'[\[\]<>\\\x00-\x1f]',text):raise ValueError('text')
        text,tag,how=delivery(ref.stem,text,tone)
        words=re.sub(r'([？。！!?])(?=.{8,})',r'\1[soft inhalation]',text,count=1) if len(text)>=24 else text
        line=f'<soft>[{tag}]{words}</soft>'
        use_graph=graph_ok and torch.cuda.mem_get_info()[0]>=1536*1024**2
        req=SamplingRequest(text=line,style_caption=how,ref_wav=str(ref),num_steps=40,
                            duration_scale=0.95,seed=2406,max_seconds=23.0,rf_cuda_graph=use_graph)
        retry=False
        try:
            result=model.synthesize(req,log_fn=None)
        except RuntimeError as exc:
            if not use_graph or not (isinstance(exc,torch.cuda.OutOfMemoryError)
                or re.search(r'graph|captur',str(exc),re.I)):
                raise
            graph_ok=False
            retry=True
        if retry:
            torch.cuda.empty_cache()
            result=model.synthesize(replace(req,rf_cuda_graph=False),log_fn=None)
        samples=result.audios[0].detach().cpu().float().numpy().squeeze()
        sr=int(result.sample_rate)
        if samples.ndim!=1 or sr!=48000 or not sr*.23<len(samples)<=sr*24 or not np.all(np.isfinite(samples)):
            raise ValueError('audio')
        peak=np.max(np.abs(samples))
        if peak<.003:raise ValueError('silent')
        samples=samples*min(.78/peak,1.25)
        wav=io.BytesIO()
        sf.write(wav,samples,sr,format='WAV',subtype='PCM_16')
        payload=wav.getvalue()
        fmt='wav'
        if not wave_only and ffmpeg and Path(ffmpeg).is_file():
            try:
                # Keep 48 kHz. No caller media enters the encoder.
                p=subprocess.run([ffmpeg,'-hide_banner','-loglevel','error','-nostdin','-i','pipe:0',
                    '-map_metadata','-1','-f','mp3','-c:a','libmp3lame','-b:a','160k','pipe:1'],
                    input=payload,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=3,
                    creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
                if p.returncode==0 and len(p.stdout)>1000:
                    payload=p.stdout;fmt='mp3'
            except (OSError,subprocess.TimeoutExpired):pass
        return dict(accelerated=use_graph and not retry,sound=base64.b64encode(payload).decode('ascii'),fmt=fmt,duration=round(1000*len(samples)/sr))
    return synth

def run():
    t=time.monotonic()
    synth=start()
    warm=synth('もしもし。……ふふ、待ってたよ。','warm',wave_only=os.environ.get('ASTRA_WAVE_GREETING')=='1')
    emit(type='ready',**warm,ms=round((time.monotonic()-t)*1000))
    for line in sys.stdin.buffer:
        if len(line)>2500:break
        try:
            job=json.loads(line)
            if job.get('stop'):return
            t=time.monotonic()
            audio=synth(job.get('text'),job.get('tone'))
            emit(type='reply',id=job['id'],**audio,ms=round((time.monotonic()-t)*1000))
        except Exception as exc:
            emit(type='error',kind=type(exc).__name__)
if __name__=='__main__':
    with open(os.devnull,'w') as quiet, contextlib.redirect_stdout(quiet),contextlib.redirect_stderr(quiet):
        try:run()
        except Exception as exc:
            emit(type='fatal',kind=type(exc).__name__)
            sys.exit(1)
