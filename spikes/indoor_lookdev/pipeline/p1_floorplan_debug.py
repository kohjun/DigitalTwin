"""Phase 1: 원본 도면 위에 추출 결과를 겹친 검수 그림(output/floorplan_debug.png).

    uv run python spikes/indoor_lookdev/pipeline/p1_floorplan_debug.py [--out 폴더] [--px-per-m 숫자]

p1_venue.py의 출력(venue.json, venue_report.json)과 보고서에 적힌 원본 DXF를 읽습니다. 원본 선은 p1_venue와
같은 원점·단위로 미터 좌표에 놓으므로, 어긋나 보이면 그것이 곧 추출 오차입니다.

그리는 것
- 원본 DXF: 선·호·블록(문 기호)·치수·문자를 회색으로(레이어 분류에 따라 진하기 다름)
- 실(space) 채움과 경계, 변 길이(m). 실측과 맞으면 초록, 허용 오차 초과면 빨강
- 3D 벽 띠(경계 바깥 0.2m, edt_domain.mesh와 같은 두께)와 문 구멍
- 문(용도별 색)과 폭, 기둥, 고정 시설, 단차·통행 금지 구역
- 둘러보기 충돌 경계(compile_space 보행 영역을 실내 기준으로 자른 것, 점선)
- 도면 치수(span): 표시 글자와 실제 선 길이 비교
- 오른쪽: 범례와 미확인·경고 목록
"""

from __future__ import annotations

import argparse
import math
from itertools import pairwise
from pathlib import Path

import common
from PIL import Image, ImageDraw, ImageFont

FONT_DIR = Path(r"C:\Windows\Fonts")
HEADER_PX = 120
MARGIN_PX = 70
LEGEND_PX = 620
PAD_M = 1.5

INK = (31, 41, 51)
MUTED = (107, 114, 128)
GRID_MINOR = (241, 243, 246)
GRID_MAJOR = (220, 225, 232)
UNDERLAY = {"wall": (120, 128, 140), "column": (120, 128, 140), "door": (150, 158, 170), "dim": (190, 196, 204), "text": (160, 168, 178)}
UNDERLAY_OTHER = (205, 210, 217)
SPACE_FILLS = [(66, 133, 244), (52, 168, 83), (171, 71, 188), (0, 172, 193), (255, 167, 38)]
SPACE_EDGE = (31, 78, 140)
WALL_BAND = (31, 41, 51, 90)
WALKTHROUGH = (194, 24, 91)
OK_GREEN = (26, 152, 80)
BAD_RED = (215, 48, 39)
DOOR_COLORS = {
    "main_entrance": (26, 152, 80),
    "emergency": (215, 48, 39),
    "entrance": (102, 189, 99),
    "exit": (244, 109, 67),
    "outside": (253, 174, 97),
    "interior": (43, 131, 186),
    "window": (0, 183, 199),
}
DOORLESS = (0, 150, 60)
PARTITION = (200, 0, 200)
PROP = (0, 128, 160)
LEVEL_COLORS = {"blocking": BAD_RED, "warning": (230, 120, 0), "info": MUTED}
LEVEL_LABELS = {"blocking": "미확인·차단", "warning": "경고", "info": "참고"}


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    name = "malgunbd.ttf" if bold else "malgun.ttf"
    try:
        return ImageFont.truetype(str(FONT_DIR / name), size)
    except OSError:
        return ImageFont.load_default(size)


class Canvas:
    """미터 좌표(y 위쪽) ↔ 픽셀 좌표(y 아래쪽) 변환과 그리기 도구."""

    def __init__(self, bounds: tuple[float, float, float, float], px_per_m: float):
        self.minx, self.miny, self.maxx, self.maxy = bounds
        self.s = px_per_m
        self.plan_w = int((self.maxx - self.minx) * px_per_m)
        self.plan_h = int((self.maxy - self.miny) * px_per_m)
        self.width = self.plan_w + 2 * MARGIN_PX + LEGEND_PX
        self.height = max(self.plan_h + 2 * MARGIN_PX + HEADER_PX, 1100)
        self.image = Image.new("RGBA", (self.width, self.height), (255, 255, 255, 255))
        self.draw = ImageDraw.Draw(self.image)

    def px(self, x: float, y: float) -> tuple[float, float]:
        return (MARGIN_PX + (x - self.minx) * self.s, HEADER_PX + MARGIN_PX + (self.maxy - y) * self.s)

    def line(self, points, color, width=1) -> None:
        if len(points) >= 2:
            self.draw.line([self.px(*p) for p in points], fill=color, width=width, joint="curve")

    def dashed(self, points, color, width=2, dash_m=0.35, gap_m=0.2) -> None:
        for a, b in pairwise(points):
            length = math.dist(a, b)
            if length == 0:
                continue
            ux, uy = (b[0] - a[0]) / length, (b[1] - a[1]) / length
            t = 0.0
            while t < length:
                end = min(t + dash_m, length)
                self.line([(a[0] + ux * t, a[1] + uy * t), (a[0] + ux * end, a[1] + uy * end)], color, width)
                t = end + gap_m

    def fill(self, geometry, rgba) -> None:
        """구멍이 있는 다각형도 채웁니다. 경계 상자만큼만 합성해 메모리를 아낍니다."""
        parts = [g for g in getattr(geometry, "geoms", [geometry]) if not g.is_empty and g.geom_type == "Polygon"]
        for polygon in parts:
            ring = [self.px(*p) for p in polygon.exterior.coords]
            x0, y0 = (int(min(p[0] for p in ring)) - 1, int(min(p[1] for p in ring)) - 1)
            x1, y1 = (int(max(p[0] for p in ring)) + 2, int(max(p[1] for p in ring)) + 2)
            if x1 <= x0 or y1 <= y0:
                continue
            mask = Image.new("L", (x1 - x0, y1 - y0), 0)
            mask_draw = ImageDraw.Draw(mask)
            mask_draw.polygon([(x - x0, y - y0) for x, y in ring], fill=255)
            for hole in polygon.interiors:
                mask_draw.polygon([(x - x0, y - y0) for x, y in (self.px(*p) for p in hole.coords)], fill=0)
            layer = Image.new("RGBA", mask.size, (0, 0, 0, 0))
            layer.paste(Image.new("RGBA", mask.size, rgba), mask=mask)
            self.image.alpha_composite(layer, dest=(x0, y0))
        self.draw = ImageDraw.Draw(self.image)

    def outline(self, geometry, color, width=2, dashed=False) -> None:
        for polygon in getattr(geometry, "geoms", [geometry]):
            if polygon.is_empty or polygon.geom_type != "Polygon":
                continue
            for ring in (polygon.exterior, *polygon.interiors):
                points = list(ring.coords)
                (self.dashed if dashed else self.line)(points, color, width)

    def text(self, xy_m, value: str, size=15, color=INK, anchor="mm", bold=False, box=False) -> None:
        x, y = self.px(*xy_m)
        f = font(size, bold)
        if box:
            left, top, right, bottom = self.draw.multiline_textbbox((x, y), value, font=f, anchor=anchor, spacing=3)
            self.draw.rounded_rectangle((left - 6, top - 4, right + 6, bottom + 4), radius=5, fill=(255, 255, 255, 225))
        self.draw.multiline_text((x, y), value, font=f, fill=color, anchor=anchor, spacing=3, align="center")


# 원본 DXF ---------------------------------------------------------------------------


def dxf_underlay(path: Path, unit: float, origin: list[float], layer_kinds: dict[str, str]):
    """원본 DXF를 미터 좌표의 꺾은선과 문자로 풉니다. 블록(INSERT)·치수는 펼쳐서 부모 레이어 분류를 따릅니다."""
    import ezdxf
    from ezdxf import path as ezpath

    ox, oy = origin
    to_m = lambda v: ((float(v[0]) - ox) * unit, (float(v[1]) - oy) * unit)
    polylines: list[tuple[str, list[tuple[float, float]]]] = []
    texts: list[tuple[str, tuple[float, float], float, str]] = []

    def walk(entities, inherited: str | None, depth: int):
        for entity in entities:
            layer = entity.dxf.get("layer", "0")
            kind = layer_kinds.get(layer, "other") if not (inherited and layer == "0") else inherited
            kind = inherited if inherited and kind == "other" else kind
            kind_type = entity.dxftype()
            if kind_type in ("INSERT", "DIMENSION") and depth < 3:
                try:
                    yield from walk(entity.virtual_entities(), kind if kind_type == "INSERT" else "dim", depth + 1)
                except Exception:  # noqa: BLE001, S112 - 펼칠 수 없는 블록은 건너뜁니다.
                    continue
            else:
                yield kind, entity

    doc = ezdxf.readfile(str(path))
    for kind, entity in walk(doc.modelspace(), None, 0):
        kind_type = entity.dxftype()
        if kind_type in ("TEXT", "MTEXT"):
            if kind_type == "MTEXT":
                content, position, height = entity.plain_text(), entity.dxf.insert, entity.dxf.char_height
            else:
                aligned = entity.dxf.hasattr("align_point") and (entity.dxf.get("halign", 0) or entity.dxf.get("valign", 0))
                content, position, height = entity.dxf.text, (entity.dxf.align_point if aligned else entity.dxf.insert), entity.dxf.height
            if content.strip():
                texts.append((kind, to_m(position), height * unit, content.strip()))
            continue
        if kind_type in ("HATCH", "POINT", "SOLID"):
            continue
        try:
            entity_path = ezpath.make_path(entity)
        except (TypeError, ValueError):
            continue
        for sub in entity_path.sub_paths():
            points = [to_m(p) for p in sub.flattening(distance=0.01 / unit)]
            if len(points) >= 2:
                polylines.append((kind, points))
    return polylines, texts


# 그리기 -------------------------------------------------------------------------------


def door_style(opening: dict) -> tuple[tuple[int, int, int], str]:
    roles = opening.get("roles", [])
    if opening["kind"] == "window":
        return DOOR_COLORS["window"], "창"
    if "main_entrance" in roles:
        return DOOR_COLORS["main_entrance"], "주출입구"
    if "emergency_exit" in roles:
        return DOOR_COLORS["emergency"], "비상구"
    if "entrance" in roles:
        return DOOR_COLORS["entrance"], "입구"
    if "exit" in roles:
        return DOOR_COLORS["exit"], "출구"
    if opening.get("connects_to") == "outside":
        return DOOR_COLORS["outside"], "외부 문(용도 없음)"
    return DOOR_COLORS["interior"], "실내 문"


def paste_pdf_underlay(canvas: Canvas, source: Path, pdf: dict, bounds, scale: float) -> None:
    """원본 PDF 쪽을 미터 좌표에 맞춰 연하게 깝니다. 1pt = k m, 원점 = pdf.origin_pt."""
    import pypdfium2 as pdfium

    k = pdf["k_mm_per_pt"] / 1000.0
    ox, oy = pdf["origin_pt"]
    page_h = pdf["page_size_pt"][1]
    document = pdfium.PdfDocument(str(source))
    try:
        image = document[0].render(scale=scale * k).to_pil().convert("L")
    finally:
        document.close()
    image = Image.eval(image, lambda v: int(255 - (255 - v) * 0.55))  # 연하게
    dx = MARGIN_PX + (-ox * k - bounds[0]) * scale
    dy = HEADER_PX + MARGIN_PX + (bounds[3] - page_h * k + oy * k) * scale
    canvas.image.paste(image.convert("RGBA"), (int(round(dx)), int(round(dy))))
    canvas.draw = ImageDraw.Draw(canvas.image)
    # 머리글·범례 자리는 다시 비웁니다.
    canvas.draw.rectangle((0, 0, canvas.width, HEADER_PX), fill=(255, 255, 255))
    canvas.draw.rectangle((canvas.width - LEGEND_PX, 0, canvas.width, canvas.height), fill=(255, 255, 255))


def draw_pdf_extras(canvas: Canvas, report: dict, out: Path) -> None:
    """PDF 경로 전용: 문 없는 개구부·열린 경계·소품 참고."""
    pdf = report.get("pdf") or {}
    for cut in pdf.get("cuts", []):
        if cut["kind"] == "doorless":
            canvas.line([cut["a"], cut["b"]], DOORLESS, 6)
            mid = ((cut["a"][0] + cut["b"][0]) / 2, (cut["a"][1] + cut["b"][1]) / 2)
            canvas.text((mid[0], mid[1] - 0.45), f"{cut['id']} 문 없음 {math.dist(cut['a'], cut['b']):.2f}m", 12, DOORLESS, bold=True, box=True)
    for part in pdf.get("partitions", []):
        canvas.dashed([part["a"], part["b"]], PARTITION, 6, 0.3, 0.15)
        mid = ((part["a"][0] + part["b"][0]) / 2, (part["a"][1] + part["b"][1]) / 2)
        state = part["type"] + ("" if part["resolved"] else "?(유리 여부 미확인)")
        canvas.text((mid[0] + 0.9, mid[1]), f"{part['id']} 벽 없는 경계\n{part['length_m']:.2f}m · {state}", 13, PARTITION, bold=True, box=True)
    props_path = out / "props_reference.json"
    if props_path.exists():
        for prop in common.read_json(props_path).get("props", []):
            ring = prop["polygon"] + [prop["polygon"][0]]
            canvas.line(ring, PROP, 1)
            if prop["kind"] not in ("chair",):
                canvas.text(prop["center"], prop["kind"], 11, PROP, box=False)


def wrap(text: str, f, width: int) -> list[str]:
    lines, current = [], ""
    for word in text.split(" "):
        trial = f"{current} {word}".strip()
        if f.getlength(trial) <= width or not current:
            current = trial
        else:
            lines.append(current)
            current = word
    return [*lines, current] if current else lines


def render(out: Path, px_per_m: float | None) -> Path:
    from edt_domain.compiler import WALL_RENDER_THICKNESS_M
    from edt_domain.geometry import door_frame, footprint_polygon
    from edt_domain.schema import VenueGeometry
    from shapely.geometry import Polygon
    from shapely.ops import unary_union

    report = common.read_json(out / "venue_report.json")
    venue = VenueGeometry.model_validate(common.read_json(out / "venue.json"))
    floor = venue.floors[0]
    source = common.REPO / report["source"]["path"]
    spaces = {s.id: Polygon(s.boundary) for s in floor.spaces}
    hall = unary_union(list(spaces.values()))
    polylines, texts = [], []
    if report["source"]["kind"] == "dxf":
        dxf = report["dxf"]
        layer_kinds = {name: info["kind"] for name, info in dxf["layers"].items()}
        polylines, texts = dxf_underlay(source, dxf["unit_to_m"], dxf["origin_raw"], layer_kinds)
        xs = [x for _, pts in polylines for x, _ in pts] + [hall.bounds[0], hall.bounds[2]]
        ys = [y for _, pts in polylines for _, y in pts] + [hall.bounds[1], hall.bounds[3]]
        bounds = (min(xs) - PAD_M, min(ys) - PAD_M, max(xs) + PAD_M, max(ys) + PAD_M)
    else:  # PDF: 건물 둘레 치수선까지 보이게 여유를 둡니다.
        x0, y0, x1, y1 = hall.bounds
        bounds = (x0 - 4.0, y0 - 4.5, x1 + 4.0, y1 + 3.0)
    span = max(bounds[2] - bounds[0], bounds[3] - bounds[1])
    scale = px_per_m or min(80.0, max(12.0, 2600.0 / span))
    canvas = Canvas(bounds, scale)
    if report["source"]["kind"] == "pdf":
        paste_pdf_underlay(canvas, source, report["pdf"], bounds, scale)

    # 격자(1m, 5m)와 축 눈금
    for step, color in ((1, GRID_MINOR), (5, GRID_MAJOR)):
        for gx in range(math.ceil(bounds[0] / step) * step, int(bounds[2]) + 1, step):
            canvas.line([(gx, bounds[1]), (gx, bounds[3])], color)
            if step == 5:
                canvas.text((gx, bounds[1]), f"{gx}", 13, MUTED, anchor="mt")
        for gy in range(math.ceil(bounds[1] / step) * step, int(bounds[3]) + 1, step):
            canvas.line([(bounds[0], gy), (bounds[2], gy)], color)
            if step == 5:
                canvas.text((bounds[0], gy), f"{gy} ", 13, MUTED, anchor="rm")

    # 원본 DXF
    for kind, points in polylines:
        canvas.line(points, UNDERLAY.get(kind, UNDERLAY_OTHER), 2 if kind in ("wall", "column") else 1)
    for kind, position, height, content in texts:
        canvas.text(position, content, int(min(34, max(11, height * scale * 0.8))), UNDERLAY.get(kind, UNDERLAY_OTHER))

    # 실 채움, 3D 벽 띠(문 구멍 제외)
    for index, polygon in enumerate(spaces.values()):
        canvas.fill(polygon, (*SPACE_FILLS[index % len(SPACE_FILLS)], 38))
    holes = []
    for opening in floor.openings:
        frame = door_frame(next(s.boundary for s in floor.spaces if s.id == opening.space_id), opening)
        if frame is not None:
            holes.append(frame.strip(-0.01, WALL_RENDER_THICKNESS_M + 0.02))
    band = hall.buffer(WALL_RENDER_THICKNESS_M, join_style="mitre").difference(hall)
    canvas.fill(band.difference(unary_union(holes)) if holes else band, WALL_BAND)

    # 단차·통행 금지·고정 시설·기둥
    for zone in floor.floor_zones:
        canvas.fill(Polygon(zone.boundary), (224, 130, 20, 70) if not zone.walkable else (224, 130, 20, 30))
        canvas.outline(Polygon(zone.boundary), (224, 130, 20), 2)
    for zone in floor.no_go_zones:
        canvas.fill(Polygon(zone.boundary), (215, 48, 39, 55))
        canvas.outline(Polygon(zone.boundary), BAD_RED, 2, dashed=True)
    for item in floor.fixed_objects:
        canvas.fill(footprint_polygon(item.footprint), (138, 109, 59, 170))
    for column in floor.columns:
        polygon = footprint_polygon(column.footprint)
        canvas.fill(polygon, (61, 71, 82, 230))
        canvas.text((polygon.centroid.x, polygon.centroid.y - 0.75), column.id, 12, INK, box=True)
    for polygon in spaces.values():
        canvas.outline(polygon, SPACE_EDGE, 3)

    # 둘러보기 충돌 경계
    region, _ = common.walkthrough_region(venue)
    if region is not None:
        canvas.outline(region, WALKTHROUGH, 2, dashed=True)

    # 실측 대조 결과
    residuals = {r["target_ref"]: r for r in report.get("quality", {}).get("residuals", [])}

    # 변 길이: 실측이 있으면 초록/빨강
    door_edges = {(o.space_id, o.edge_index) for o in floor.openings if o.offset_m == 0}
    for space in floor.spaces:
        ring = space.boundary
        for i in range(len(ring)):
            a, b = ring[i], ring[(i + 1) % len(ring)]
            length = math.dist(a, b)
            ref = f"space/{space.id}/edge/{i}"
            if length < 0.8 or ((space.id, i) in door_edges and ref not in residuals):
                continue
            nx, ny = -(b[1] - a[1]) / length, (b[0] - a[0]) / length  # 반시계 경계의 안쪽 법선
            mid = ((a[0] + b[0]) / 2 + nx * 0.45, (a[1] + b[1]) / 2 + ny * 0.45)
            residual = residuals.get(ref)
            label, color = f"{length:.2f}", INK
            if residual:
                color = OK_GREEN if residual["ok"] else BAD_RED
                label += f" (실측 {residual['measured_m']:.2f})"
            canvas.text(mid, label, 14, color, box=True)

    # 문·창
    for opening in floor.openings:
        boundary = next(s.boundary for s in floor.spaces if s.id == opening.space_id)
        frame = door_frame(boundary, opening)
        if frame is None:
            continue
        color, role = door_style(opening.model_dump())
        canvas.line([frame.start, frame.end], color, 8)
        mx, my = frame.midpoint
        nx, ny = frame.normal
        canvas.line([(mx, my), (mx + nx * 0.6, my + ny * 0.6)], color, 3)  # 바깥쪽 표시
        # 이름표는 실내 쪽에 둡니다. 바깥은 도면 치수선 자리라 겹칩니다.
        canvas.text((mx - nx * 1.4, my - ny * 1.4), f"{opening.id} {opening.width_m:.2f}m\n{role}", 13, color, bold=True, box=True)

    # 도면 치수(span)와 기타 실측
    methods = {m["target_ref"]: m["method"] for m in report.get("measurements", [])}
    centre = hall.centroid
    for ref, residual in residuals.items():
        if not ref.startswith("span/"):
            continue
        x1, y1, x2, y2 = (float(v) for v in ref.split("/")[1].split(","))
        color = OK_GREEN if residual["ok"] else BAD_RED
        length = math.dist((x1, y1), (x2, y2)) or 1.0
        px_, py_ = -(y2 - y1) / length, (x2 - x1) / length
        mid = ((x1 + x2) / 2, (y1 + y2) / 2)
        if (mid[0] + px_ - centre.x) ** 2 + (mid[1] + py_ - centre.y) ** 2 < (mid[0] - px_ - centre.x) ** 2 + (mid[1] - py_ - centre.y) ** 2:
            px_, py_ = -px_, -py_  # 건물 바깥쪽으로
        offset = 0.9
        a, b = (x1 + px_ * offset, y1 + py_ * offset), (x2 + px_ * offset, y2 + py_ * offset)
        canvas.line([a, b], color, 2)
        for end in (a, b):
            canvas.line([(end[0] - px_ * 0.25, end[1] - py_ * 0.25), (end[0] + px_ * 0.25, end[1] + py_ * 0.25)], color, 2)
        mark = "OK" if residual["ok"] else "불일치"
        method = methods.get(ref, "drawing")
        label = "도면 글자" if method == "drawing" else f"현장 실측({method})"
        canvas.text(
            (mid[0] + px_ * (offset + 0.55), mid[1] + py_ * (offset + 0.55)),
            f"{label} {residual['measured_m']:.2f} / 선 길이 {residual['modelled_m']:.2f} m  {mark}",
            14,
            color,
            bold=not residual["ok"],
            box=True,
        )

    if report["source"]["kind"] == "pdf":
        draw_pdf_extras(canvas, report, out)

    # 실 이름표
    sources = report.get("field_sources", {})
    for space in floor.spaces:
        polygon = spaces[space.id]
        point = polygon.representative_point()
        unknown = sources.get(f"spaces.{space.id}.ceiling_m") == "placeholder"
        ceiling = f"천장 {space.ceiling_m:.2f} m " + ("미확인(자리표시)" if unknown else f"({sources.get(f'spaces.{space.id}.ceiling_m')})")
        canvas.text((point.x, point.y), f"{space.id}  {space.name}\n{polygon.area:,.1f}㎡\n{ceiling}", 18, BAD_RED if unknown else INK, bold=True, box=True)

    # 축척 막대
    bar_y = bounds[1] + 0.6
    canvas.line([(bounds[0] + 0.5, bar_y), (bounds[0] + 5.5, bar_y)], INK, 5)
    canvas.text((bounds[0] + 3.0, bar_y + 0.5), "5 m", 14, INK, anchor="mb", bold=True)

    draw_header(canvas, report, scale)
    draw_legend(canvas, report)
    target = out / "floorplan_debug.png"
    canvas.image.convert("RGB").save(target, optimize=True)
    return target


def draw_header(canvas: Canvas, report: dict, scale: float) -> None:
    d = canvas.draw
    d.rectangle((0, 0, canvas.width, HEADER_PX - 10), fill=(248, 249, 251))
    d.text((MARGIN_PX, 22), f"floorplan_debug  ·  {report['source']['path']}", font=font(26, True), fill=INK)
    s = report.get("summary", {})
    if "dxf" in report:
        unit = f"1단위 = {report['dxf']['unit_to_m']} m ({report['dxf']['unit_source']})"
    else:
        sc = report["pdf"]["scale"]
        unit = f"벡터 PDF · 1pt = {report['pdf']['k_mm_per_pt']:.3f} mm (치수선 오프셋 {sc.get('offset_mm', 0):+.0f} mm, RMS {sc.get('rms_mm')} mm)"
    line = (
        f"{unit}  ·  공간 {s.get('spaces')}  문 {s.get('doors')}  기둥 {s.get('columns')}  "
        f"도면 치수 {s.get('dimensions')}  ·  {scale:.0f} px/m  ·  {report['generated_at']}"
    )
    d.text((MARGIN_PX, 66), line, font=font(16), fill=MUTED)
    blocking = sum(1 for f in report["findings"] if f["level"] == "blocking")
    label = "Phase 2 진입 가능" if not blocking else f"Phase 2 진입 불가 · 미확인 {blocking}건"
    color = OK_GREEN if not blocking else BAD_RED
    f = font(22, True)
    width = int(f.getlength(label)) + 40
    x1 = canvas.width - 30
    d.rounded_rectangle((x1 - width, 30, x1, 76), radius=10, fill=color)
    d.text((x1 - width / 2, 53), label, font=f, fill=(255, 255, 255), anchor="mm")


def draw_legend(canvas: Canvas, report: dict) -> None:
    d = canvas.draw
    x0 = canvas.width - LEGEND_PX + 20
    y = HEADER_PX + 20
    d.text((x0, y), "범례", font=font(20, True), fill=INK)
    y += 38
    swatches = [
        ("fill", (66, 133, 244), "실(space) 채움, 파란 실선 = 추출 경계(실내 유효 치수)"),
        ("fill", (31, 41, 51), "3D 벽 띠(경계 바깥 0.2m, 문 구멍 제외)"),
        ("dash", WALKTHROUGH, "둘러보기 충돌 경계(compile_space, 실내 기준)"),
        ("line", UNDERLAY["wall"], "원본 DXF 선(진할수록 벽·기둥 레이어)"),
        ("line", DOOR_COLORS["main_entrance"], "주출입구"),
        ("line", DOOR_COLORS["emergency"], "비상구"),
        ("line", DOOR_COLORS["outside"], "외부 문(용도 미정, 예: 반입구)"),
        ("line", DOOR_COLORS["interior"], "실내 문"),
        ("line", DOOR_COLORS["window"], "창"),
        ("fill", (61, 71, 82), "기둥"),
        ("fill", (138, 109, 59), "고정 시설물"),
        ("fill", (224, 130, 20), "단차 구역"),
        ("fill", BAD_RED, "통행 금지 구역"),
        ("text", OK_GREEN, "치수: 실측·도면과 일치(허용 오차 5cm와 1% 중 큰 값)"),
        ("text", BAD_RED, "치수: 불일치 또는 미확인"),
    ]
    if "pdf" in report:
        swatches[3] = ("line", (150, 150, 150), "원본 PDF(연하게)")
        swatches += [
            ("line", DOORLESS, "문 없는 개구부(벽선 사이 틈)"),
            ("dash", PARTITION, "벽 없는 경계(열린 면, 유리 여부 미확인)"),
            ("line", PROP, "소품 참고(props_reference.json, 벽 아님)"),
        ]
    small = font(15)
    for style, color, label in swatches:
        if style == "fill":
            d.rectangle((x0, y + 3, x0 + 34, y + 19), fill=color)
        elif style == "dash":
            for k in range(0, 34, 10):
                d.line((x0 + k, y + 11, x0 + k + 6, y + 11), fill=color, width=3)
        elif style == "line":
            d.line((x0, y + 11, x0 + 34, y + 11), fill=color, width=6)
        else:
            d.text((x0 + 17, y + 11), "4.20", font=font(13, True), fill=color, anchor="mm")
        d.text((x0 + 46, y + 2), label, font=small, fill=INK)
        y += 27

    y += 18
    d.text((x0, y), "미확인·경고", font=font(20, True), fill=INK)
    y += 36
    body = font(14)
    max_y = canvas.height - 40
    for item in report["findings"]:
        tag = f"[{LEVEL_LABELS[item['level']]}] {item['code']}"
        if y > max_y:
            d.text((x0, y), "… 나머지는 venue_report.json", font=body, fill=MUTED)
            break
        d.text((x0, y), tag, font=font(14, True), fill=LEVEL_COLORS[item["level"]])
        y += 21
        for line in wrap(item["message"], body, LEGEND_PX - 50):
            if y > max_y:
                break
            d.text((x0 + 12, y), line, font=body, fill=INK)
            y += 19
        y += 8


def main() -> int:
    common.utf8_console()
    parser = argparse.ArgumentParser(description="원본 도면 위에 추출 결과를 겹친 검수 그림")
    parser.add_argument("--out", type=Path, default=common.OUTPUT, help="p1_venue.py 출력 폴더 (기본: output/)")
    parser.add_argument("--px-per-m", type=float, help="배율(px/m). 기본은 긴 변 약 2,600px")
    args = parser.parse_args()
    if not (args.out / "venue.json").exists() or not (args.out / "venue_report.json").exists():
        print("venue.json과 venue_report.json이 없습니다. p1_venue.py를 먼저 실행하세요")
        return 2
    report = common.read_json(args.out / "venue_report.json")
    if report["source"]["kind"] not in ("dxf", "pdf"):
        print("지금은 DXF와 벡터 PDF 원본만 그립니다")
        return 2
    target = render(args.out, args.px_per_m)
    with Image.open(target) as image:
        size = image.size
    print(f"[p1_floorplan_debug] {common.rel(target)} ({size[0]}x{size[1]}px, {target.stat().st_size / 1e6:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
