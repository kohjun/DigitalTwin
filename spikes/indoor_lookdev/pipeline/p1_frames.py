"""Phase 1: 원테이크 영상 → 3DGS용 선명 프레임 + 재질·조명 분석용 키프레임 + 접촉 시트.

    uv run python spikes/indoor_lookdev/pipeline/p1_frames.py [--video 파일] [--sharp 150] [--key 20] [--out 폴더]

1. ffprobe로 해상도·회전·프레임률·HDR(HLG/PQ) 여부를 읽습니다.
2. 분석용으로 한 번 디코드합니다(높이 360px 회색조, 최대 30fps). 프레임마다 라플라시안 분산(선명도)과
   평균 밝기를 잽니다. HDR이면 SDR로 톤 매핑한 뒤 잽니다.
3. 3DGS용: 영상을 --sharp개 시간 구간으로 나눠 구간마다 가장 선명한 프레임을 고릅니다. 카메라가 지나간 곳을
   빠짐없이 덮으면서 흔들린 프레임을 피하는 방식입니다. 너무 어둡거나 밝은 프레임, 전체 중앙값의
   BLUR_FLOOR배보다 흐린 프레임은 고르지 않고 빈 구간으로 보고합니다.
4. 키프레임: 고른 선명 프레임을 --key개 시간 구간으로 다시 나눠 구간마다 가장 선명한 것을 고릅니다.
5. 고른 프레임만 원본 해상도에서 한 번에 뽑아(select 필터) 긴 변 --max-side px JPEG로 저장합니다.

출력(--out, 기본 output/):
- frames/sharp/sharp_0001_t0000.40.jpg …   3DGS 입력
- frames/key/key_01_t0000.40.jpg …         재질·조명 분석
- keyframes_sheet.png                        키프레임 접촉 시트(시각, 선명도 표시)
- frames/manifest.json                       영상 정보, 프레임별 선명도·밝기, 고른 프레임, 빈 구간
"""

from __future__ import annotations

import argparse
import json
import shutil
import statistics
import subprocess
from pathlib import Path

import common
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ANALYSIS_HEIGHT = 360
MAX_ANALYSIS_FPS = 30.0
BLUR_FLOOR = 0.35  # 전체 선명도 중앙값의 이 비율보다 흐리면 버림
DARK, BRIGHT = 20.0, 235.0  # 평균 밝기(0–255) 허용 범위
SHARP_RANGE = (120, 180)
KEY_RANGE = (15, 25)
SHEET_COLUMNS = 5
SHEET_TILE_W = 384
HDR_TRANSFERS = {"arib-std-b67": "HLG", "smpte2084": "PQ"}
# HDR → SDR(BT.709). zscale(libzimg)과 tonemap 필터를 씁니다.
TONEMAP = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,"


def probe(video: Path) -> dict:
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_streams", "-show_format", "-of", "json", str(video)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    data = json.loads(result.stdout)
    stream = data["streams"][0]
    width, height = int(stream["width"]), int(stream["height"])
    rotation = 0
    for side in stream.get("side_data_list", []):
        if "rotation" in side:
            rotation = int(float(side["rotation"]))
    if "rotate" in stream.get("tags", {}):
        rotation = int(stream["tags"]["rotate"])
    if abs(rotation) % 180 == 90:  # ffmpeg가 디코드할 때 자동으로 돌리므로 표시 크기 기준으로 바꿉니다.
        width, height = height, width
    num, den = (stream.get("avg_frame_rate") or stream.get("r_frame_rate") or "30/1").split("/")
    fps = float(num) / float(den) if float(den) else 30.0
    duration = float(stream.get("duration") or data["format"].get("duration") or 0.0)
    transfer = stream.get("color_transfer")
    return {
        "path": common.rel(video),
        "codec": stream.get("codec_name"),
        "width": width,
        "height": height,
        "rotation_deg": rotation,
        "fps": round(fps, 3),
        "duration_s": round(duration, 3),
        "pix_fmt": stream.get("pix_fmt"),
        "color_transfer": transfer,
        "hdr": HDR_TRANSFERS.get(transfer),
        "frames_reported": int(stream["nb_frames"]) if str(stream.get("nb_frames", "")).isdigit() else None,
    }


def even(value: float) -> int:
    return max(2, int(round(value / 2)) * 2)


def analyse(video: Path, info: dict, fps: float) -> tuple[list[float], list[float]]:
    """분석용 디코드: 프레임마다 (라플라시안 분산, 평균 밝기)."""
    height = ANALYSIS_HEIGHT
    width = even(height * info["width"] / info["height"])
    chain = (TONEMAP if info["hdr"] else "") + f"fps={fps},scale={width}:{height},format=gray"
    command = ["ffmpeg", "-v", "error", "-i", str(video), "-vf", chain, "-f", "rawvideo", "-pix_fmt", "gray", "-"]
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    size = width * height
    sharpness, brightness = [], []
    while True:
        buffer = process.stdout.read(size)
        if len(buffer) < size:
            break
        image = np.frombuffer(buffer, np.uint8).reshape(height, width).astype(np.float32)
        centre = image[1:-1, 1:-1]
        laplacian = image[1:-1, :-2] + image[1:-1, 2:] + image[:-2, 1:-1] + image[2:, 1:-1] - 4.0 * centre
        sharpness.append(float(laplacian.var()))
        brightness.append(float(image.mean()))
    _, error = process.communicate()
    if process.returncode != 0:
        raise RuntimeError(f"ffmpeg 분석 디코드 실패: {error.decode('utf-8', 'replace')[-800:]}")
    return sharpness, brightness


def pick(sharpness: list[float], brightness: list[float], count: int, fps: float) -> tuple[list[int], list[dict], dict]:
    """시간 구간마다 가장 선명한 프레임. 버린 이유와 빈 구간도 돌려줍니다."""
    median = statistics.median(sharpness)
    floor = median * BLUR_FLOOR
    usable = [DARK <= b <= BRIGHT and s >= floor for s, b in zip(sharpness, brightness, strict=True)]
    chosen, empty = [], []
    for bin_index, indices in enumerate(np.array_split(np.arange(len(sharpness)), count)):
        if len(indices) == 0:
            continue
        candidates = [int(i) for i in indices if usable[i]]
        if candidates:
            chosen.append(max(candidates, key=lambda i: sharpness[i]))
        else:
            empty.append({"bin": bin_index, "start_s": round(indices[0] / fps, 2), "end_s": round((indices[-1] + 1) / fps, 2)})
    # 빈 구간만큼 모자라면, 이미 고른 프레임과 너무 붙지 않는 선명한 프레임으로 채웁니다.
    # 빈 구간 자체는 그대로 보고합니다(그 시간에 지나간 곳은 3DGS 구멍 위험).
    backfilled = 0
    gap = max(2, len(sharpness) // (count * 2))
    taken = set(chosen)
    for i in sorted(range(len(sharpness)), key=lambda i: -sharpness[i]):
        if len(chosen) >= count:
            break
        if usable[i] and i not in taken and all(abs(i - j) >= gap for j in chosen):
            chosen.append(i)
            taken.add(i)
            backfilled += 1
    chosen.sort()
    stats = {
        "median": round(median, 1),
        "p10": round(float(np.percentile(sharpness, 10)), 1),
        "p90": round(float(np.percentile(sharpness, 90)), 1),
        "floor": round(floor, 1),
        "rejected_blur": sum(1 for s in sharpness if s < floor),
        "rejected_exposure": sum(1 for b in brightness if not DARK <= b <= BRIGHT),
        "backfilled": backfilled,
    }
    return chosen, empty, stats


def extract(video: Path, info: dict, fps: float, targets: dict[int, Path], max_side: int) -> None:
    """고른 프레임만 저장합니다. 분석과 같은 fps 필터로 한 번 디코드해 프레임 번호가 정확히 일치합니다.

    ffmpeg select 식(eq(n,..)+…)은 프레임이 100개를 넘으면 필터 초기화가 실패해서, RGB로 파이프에 받아
    고른 번호만 Pillow로 JPEG(품질 95, 4:4:4) 저장합니다.
    """
    scale = min(1.0, max_side / max(info["width"], info["height"]))
    width, height = even(info["width"] * scale), even(info["height"] * scale)
    chain = (TONEMAP if info["hdr"] else "") + f"fps={fps},scale={width}:{height}:flags=lanczos,format=rgb24"
    command = ["ffmpeg", "-v", "error", "-i", str(video), "-vf", chain, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    size, last, index = width * height * 3, max(targets), 0
    try:
        while index <= last:
            buffer = process.stdout.read(size)
            if len(buffer) < size:
                break
            if index in targets:
                Image.frombuffer("RGB", (width, height), buffer, "raw", "RGB", 0, 1).save(targets[index], quality=95, subsampling=0)
            index += 1
    finally:
        process.kill()  # 마지막 고른 프레임 뒤는 디코드하지 않습니다.
        _, error = process.communicate()
    missing = [i for i, path in targets.items() if not path.exists()]
    if missing:
        raise RuntimeError(f"프레임 {len(missing)}개를 뽑지 못했습니다(첫 번호 {missing[0]}): {error.decode('utf-8', 'replace')[-800:]}")


def clear(folder: Path, pattern: str) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob(pattern):
        old.unlink()


def contact_sheet(keys: list[dict], info: dict, target: Path) -> None:
    def font(size, bold=False):
        try:
            return ImageFont.truetype(rf"C:\Windows\Fonts\{'malgunbd' if bold else 'malgun'}.ttf", size)
        except OSError:
            return ImageFont.load_default(size)

    tile_h = int(SHEET_TILE_W * info["height"] / info["width"])
    label_h, gap, header = 30, 10, 70
    rows = (len(keys) + SHEET_COLUMNS - 1) // SHEET_COLUMNS
    width = SHEET_COLUMNS * SHEET_TILE_W + (SHEET_COLUMNS + 1) * gap
    height = header + rows * (tile_h + label_h + gap) + gap
    sheet = Image.new("RGB", (width, height), (248, 249, 251))
    draw = ImageDraw.Draw(sheet)
    hdr = f" · HDR {info['hdr']}→SDR 톤 매핑" if info["hdr"] else ""
    draw.text((gap, 12), f"keyframes · {info['path']}", font=font(22, True), fill=(31, 41, 51))
    draw.text(
        (gap, 42),
        f"{info['width']}x{info['height']} · {info['fps']}fps · {info['duration_s']:.1f}s{hdr} · 키프레임 {len(keys)}장 (S = 라플라시안 분산, 클수록 선명)",
        font=font(15),
        fill=(107, 114, 128),
    )
    for n, key in enumerate(keys):
        row, col = divmod(n, SHEET_COLUMNS)
        x = gap + col * (SHEET_TILE_W + gap)
        y = header + row * (tile_h + label_h + gap)
        with Image.open(key["file_abs"]) as image:
            sheet.paste(image.convert("RGB").resize((SHEET_TILE_W, tile_h), Image.LANCZOS), (x, y))
        minutes, seconds = divmod(key["time_s"], 60)
        draw.text((x + 4, y + tile_h + 5), f"#{n + 1:02d}  {int(minutes):02d}:{seconds:04.1f}  S={key['sharpness']:.0f}", font=font(15, True), fill=(31, 41, 51))
    sheet.save(target, optimize=True)


def main() -> int:
    common.utf8_console()
    parser = argparse.ArgumentParser(description="원테이크 영상 → 선명 프레임·키프레임·접촉 시트")
    parser.add_argument("--video", type=Path, help="영상 파일 (기본: input/walkthrough.mp4 등)")
    parser.add_argument("--sharp", type=int, default=150, help="3DGS용 선명 프레임 수 (권장 120–180)")
    parser.add_argument("--key", type=int, default=20, help="키프레임 수 (권장 15–25)")
    parser.add_argument("--max-side", type=int, default=1920, help="저장 JPEG 긴 변 px (원본보다 크게 늘리지 않음)")
    parser.add_argument("--out", type=Path, default=common.OUTPUT, help="출력 폴더 (기본: output/)")
    args = parser.parse_args()

    video = args.video or common.find_input("walkthrough", common.VIDEO_SUFFIXES)
    if video is None or not video.exists():
        print(f"영상을 찾지 못했습니다. {common.rel(common.INPUT)}/walkthrough.mp4 에 넣거나 --video로 지정하세요")
        return 2
    notes = []
    if not SHARP_RANGE[0] <= args.sharp <= SHARP_RANGE[1]:
        notes.append(f"--sharp {args.sharp}는 권장 범위 {SHARP_RANGE} 밖입니다")
    if not KEY_RANGE[0] <= args.key <= KEY_RANGE[1]:
        notes.append(f"--key {args.key}는 권장 범위 {KEY_RANGE} 밖입니다")

    info = probe(video)
    fps = min(info["fps"], MAX_ANALYSIS_FPS)
    if not 30 <= info["duration_s"] <= 180:
        notes.append(f"영상 길이 {info['duration_s']:.0f}초: 1분 내외 원테이크를 가정합니다")
    print(f"[p1_frames] {info['path']}: {info['width']}x{info['height']}, {info['fps']}fps, {info['duration_s']:.1f}s, HDR={info['hdr'] or '아님'}")

    sharpness, brightness = analyse(video, info, fps)
    if len(sharpness) < args.sharp:
        notes.append(f"분석 프레임 {len(sharpness)}장이 요청한 선명 프레임 수 {args.sharp}보다 적습니다")
    chosen, empty, stats = pick(sharpness, brightness, args.sharp, fps)
    if empty:
        notes.append(f"흔들림·노출 때문에 빈 시간 구간 {len(empty)}개: " + ", ".join(f"{e['start_s']}–{e['end_s']}s" for e in empty[:8]))

    frames_dir = args.out / "frames"
    sharp_dir, key_dir = frames_dir / "sharp", frames_dir / "key"
    clear(sharp_dir, "sharp_*.jpg")
    clear(key_dir, "key_*.jpg")
    targets = {index: sharp_dir / f"sharp_{number:04d}_t{index / fps:07.2f}.jpg" for number, index in enumerate(chosen, 1)}
    extract(video, info, fps, targets, args.max_side)
    sharp = [
        {
            "index": index,
            "time_s": round(index / fps, 3),
            "sharpness": round(sharpness[index], 1),
            "brightness": round(brightness[index], 1),
            "file": common.rel(path),
            "file_abs": path,
        }
        for index, path in targets.items()
    ]

    # 키프레임: 영상 시간을 --key개 구간으로 나눠, 구간 안 선명 프레임 중 가장 선명한 것(시간에 고르게 퍼지게)
    keys = []
    span = len(sharpness) / fps
    for k in range(args.key):
        start, end = span * k / args.key, span * (k + 1) / args.key
        inside = [row for row in sharp if start <= row["time_s"] < end]
        if not inside:
            continue
        best = max(inside, key=lambda row: row["sharpness"])
        target = key_dir / f"key_{len(keys) + 1:02d}_t{best['time_s']:07.2f}.jpg"
        shutil.copy2(best["file_abs"], target)
        keys.append({**best, "file": common.rel(target), "file_abs": target})
    sheet = args.out / "keyframes_sheet.png"
    contact_sheet(keys, info, sheet)

    strip = lambda rows: [{k: v for k, v in row.items() if k != "file_abs"} for row in rows]
    common.write_json(
        frames_dir / "manifest.json",
        {
            "video": info,
            "analysis": {"fps": fps, "height_px": ANALYSIS_HEIGHT, "frames": len(sharpness), "blur_floor_ratio": BLUR_FLOOR, "exposure_range": [DARK, BRIGHT], **stats},
            "sharp": strip(sharp),
            "key": strip(keys),
            "empty_bins": empty,
            "notes": notes,
            "per_frame": {"sharpness": [round(s, 1) for s in sharpness], "brightness": [round(b, 1) for b in brightness]},
        },
    )
    print(f"  분석 {len(sharpness)}프레임({fps}fps) · 선명도 중앙값 {stats['median']} (P10 {stats['p10']}, P90 {stats['p90']}) · 흐려서 제외 {stats['rejected_blur']} · 노출 제외 {stats['rejected_exposure']}")
    print(f"  선명 프레임 {len(sharp)}장(빈 구간 보충 {stats['backfilled']}장) → {common.rel(sharp_dir)}/")
    if len(sharp) < SHARP_RANGE[0] <= args.sharp:
        print(f"  [경고] 쓸 만한 선명 프레임이 {len(sharp)}장뿐입니다. 3DGS에는 {SHARP_RANGE[0]}장 이상을 권합니다")
    print(f"  키프레임 {len(keys)}장 → {common.rel(key_dir)}/, 접촉 시트 {common.rel(sheet)}")
    for note in notes:
        print(f"  [참고] {note}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
