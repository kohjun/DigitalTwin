"""로컬 Tesseract로 도면 글자를 읽습니다(외부 전송 없음, 사용자 허락 2026-11-25).

벡터 PDF의 글자가 윤곽선(채움 경로)으로 바뀌어 있을 때 씁니다. 렌더링한 페이지를 자르지 않고, 글자 덩어리의
윤곽선만 짝홀 규칙으로 다시 그려 읽습니다. 그래서 치수선·가구 선이 글자에 섞이지 않습니다.

환경 변수: EDT_TESSERACT(실행 파일), EDT_TESSDATA(언어 데이터 폴더, 기본 var/tessdata)
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import subprocess
import tempfile
from pathlib import Path

import common
from PIL import Image, ImageChops, ImageDraw

TESSERACT = os.environ.get("EDT_TESSERACT", r"C:\Program Files\Tesseract-OCR\tesseract.exe")
TESSDATA = os.environ.get("EDT_TESSDATA", str(common.REPO / "var" / "tessdata"))
PX_PER_PT = 14.0
MARGIN_PX = 24


def available() -> bool:
    return Path(TESSERACT).exists() and Path(TESSDATA).exists()


def render(rings: list[list[tuple[float, float]]], angle_deg: float, flip: bool) -> Image.Image:
    """글자 윤곽선을 기준선이 수평이 되도록 돌려 흑백 이미지로 그립니다(짝홀 채움)."""
    theta = math.radians(-angle_deg + (180.0 if flip else 0.0))
    cos, sin = math.cos(theta), math.sin(theta)
    pts = [p for ring in rings for p in ring]
    cx = sum(p[0] for p in pts) / len(pts)
    cy = sum(p[1] for p in pts) / len(pts)
    rotated = [[((x - cx) * cos - (y - cy) * sin, (x - cx) * sin + (y - cy) * cos) for x, y in ring] for ring in rings]
    xs = [p[0] for ring in rotated for p in ring]
    ys = [p[1] for ring in rotated for p in ring]
    x0, y1 = min(xs), max(ys)
    width = int((max(xs) - x0) * PX_PER_PT) + 2 * MARGIN_PX
    height = int((y1 - min(ys)) * PX_PER_PT) + 2 * MARGIN_PX
    canvas = Image.new("1", (max(width, 8), max(height, 8)), 0)
    for ring in rotated:
        if len(ring) < 3:
            continue
        mask = Image.new("1", canvas.size, 0)
        ImageDraw.Draw(mask).polygon([((x - x0) * PX_PER_PT + MARGIN_PX, (y1 - y) * PX_PER_PT + MARGIN_PX) for x, y in ring], fill=1)
        canvas = ImageChops.logical_xor(canvas, mask)
    return ImageChops.invert(canvas.convert("L"))


def read(image: Image.Image, lang: str, psm: int, whitelist: str | None = None) -> tuple[str, float]:
    # 이 PC의 Tesseract는 stdout과 결과 파일 모두 시스템 코드페이지(CP949)로 씁니다. UTF-8이 아니면 CP949로 읽습니다.
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "text.png"
        image.save(path)
        base = Path(folder) / "out"
        command = [TESSERACT, str(path), str(base), "--tessdata-dir", TESSDATA, "-l", lang, "--psm", str(psm)]
        if whitelist:
            command += ["-c", f"tessedit_char_whitelist={whitelist}"]
        command.append("tsv")
        subprocess.run(command, capture_output=True, timeout=30, check=False)
        tsv = base.with_suffix(".tsv")
        raw = tsv.read_bytes() if tsv.exists() else b""
    try:
        output = raw.decode("utf-8")
    except UnicodeDecodeError:
        output = raw.decode("cp949", errors="replace")
    words, confs = [], []
    for line in output.splitlines()[1:]:
        cols = line.split("\t")
        if len(cols) == 12 and cols[11].strip() and float(cols[10]) >= 0:
            words.append(cols[11].strip())
            confs.append(float(cols[10]))
    return " ".join(words), (sum(confs) / len(confs) if confs else 0.0)


class Cache:
    """같은 글자 덩어리는 다시 읽지 않습니다(output/ocr_cache.json)."""

    def __init__(self, path: Path):
        self.path = path
        self.data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}

    @staticmethod
    def key(rings, mode: str) -> str:
        digest = hashlib.sha1(mode.encode())
        for ring in rings:
            for x, y in ring:
                digest.update(f"{x:.2f},{y:.2f};".encode())
        return digest.hexdigest()

    def get(self, key):
        return self.data.get(key)

    def put(self, key, value):
        self.data[key] = value

    def save(self):
        common.write_json(self.path, self.data)


def read_cluster(rings, angle_deg: float, mode: str, cache: Cache) -> dict:
    """mode: 'dim'(숫자) | 'label'(한글·영문). 0°/180°(덩어리가 정사각에 가까우면 ±90°도) 중 신뢰도 높은 것."""
    key = Cache.key(rings, mode)
    hit = cache.get(key)
    if hit is not None:
        return hit
    xs = [p[0] for ring in rings for p in ring]
    ys = [p[1] for ring in rings for p in ring]
    span = max(max(xs) - min(xs), max(ys) - min(ys))
    angles = [angle_deg, angle_deg + 180.0]
    if span < 12:  # 한두 글자: 방향이 모호
        angles += [angle_deg + 90.0, angle_deg - 90.0]
    best = {"text": "", "conf": 0.0, "angle": angle_deg}
    for angle in angles:
        image = render(rings, angle, False)
        if mode == "dim":
            text, conf = read(image, "eng", 7, "0123456789,.")
        else:
            text, conf = read(image, "kor+eng", 7)
            if conf < 60:
                text6, conf6 = read(image, "kor+eng", 6)
                if conf6 > conf:
                    text, conf = text6, conf6
        if conf > best["conf"]:
            best = {"text": text, "conf": round(conf, 1), "angle": round(angle % 360, 1)}
    cache.put(key, best)
    return best
