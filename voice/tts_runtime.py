"""Shared offline model environment for the two call-scoped TTS workers."""
from pathlib import Path
import hashlib
import os
import re


def setup(root):
    voice_id = os.environ.pop("ASTRA_REFERENCE_ID", "iro")
    if not re.fullmatch(r"[a-z][a-z0-9_-]{0,30}", voice_id):
        raise RuntimeError("Invalid local reference identifier.")
    private_dir = os.environ.pop("ASTRA_REFERENCE_DIR", "")
    directory = root / "references"
    if os.environ.pop("ASTRA_BUNDLED_IRO", "") == "1":
        if voice_id != "iro" or private_dir:
            raise RuntimeError("Invalid bundled reference.")
        directory = Path(__file__).resolve().parents[1] / "assets" / "voices"
    elif private_dir:
        directory = Path(private_dir)
        if (not re.fullmatch(r"u[0-9a-f]{24}", voice_id) or not directory.is_absolute()
                or directory.name != "references" or directory.resolve() != directory):
            raise RuntimeError("Invalid local reference directory.")
    reference = directory / (voice_id + ".wav")
    expected = os.environ.pop("ASTRA_REFERENCE_SHA256", "")
    if (not expected or reference.resolve() != reference or not reference.is_file()
            or reference.stat().st_size > 32 * 1024 * 1024
            or hashlib.sha256(reference.read_bytes()).hexdigest() != expected):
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
    return reference
