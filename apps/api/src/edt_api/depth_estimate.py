"""Local monocular relative inverse depth. Values are per-frame, never metres.

Pinned preprocessing settings: https://huggingface.co/onnx-community/depth-anything-v2-small/blob/4472b7362082ad9968fee890ca0f1e5aca36b93d/preprocessor_config.json
"""
import os
from functools import lru_cache
from threading import Lock

import numpy as np
from PIL import Image, ImageOps

from .settings import REPO_ROOT

MODEL = REPO_ROOT / "var/models/depth-anything-v2-small.onnx"
_INFERENCE = Lock()
_UNAVAILABLE = "깊이 추정 모델을 불러올 수 없습니다. 서버의 모델 설치를 확인하세요."
_LOW_DETAIL = "거리 차이를 구분하기 어렵습니다. 바닥과 벽의 경계가 선명한 다른 장면을 선택하세요."


@lru_cache(maxsize=1)
def _session():
    # Avoid loading the model or its native libraries during API startup.
    if not MODEL.is_file():
        raise RuntimeError(_UNAVAILABLE)
    try:
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = min(4, os.cpu_count() or 1)
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        return ort.InferenceSession(str(MODEL), options, providers=["CPUExecutionProvider"])
    except Exception as exc:
        raise RuntimeError(_UNAVAILABLE) from exc


def _prepare(image: Image.Image) -> np.ndarray:
    # The transformer uses 14px patches. Bound the long side to control peak RAM,
    # preserving the complete image (including the corners chosen for calibration).
    image = ImageOps.exif_transpose(image).convert("RGB")
    width, height = image.size
    size = tuple(14 * max(1, round(37 * side / max(width, height))) for side in (width, height))
    rgb = np.asarray(image.resize(size, Image.Resampling.BICUBIC), dtype=np.float32) / 255
    if np.max(np.std(rgb, axis=(0, 1), dtype=np.float64)) < .01:
        raise ValueError(_LOW_DETAIL)
    rgb -= (.485, .456, .406)
    rgb /= (.229, .224, .225)
    return np.ascontiguousarray(rgb.transpose(2, 0, 1)[None])


def estimate(image: Image.Image) -> list[list[float]]:
    """Return 72 rows of 96 normalized samples, nearer points having larger values."""
    # Bound native inference concurrency per process, including first load.
    with _INFERENCE:
        tensor = _prepare(image)
        session = _session()
        try:
            output = session.run(None, {session.get_inputs()[0].name: tensor})[0]
        except Exception as exc:
            raise RuntimeError("깊이 추정에 실패했습니다. 모델과 입력 파일을 확인하세요.") from exc
    depth = np.asarray(output, dtype=np.float32).squeeze()
    if depth.ndim != 2 or not np.isfinite(depth).all():
        raise ValueError(_LOW_DETAIL)
    grid = np.asarray(Image.fromarray(depth).resize((96, 72), Image.Resampling.BILINEAR))
    # Suppress isolated edge outliers instead of sacrificing interior contrast.
    low, high = np.percentile(grid, [1, 99])
    if high - low <= max(1e-6, abs(high) * .01):
        raise ValueError(_LOW_DETAIL)
    return np.clip((grid - low) / (high - low), 0, 1).tolist()
