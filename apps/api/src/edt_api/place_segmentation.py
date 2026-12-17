"""Optional local PP-MobileSeg-Base (ADE20K) structure and decor masks.

Install explicitly with python -m edt_api.place_segmentation --install.
PaddlePaddle/PaddleSeg, Apache-2.0. ONNX conversion and checksum by srom5:
https://huggingface.co/srom5/pp-mobileseg-base-ade20k-onnx
Keep the upstream license, attribution and conversion notice when redistributing.
"""

import hashlib
import logging
import os
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

import numpy as np
from PIL import Image

from .settings import REPO_ROOT

MODEL = REPO_ROOT / "var/models/pp-mobileseg-base.onnx"
URL = (
    "https://huggingface.co/srom5/pp-mobileseg-base-ade20k-onnx/"
    "resolve/3d2263fef56e6e9ad46292c76df5bde354ff9261/pp-mobileseg-base.onnx"
)
SIZE = 24_139_151
SHA256 = "7ce5e6dd5ca4496bab5b995dc14b6c5218d48f75c0abbb5c90093473614c033f"
_LOCK = Lock()
logger = logging.getLogger(__name__)
_EDGE = 512
# Zero-based model channels. The published object150_info.csv starts at one.
# https://github.com/CSAILVision/semantic-segmentation-pytorch/blob/master/data/object150_info.csv
WALL, FLOOR, CEILING, WINDOW, DOOR, OTHER = 0, 3, 5, 8, 14, 255
COLUMN = 42
PLANT, CURTAIN, PICTURE, RUG, LAMP, SIGNBOARD, LIGHT, CHANDELIER, POSTER = 17, 18, 22, 28, 36, 43, 82, 85, 100
_LABELS = {
    WALL, FLOOR, CEILING, WINDOW, DOOR, COLUMN, PLANT, CURTAIN, PICTURE,
    RUG, LAMP, SIGNBOARD, LIGHT, CHANDELIER, POSTER,
}


def _verified(path: Path) -> bool:
    if not path.is_file() or path.stat().st_size != SIZE:
        return False
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest() == SHA256


def _install():
    from urllib.request import urlopen

    if MODEL.exists():
        if _verified(MODEL):
            return
        raise ValueError(f"Unexpected checksum. Move the existing file before retrying: {MODEL}")
    MODEL.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=MODEL.parent) as folder:
        path = Path(folder) / MODEL.name
        with path.open("wb") as out, urlopen(URL, timeout=180) as response:
            while chunk := response.read(1024 * 1024):
                if out.tell() + len(chunk) > SIZE:
                    raise ValueError("Download exceeds expected model size")
                out.write(chunk)
        if not _verified(path):
            raise ValueError("Downloaded model checksum mismatch")
        path.replace(MODEL)


@lru_cache(maxsize=1)
def _session():
    if not _verified(MODEL):
        raise ValueError("Missing or invalid PP-MobileSeg-Base model")
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = min(4, os.cpu_count() or 1)
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return ort.InferenceSession(str(MODEL), options, providers=["CPUExecutionProvider"])


def _labels(logits: np.ndarray) -> np.ndarray | None:
    if logits.shape != (1, 150, _EDGE, _EDGE):
        return None
    # The native output is 150 MiB. Compare channels in place to avoid another
    # full-size transposed copy and reject ambiguous pixels near class boundaries.
    best = np.full((_EDGE, _EDGE), -np.inf, dtype=np.float32)
    second = best.copy()
    mask = np.full(best.shape, OTHER, dtype=np.uint8)
    for label, scores in enumerate(logits[0]):
        update = scores > best
        np.maximum(second, np.minimum(best, scores), out=second)
        np.maximum(best, scores, out=best)
        mask[update] = label if label in _LABELS else OTHER
    if not np.isfinite(best).all() or not np.isfinite(second).all():
        return None
    mask[best - second < .5] = OTHER
    return mask


def segment(image: Image.Image) -> np.ndarray | None:
    """Return a 512×512 uint8 mask spanning the entire oriented frame, or no hint."""
    # Preserve wall angles for the fixed-size model. Remove the padding
    # before mapping to the same normalized coordinates as the detections.
    rgb = image.convert("RGB")
    scale = _EDGE / max(rgb.size)
    rgb = rgb.resize(tuple(max(1, round(d * scale)) for d in rgb.size), Image.Resampling.BICUBIC)
    x, y = (_EDGE - rgb.width) // 2, (_EDGE - rgb.height) // 2
    frame = Image.new("RGB", (_EDGE, _EDGE), (124, 116, 104))
    frame.paste(rgb, (x, y))
    tensor = np.asarray(frame, dtype=np.float32) / 255
    tensor -= (.485, .456, .406)
    tensor /= (.229, .224, .225)
    batch = np.ascontiguousarray(tensor.transpose(2, 0, 1)[None])
    with _LOCK:
        try:
            session = _session()
            logits = session.run(None, {session.get_inputs()[0].name: batch})[0]
        except Exception:
            # An optional cue must not interrupt the furniture or depth pass.
            logger.debug("PP-MobileSeg-Base unavailable", exc_info=True)
            return None
        mask = _labels(logits)
        if mask is None:
            return None
        region = Image.fromarray(mask[y:y + rgb.height, x:x + rgb.width])
        return np.asarray(region.resize((_EDGE, _EDGE), Image.Resampling.NEAREST))


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--install", action="store_true", required=True)
    parser.parse_args()
    _install()
    print(f"Verified {MODEL} (SHA-256 {SHA256})")
