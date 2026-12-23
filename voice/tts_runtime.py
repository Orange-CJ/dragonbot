"""Shared offline model environment for the two call-scoped TTS workers."""
import hashlib
import os


def setup(root, reference):
    expected = os.environ.pop("ASTRA_REFERENCE_SHA256", "")
    if not expected or hashlib.sha256(reference.read_bytes()).hexdigest() != expected:
        raise RuntimeError("Reference audio changed. Check local/config.json.")
    for key in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "PYTHONPATH"):
        os.environ.pop(key, None)
    cache = root / "cache"
    os.environ.update(
        HF_HOME=str(cache / "hf"), TORCH_HOME=str(cache / "torch"),
        HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_DATASETS_OFFLINE="1", DO_NOT_TRACK="1",
        HF_HUB_DISABLE_IMPLICIT_TOKEN="1", HF_HUB_DISABLE_TELEMETRY="1", HF_HUB_DISABLE_PROGRESS_BARS="1",
        GRADIO_ANALYTICS_ENABLED="False", MODELSCOPE_CACHE=str(cache / "modelscope"),
        XDG_CACHE_HOME=str(cache), TOKENIZERS_PARALLELISM="false", PYTHONUTF8="1",
        TORCHINDUCTOR_CACHE_DIR=str(cache / "inductor"), NUMBA_CACHE_DIR=str(cache / "numba"),
        MPLCONFIGDIR=str(cache / "mpl"), OMP_NUM_THREADS="5", OPENBLAS_NUM_THREADS="1",
    )
    extra = root / "bin" / "ffmpeg"
    if extra.is_dir():
        os.environ["PATH"] = str(extra) + os.pathsep + os.environ.get("PATH", "")
