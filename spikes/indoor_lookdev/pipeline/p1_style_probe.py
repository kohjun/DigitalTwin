"""Phase 1: 키프레임·참고 사진에서 style_spec 초안의 수치 근거를 잽니다(사람이 보고 판단하는 값의 보조).

    uv run python spikes/indoor_lookdev/pipeline/p1_style_probe.py

이미지마다 고정 영역의 평균색을 잽니다. 세로 화면 기준으로 영역을 잡습니다.
- 바닥: 아래 18–3%, 가운데 50%
- 천장: 위 0–12%
- 벽: 높이 35–55%, 좌우 끝 15%

광원 색온도는 밝기 상위 0.3%(포화 제외) 화소의 평균 색도로 McCamy 근사를 씁니다. 전체 화면의 회색 가정(gray world)
색온도도 같이 냅니다. 카메라 자동 화이트밸런스가 이미 보정한 값이라 둘 다 '추정'입니다.

출력: output/style_probe.json
"""

from __future__ import annotations

import statistics
from pathlib import Path

import common
import numpy as np
from PIL import Image

REGIONS = {
    "floor": (0.82, 0.97, 0.25, 0.75),
    "ceiling": (0.0, 0.12, 0.0, 1.0),
    "wall_left": (0.35, 0.55, 0.0, 0.15),
    "wall_right": (0.35, 0.55, 0.85, 1.0),
}


def srgb_to_linear(c):
    c = c / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def cct_mccamy(rgb_linear) -> float | None:
    r, g, b = rgb_linear
    x_ = 0.4124 * r + 0.3576 * g + 0.1805 * b
    y_ = 0.2126 * r + 0.7152 * g + 0.0722 * b
    z_ = 0.0193 * r + 0.1192 * g + 0.9505 * b
    total = x_ + y_ + z_
    if total <= 0:
        return None
    x, y = x_ / total, y_ / total
    n = (x - 0.3320) / (0.1858 - y)
    cct = 449 * n**3 + 3525 * n**2 + 6823.3 * n + 5520.33
    return float(cct) if 1000 < cct < 20000 else None


def hexify(rgb) -> str:
    return "#{:02x}{:02x}{:02x}".format(*(int(round(v)) for v in rgb))


def probe(path: Path) -> dict:
    with Image.open(path) as image:
        array = np.asarray(image.convert("RGB"), dtype=np.float32)
    h, w, _ = array.shape
    out = {"file": common.rel(path), "size": [w, h]}
    for name, (r0, r1, c0, c1) in REGIONS.items():
        patch = array[int(r0 * h) : int(r1 * h), int(c0 * w) : int(c1 * w)].reshape(-1, 3)
        out[name] = {"mean_srgb": [round(float(v), 1) for v in patch.mean(axis=0)], "hex": hexify(patch.mean(axis=0))}
    luma = 0.2126 * array[..., 0] + 0.7152 * array[..., 1] + 0.0722 * array[..., 2]
    flat = luma.reshape(-1)
    threshold = np.percentile(flat, 99.7)
    mask = (luma >= threshold) & (array.max(axis=2) < 250)
    lights = array[mask]
    out["light_cct_k"] = round(cct_mccamy(srgb_to_linear(lights).mean(axis=0))) if len(lights) > 50 and cct_mccamy(srgb_to_linear(lights).mean(axis=0)) else None
    mid = array[(luma > 30) & (luma < 220)]
    out["grayworld_cct_k"] = round(cct_mccamy(srgb_to_linear(mid).mean(axis=0))) if len(mid) and cct_mccamy(srgb_to_linear(mid).mean(axis=0)) else None
    out["median_luma"] = round(float(np.median(flat)), 1)
    out["p99_luma"] = round(float(np.percentile(flat, 99)), 1)
    return out


def main() -> int:
    common.utf8_console()
    images = sorted((common.OUTPUT / "frames" / "key").glob("key_*.jpg")) + sorted((common.INPUT / "photos").glob("*.jp*g"))
    if not images:
        print("키프레임과 사진이 없습니다. p1_frames.py를 먼저 실행하세요")
        return 2
    rows = [probe(p) for p in images]
    summary = {}
    for region in REGIONS:
        values = np.array([r[region]["mean_srgb"] for r in rows])
        median = np.median(values, axis=0)
        summary[region] = {"median_srgb": [round(float(v), 1) for v in median], "hex": hexify(median)}
    for key in ("light_cct_k", "grayworld_cct_k", "median_luma"):
        values = [r[key] for r in rows if r[key]]
        summary[key] = {"median": round(statistics.median(values)), "min": min(values), "max": max(values)} if values else None
    common.write_json(common.OUTPUT / "style_probe.json", {"summary": summary, "images": rows, "_note": "자동 화이트밸런스·노출이 적용된 영상·사진 기준 추정값"})
    print(f"[p1_style_probe] 이미지 {len(rows)}장 → {common.rel(common.OUTPUT / 'style_probe.json')}")
    for region in REGIONS:
        print(f"  {region:10} {summary[region]['hex']} {summary[region]['median_srgb']}")
    print(f"  광원 색온도(추정) 중앙 {summary['light_cct_k']}, 회색 가정 {summary['grayworld_cct_k']}, 밝기 중앙 {summary['median_luma']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
