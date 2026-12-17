"""Local per-frame estimates, retaining short-lived registration cues for place_multiview.

Model setup (never run during inference): python -m edt_api.place_vision --install
YOLOX-M, Megvii-BaseDetection/YOLOX release 0.1.1rc0, COCO, Apache-2.0.
https://github.com/Megvii-BaseDetection/YOLOX/blob/main/LICENSE
Retain the upstream license and notices when redistributing the model.
"""

import hashlib
import math
import os
import shutil
import subprocess
from dataclasses import dataclass, field, replace
from functools import lru_cache
from io import BytesIO
from itertools import groupby
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from time import monotonic
from typing import TYPE_CHECKING

import numpy as np
from PIL import Image, ImageOps

from . import depth_estimate
from .place_structure import Structure, observe
from .settings import REPO_ROOT

if TYPE_CHECKING:
    from .place_floor_features import FloorFeatures

MODEL = REPO_ROOT / "var/models/yolox_m.onnx"
URL = "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_m.onnx"
SHA256 = "21ff6cfdeb53b013bac2249599e55f00bff3cfdfdab37ed7a4620818c1d15b3f"
SIZE = 101_259_744
_KINDS = {13: "bench", 56: "chair", 57: "sofa", 58: "plant", 59: "bed", 60: "table", 62: "tv"}
_PHOTOS = {"jpg": "JPEG", "jpeg": "JPEG", "webp": "WEBP", "png": "PNG"}
_VIDEOS = {"mp4", "mov", "webm"}
_INVALID = "사진을 읽을 수 없습니다. 가로·세로가 128픽셀 이상인 2,400만 화소 이하 사진을 선택하세요."
_UNAVAILABLE = "가구 인식 모델을 불러올 수 없습니다. 서버의 YOLOX-M 설치를 확인하세요."
_LOCK = Lock()
_EDGE = 640


@dataclass(frozen=True)
class Detection:
    kind: str
    x: float
    y: float
    confidence: float
    color: str
    bounds: tuple[float, float, float, float] | None = None
    floor_uv: tuple[float, float] | None = None


@dataclass(frozen=True)
class Scene:
    items: list[Detection]
    frame_count: int
    wall_color: str
    floor_color: str
    aspect: float | None = None
    # In-memory only, discarded after registration. No raw images in the saved project.
    gray: np.ndarray | None = field(default=None, compare=False, repr=False)
    alternatives: tuple["Scene", ...] = field(default=(), compare=False, repr=False)
    structure: Structure = field(default_factory=Structure)
    focal_35mm: float | None = None
    features: "FloorFeatures | None" = None
    visible: np.ndarray | None = field(default=None, compare=False, repr=False)


@dataclass(frozen=True)
class _Box:
    kind: str
    score: float
    left: float
    top: float
    right: float
    bottom: float

    def overlaps(self, other: "_Box") -> bool:
        if self.kind != other.kind and not {self.kind, other.kind} <= {"chair", "sofa", "bench", "bed"}:
            return False
        w = min(self.right, other.right) - max(self.left, other.left)
        h = min(self.bottom, other.bottom) - max(self.top, other.top)
        if w <= 0 or h <= 0:
            return False
        area = (self.right - self.left) * (self.bottom - self.top)
        area += (other.right - other.left) * (other.bottom - other.top)
        return w * h / (area - w * h) > .45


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
    import onnxruntime as ort

    if not _verified(MODEL):
        raise RuntimeError(_UNAVAILABLE)
    options = ort.SessionOptions()
    options.intra_op_num_threads = min(4, os.cpu_count() or 1)
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return ort.InferenceSession(str(MODEL), options, providers=["CPUExecutionProvider"])


def _decode(output: np.ndarray, width: int, height: int) -> list[_Box]:
    # YOLOX has three feature levels, concatenated in row-major order.
    boxes = []
    offset = 0
    for stride in (8, 16, 32):
        side = _EDGE // stride
        layer = output[offset:offset + side * side]
        offset += side * side
        classes = layer[:, 5:].argmax(axis=1)
        scores = layer[:, 4] * layer[:, 5:].max(axis=1)
        for i in np.flatnonzero(scores >= .35):
            kind = _KINDS.get(int(classes[i]))
            if not kind:
                continue
            dx, dy, log_w, log_h = layer[i, :4]
            x, y = (float(dx) + i % side) * stride, (float(dy) + i // side) * stride
            rx, ry = math.exp(log_w) * stride / 2, math.exp(log_h) * stride / 2
            l, r = max(0, (x - rx) / width), min(1, (x + rx) / width)
            t, b = max(0, (y - ry) / height), min(1, (y + ry) / height)
            if r - l >= .025 and b - t >= .035:
                boxes.append(_Box(kind, float(scores[i]), l, t, r, b))
    keep: list[_Box] = []
    for box in sorted(boxes, key=lambda b: -b.score):
        if not any(box.overlaps(other) for other in keep):
            keep.append(box)
        if len(keep) == 40:
            break
    return keep


def _detect(image: Image.Image) -> list[_Box]:
    # Input is BGR, 0–255, with bottom/right padding. Undo the padding before sampling the source.
    scale = _EDGE / max(image.size)
    w, h = [max(1, round(d * scale)) for d in image.size]
    frame = np.full((_EDGE, _EDGE, 3), 114, dtype=np.float32)
    frame[:h, :w] = np.asarray(image.resize((w, h), Image.Resampling.BILINEAR))[:, :, ::-1]
    tensor = np.ascontiguousarray(frame.transpose(2, 0, 1)[None])
    try:
        session = _session()
        output = session.run(None, {"images": tensor})[0][0]
    except Exception as exc:
        raise RuntimeError(_UNAVAILABLE) from exc
    return _decode(output, w, h)


def _photo(payload: bytes, suffix: str) -> tuple[Image.Image, float | None]:
    try:
        with Image.open(BytesIO(payload), formats=(_PHOTOS[suffix],)) as image:
            if min(image.size) < 128 or image.width * image.height > 24_000_000 or getattr(image, "is_animated", False):
                raise ValueError(_INVALID)
            # FocalLengthIn35mmFilm. Missing on most resized or shared photographs.
            focal = image.getexif().get_ifd(34665).get(41989)
            image.thumbnail((1280, 1280))
            rgb = ImageOps.exif_transpose(image).convert("RGB")
            return rgb, focal if isinstance(focal, int) and 15 <= focal <= 40 else None
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError(_INVALID) from exc


_VIEWS = 6
_CANDIDATES = 36
_SECONDS = 120


def _duration(source: Path, demux: list[str]) -> float | None:
    probe = shutil.which("ffprobe")
    if probe:
        try:
            result = subprocess.run([
                probe, "-v", "error", "-protocol_whitelist", "file", *demux,
                "-show_entries", "format=duration", "-of", "csv=p=0", str(source),
            ], check=True, timeout=3, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            duration = float(result.stdout)
            if math.isfinite(duration) and 0 < duration <= 86400:
                return duration
        except (OSError, ValueError, subprocess.SubprocessError):
            pass  # Some valid WebM clips omit their duration.
    return None


def _windows(duration: float | None):
    # Bounded input time, including when the container declares a much longer
    # timeline. Seek before decoding, not after decoding the entire prefix.
    if duration is None or duration <= _SECONDS:
        yield 0., duration or _SECONDS, _CANDIDATES
        return
    length = _SECONDS / _VIEWS
    for i in range(_VIEWS):
        yield (duration-length)*i/(_VIEWS-1), length, _CANDIDATES//_VIEWS


@dataclass(frozen=True, eq=False)
class _Candidate:
    path: Path
    thumbnail: np.ndarray
    quality: float


def _candidate(path: Path) -> _Candidate:
    with Image.open(path, formats=("PPM",)) as frame:
        small = frame.resize((224, 144), Image.Resampling.BILINEAR)
    gray = np.asarray(small.convert("L"), dtype=np.float32)
    # Compare edge acuity to contrast so a detailed but shaky pan
    # does not automatically outrank a stationary view of a bare room.
    center = gray[1:-1, 1:-1]
    response = 4*center-gray[:-2, 1:-1]-gray[2:, 1:-1]-gray[1:-1, :-2]-gray[1:-1, 2:]
    detail = float(np.mean(np.minimum(np.abs(response), 60)))
    exposure = float(np.mean((gray > 10) & (gray < 245)))
    sharpness = min(1., detail/(.12*float(gray.std())+2))
    thumb = np.asarray(small.resize((20, 14), Image.Resampling.BILINEAR), dtype=np.float32)
    return _Candidate(path, thumb, (.18+.82*sharpness)*(.3+.7*exposure))


def _distance(a: _Candidate, b: _Candidate) -> float:
    # Suppress small autoexposure changes without discarding different hues.
    delta = a.thumbnail-b.thumbnail
    return float(np.mean(np.abs(delta-np.clip(delta.mean(), -14, 14))))


def _keyframes(candidates: list[_Candidate]) -> list[_Candidate]:
    """Prefer sharp views first, then cover new portions of the room."""
    remaining = list(candidates)
    chosen: list[_Candidate] = []
    nearest = dict.fromkeys(remaining, 32.)
    order = {c: i for i, c in enumerate(candidates)}
    spacing = max(1., len(candidates)/_VIEWS)

    def score(c: _Candidate) -> float:
        # Avoid spending the whole budget on adjacent frames from one fast
        # pan. A brief but distinct view can still beat a distant near-copy.
        gap = min((abs(order[c]-order[key]) for key in chosen), default=spacing)
        return c.quality * nearest[c] * min(1., gap/spacing)

    while remaining and len(chosen) < _VIEWS:
        best = max(remaining, key=score)
        chosen.append(best)
        remaining.remove(best)
        for candidate in remaining:
            nearest[candidate] = min(nearest[candidate], _distance(candidate, best))
        remaining = [c for c in remaining if nearest[c] >= 4 and c.quality >= .25*chosen[0].quality]
    return sorted(chosen, key=lambda c: c.path)


def _video(payload: bytes, suffix: str) -> list[Image.Image]:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("영상 분석에 필요한 FFmpeg를 서버에서 찾지 못했습니다.")
    with TemporaryDirectory(prefix="place-frames-") as directory:
        root = Path(directory)
        source = root / ("source." + suffix)
        source.write_bytes(payload)
        # Fixed path and explicit demuxer. No playlists, network protocols or external references.
        demux = ["-f", "matroska"] if suffix == "webm" else ["-f", "mov", "-enable_drefs", "0"]
        duration = _duration(source, demux)
        deadline = monotonic()+15
        try:
            for index, (start, length, count) in enumerate(_windows(duration)):
                # Some WebM streams lack duration. Begin densely and widen the
                # spacing to cover the two-minute budget without seeking.
                schedule = (f"selected_n*{length/count:.8f}" if duration else
                            "selected_n*0.25+selected_n*selected_n*0.09")
                args = [
                    ffmpeg, "-nostdin", "-v", "error", "-protocol_whitelist", "file", *demux,
                    "-threads", "2", "-max_pixels", "16777216",
                    *(["-ss", f"{start:.6f}"] if start else []), "-t", f"{length:.6f}", "-i", str(source),
                    "-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", str(count), "-fps_mode", "passthrough",
                    "-vf", (rf"select=gte(t-start_t\,{schedule}),"
                            "scale=960:960:force_original_aspect_ratio=decrease"),
                    "-threads", "1", "-pix_fmt", "rgb24", str(root / f"shot-{index}-%02d.ppm"),
                ]
                remaining = deadline-monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(args, 15)
                subprocess.run(args, check=True, timeout=remaining, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            candidates = [_candidate(path) for path in sorted(root.glob("shot-*.ppm"))]
            frames = []
            for key in _keyframes(candidates):
                with Image.open(key.path, formats=("PPM",)) as frame:
                    frames.append(frame.convert("RGB"))
            if frames:
                return frames
        except (subprocess.SubprocessError, OSError) as exc:
            raise ValueError("영상 프레임을 읽지 못했습니다. 짧은 MP4·MOV·WebM 영상을 선택하세요.") from exc
        raise ValueError("영상에 분석할 장면이 없습니다.")


def _color(pixels: np.ndarray) -> str:
    rgb = np.median(pixels.reshape(-1, 3), axis=0)
    return "#" + "".join(f"{round(v):02x}" for v in rgb)


def _bookcases(image: Image.Image) -> list[Detection]:
    """Shelf hints for library scenes, separate from the COCO object scores.

    A strip must show dense, persistent spine edges and regularly spaced shelf
    fronts at the same slope. Only runs of neighbouring strips count. A run
    indicates wall coverage, not a measured number or size of physical cabinets.
    """
    h = min(960, max(144, round(768 * image.height / image.width)))
    rgb = np.asarray(image.resize((768, h)), dtype=np.float32)
    red, green, blue = rgb.transpose(2, 0, 1)
    wood = (red - blue > 25) & (green - blue > 4) & (red - green > 5)
    gray = rgb.mean(axis=2)
    dx = np.diff(gray, axis=1)
    vertical = (np.abs(dx[3:]) > 22) & (np.abs(dx[:-3]) > 22) & (dx[3:] * dx[:-3] > 0)
    dy = np.clip(np.diff(gray, axis=0), -64, 64)
    rows = np.arange(h - 20)[:, None] + 9
    cols = np.arange(64)
    slopes = [np.rint((cols - 32) * tilt / 32).astype(int) for tilt in range(-8, 9, 2)]
    strips = []
    for x in range(0, 768, 64):
        profile, best = None, None
        for y in range(0, h - 140, 24):
            density = vertical[y:y + 125, x:x + 63].mean()
            if density < .135:
                continue
            timber = wood[y:y + 128, x:x + 64]
            if timber.mean() < .13:
                continue
            if profile is None:
                profile = np.stack([dy[rows + shift, cols + x].mean(axis=1) for shift in slopes])
            lines = profile[:, y:y + 120]
            # Positive autocorrelation requires the same edge polarity on several shelves.
            repeat = math.sqrt(max(
                np.maximum(0, lines[:, :-lag] * lines[:, lag:]).mean(axis=1).max()
                for lag in range(9, 37)
            ))
            score = float(density * repeat)
            if repeat >= 7.75 and score >= 1.6 and (best is None or score > best[0]):
                tones = rgb[y:y + 128, x:x + 64][timber]
                best = (score, y, _color(tones))
        strips.append(best)

    hints = []
    for present, group in groupby(enumerate(strips), key=lambda pair: pair[1] is not None):
        run = list(group)
        if not present or len(run) < 2:
            continue
        count = max(1, round(len(run) / 2.75))
        for n in range(count):
            position = (n + .5) * len(run) / count
            score, row, color = run[int(position)][1]
            x = (run[0][0] + position) / len(strips)
            hints.append(Detection("bookcase", round(x, 4), round(.96 - .12 * (row + 64) / h, 4),
                                   round(min(.75, .25 * score), 4), color))
    return hints


def _aspect(depth: np.ndarray | None, focal: float | None, image: Image.Image) -> float | None:
    # For a view from the entrance facing a flat rear wall, width / camera-to-wall
    # distance is its projected width divided by focal length. Require both side
    # walls to approach the camera and a consistent central plateau across rows.
    if depth is None or focal is None:
        return None
    spans = []
    for line in depth[20:41:2]:
        level = float(np.median(line[41:55]))
        if level > .2 or min(np.median(line[:6]), np.median(line[-6:])) < level + .14:
            continue
        near = np.flatnonzero(line > level + .05)
        left, right = near[near < 48], near[near >= 48]
        if left.size and right.size and 8 <= left[-1] <= 34 and 61 <= right[0] <= 87:
            spans.append(int(right[0] - left[-1] - 1))
    if len(spans) < 7 or np.ptp(spans) > 6:
        return None
    sensor_width = math.hypot(36, 24) * image.width / math.hypot(*image.size)
    ratio = float(np.median(spans)) / depth.shape[1] * sensor_width / focal
    return round(ratio, 2) if .5 <= ratio <= 2 else None


def _counter_hint(gray: np.ndarray, items: list[Detection]) -> Detection | None:
    """A long service ledge with a plain front, countertop object and seating to its side.

    This is only a furnishing suggestion. A single horizontal edge could equally be
    a window sill or a sign. Require a change in texture below it and a clear span.
    """
    plants = [o for o in items if o.kind == "plant" and o.bounds and o.bounds[3] > .5]
    chairs = [o for o in items if o.kind == "chair"]
    if not plants or len(chairs) < 2:
        return None
    h, w = gray.shape
    # Look for a continuous step across most of the photograph. A slight camera
    # tilt can move the edge a few pixels between the two ends.
    low, high = int(.55*h), int(.8*h)
    delta = np.abs(gray[low+4:high+4].astype(float) - gray[low-4:high-4])
    support = delta > 55
    for row in np.argsort(support.sum(axis=1))[::-1][:6]:
        if support[row].mean() < .51:
            break
        y = (low + int(row))/h
        cols = np.flatnonzero(support[row])
        a, b = (float(q)/w for q in np.quantile(cols, (.05, .95)))
        top = [o for o in plants if a < o.x < b and 0 <= y-o.bounds[3] < .12]
        if not top or sum(c.x < a or c.x > b for c in chairs) < 2:
            continue
        if any(a < c.x < b and c.bounds and c.bounds[3] > y-.1 for c in chairs):
            continue
        x1, x2 = int(a*w), int(b*w)
        above = gray[int((y-.13)*h):int((y-.03)*h), x1:x2]
        below = gray[int((y+.04)*h):int((y+.18)*h), x1:x2]
        if np.abs(np.diff(above.astype(float), axis=0)).mean() < 2 * np.abs(np.diff(below.astype(float), axis=0)).mean()+3:
            continue
        shade = round(float(np.median(below)))
        return Detection("counter_hint", (a+b)/2, top[0].y, .5, "#" + f"{shade:02x}"*3,
                         (a, y, b, min(1., y+.18)))
    return None


def _describe(image: Image.Image, boxes: list[_Box], count: int, focal: float | None) -> Scene:
    rgb = np.asarray(image.resize((320, 240)))
    background = np.ones(rgb.shape[:2], dtype=bool)
    depth = None
    if depth_estimate.MODEL.is_file() and (boxes or focal):
        try:
            depth = np.asarray(depth_estimate.estimate(image))
        except ValueError:
            pass  # A flat image can still supply object classes and a palette.
    items = []
    for box in boxes:
        x = (box.left + box.right) / 2
        # Lower contacts are closer in a level photograph. Relative inverse depth
        # helps separate overlapping rows; neither signal yields metric distance.
        far = min(1, (1 - box.bottom) * 1.8)
        if depth is not None:
            col, row = round(x * 95), round((box.top * .3 + box.bottom * .7) * 71)
            patch = depth[max(0, row - 2):row + 3, max(0, col - 2):col + 3]
            far = .45 * far + .55 * (1 - float(np.median(patch)))
        l, r = round(320 * box.left), round(320 * box.right)
        t, b = round(240 * box.top), round(240 * box.bottom)
        background[t:b, l:r] = False
        dx, dy = (r - l) // 4, (b - t) // 4
        color = _color(rgb[t + dy:b - dy, l + dx:r - dx])
        items.append(Detection(box.kind, round(float(x), 4), round(float(far), 4), round(box.score, 4), color,
                               (box.left, box.top, box.right, box.bottom)))

    def band(start, end):
        patch = rgb[start:end]
        clear = patch[background[start:end]]
        return _color(clear if len(clear) > 100 else patch)

    items.extend(_bookcases(image))
    gray = image.convert("L")
    gray.thumbnail((900, 900))
    if hint := _counter_hint(np.asarray(gray), items):
        items.append(hint)
    # Even a video frame without furniture may show a window above the tables.
    structure = observe(image, depth)
    return Scene(items, count, structure.wall_color or band(35, 106), structure.floor_color or band(203, 237),
                 _aspect(depth, focal, image), np.asarray(gray), structure=structure, focal_35mm=focal)


def analyze(payload: bytes, suffix: str) -> Scene:
    """No upload or inference-time download. Never merge unregistered views."""
    suffix = suffix.lower().removeprefix(".")
    if suffix not in _PHOTOS and suffix not in _VIDEOS:
        raise ValueError("JPG·PNG·WebP 사진 또는 MP4·MOV·WebM 영상을 선택하세요.")
    limit = 32 if suffix in _VIDEOS else 16
    if not payload or len(payload) > limit * 1024**2:
        raise ValueError(f"비어 있지 않은 {limit}MB 이하 파일을 선택하세요.")
    with _LOCK:
        if suffix in _PHOTOS:
            image, focal = _photo(payload, suffix)
            return _describe(image, _detect(image), 1, focal)
        frames = _video(payload, suffix)
        candidates = []
        seen = set()
        for frame in frames:
            digest = hashlib.sha256(frame.tobytes()).digest()
            if digest not in seen:
                candidates.append(_describe(frame, _detect(frame), 1, None))
                seen.add(digest)
        candidates.sort(key=lambda view: sum(item.confidence for item in view.items), reverse=True)
        return replace(candidates[0], frame_count=len(frames), alternatives=tuple(candidates[1:]))


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--install", action="store_true", required=True)
    parser.parse_args()
    _install()
    print(f"Verified {MODEL} (SHA-256 {SHA256})")
