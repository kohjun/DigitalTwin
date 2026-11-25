"""Phase 2-1: LookDev 비교 시트(참고 사진 | 렌더, AgX | Khronos PBR Neutral, 돌하우스).

    uv run python spikes/indoor_lookdev/pipeline/p2_lookdev_sheet.py

입력: output/lookdev/render_log.json과 렌더 PNG, input/photos
출력: output/lookdev/lookdev_sheet.png(사진 4쌍 + 돌하우스), output/lookdev/agx_vs_pbrneutral.png
"""

from __future__ import annotations

import common
from PIL import Image, ImageDraw, ImageFont

TILE = (432, 576)


def font(size, bold=False):
    try:
        return ImageFont.truetype(rf"C:\Windows\Fonts\{'malgunbd' if bold else 'malgun'}.ttf", size)
    except OSError:
        return ImageFont.load_default(size)


def fit(path, size=TILE):
    with Image.open(path) as image:
        image = image.convert("RGB")
        scale = max(size[0] / image.width, size[1] / image.height)
        image = image.resize((int(image.width * scale), int(image.height * scale)), Image.LANCZOS)
        left = (image.width - size[0]) // 2
        top = (image.height - size[1]) // 2
        return image.crop((left, top, left + size[0], top + size[1]))


def main() -> int:
    common.utf8_console()
    folder = common.OUTPUT / "lookdev"
    log = common.read_json(folder / "render_log.json")
    pairs = [r for r in log["renders"] if r["ref_photo"] and r["view_transform"] == "AgX"]
    gap, label = 12, 34
    width = 2 * (TILE[0] * 2 + gap * 3)
    rows = (len(pairs) + 1) // 2
    dollhouse = next((r for r in log["renders"] if r["camera"] == "cam_dollhouse"), None)
    doll_h = 520 if dollhouse else 0
    sheet = Image.new("RGB", (width, 70 + rows * (TILE[1] + label + gap) + doll_h + 40), (246, 247, 249))
    d = ImageDraw.Draw(sheet)
    d.text((gap, 14), f"LookDev · 참고 사진(왼쪽) | 렌더(오른쪽) · AgX · 노출 {log['exposure']:+.1f} · {log['samples']} 샘플 · {log['device']}", font=font(22, True), fill=(31, 41, 51))
    for index, row in enumerate(pairs):
        col, line = index % 2, index // 2
        x0 = gap + col * (TILE[0] * 2 + gap * 3)
        y0 = 70 + line * (TILE[1] + label + gap)
        sheet.paste(fit(common.REPO / row["ref_photo"]), (x0, y0 + label))
        sheet.paste(fit(folder / row["file"]), (x0 + TILE[0] + gap, y0 + label))
        number = row["camera"].removeprefix("cam_photo").split("_")[0]
        d.text((x0, y0 + 6), f"사진 {number}  ·  {row['camera']}  ({row['seconds']}s)", font=font(16, True), fill=(31, 41, 51))
    if dollhouse:
        y0 = 70 + rows * (TILE[1] + label + gap)
        with Image.open(folder / dollhouse["file"]) as image:
            image = image.convert("RGB")
            image = image.resize((int(image.width * doll_h / image.height), doll_h), Image.LANCZOS)
        sheet.paste(image, (gap, y0))
        d.text((gap + image.width + 20, y0 + 10), "돌하우스(천장·덕트 숨김)", font=font(18, True), fill=(31, 41, 51))
    sheet.save(folder / "lookdev_sheet.png", optimize=True)

    agx = next((r for r in log["renders"] if r["view_transform"] == "AgX" and r["camera"] == "cam_photo1_hall_south"), None)
    neutral = next((r for r in log["renders"] if r["view_transform"] != "AgX"), None)
    if agx and neutral:
        big = (576, 768)
        compare = Image.new("RGB", (big[0] * 3 + 4 * gap, big[1] + 80), (246, 247, 249))
        dd = ImageDraw.Draw(compare)
        for i, (path, title) in enumerate(((common.REPO / agx["ref_photo"], "참고 사진 1"), (folder / agx["file"], f"AgX ({agx['look']})"), (folder / neutral["file"], "Khronos PBR Neutral"))):
            compare.paste(fit(path, big), (gap + i * (big[0] + gap), 60))
            dd.text((gap + i * (big[0] + gap), 18), title, font=font(20, True), fill=(31, 41, 51))
        compare.save(folder / "agx_vs_pbrneutral.png", optimize=True)
    print(f"[p2_lookdev_sheet] {common.rel(folder / 'lookdev_sheet.png')}, {common.rel(folder / 'agx_vs_pbrneutral.png')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
