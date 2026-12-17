"""업로드 도면 처리. 외부 파일을 파싱하므로 별도 프로세스에서 시간 제한을 두고 실행합니다."""

from __future__ import annotations

import multiprocessing
import re
from itertools import pairwise
from pathlib import Path

MAX_DXF_LINES = 20000
RENDER_DPI = 200
# PDF 판별: 선 객체가 이만큼 있고, 이미지가 페이지 절반 미만을 덮으면 CAD 벡터 도면으로 봅니다.
VECTOR_MIN_PATHS = 50
SCAN_IMAGE_COVERAGE = 0.5
VECTOR_RENDER_DPI = 300
MAX_RENDER_PX = 6000
MAX_PDF_POLYGONS = 200
# 이 길이보다 짧은 긴 변의 이미지는 경고합니다(거절하지 않음).
LOW_RES_LONG_SIDE_PX = 2000
SCALE_PATTERN = re.compile(r"1\s*[:/]\s*(\d{2,4})(?!\d)")
MIN_SCALE, MAX_SCALE = 10, 5000
TIME_LIMIT_S = 30.0
MIN_POLYGON_AREA_M2 = 1.0

# DXF $INSUNITS 코드별 미터 환산값
UNIT_TO_M = {1: 0.0254, 2: 0.3048, 4: 0.001, 5: 0.01, 6: 1.0}


class ParseFailed(Exception):
    pass


def _worker(connection, function, args) -> None:
    try:
        connection.send((True, function(*args)))
    except Exception as error:  # noqa: BLE001 - 어떤 파서 오류든 호출자에게 메시지로 전달합니다.
        connection.send((False, f"{type(error).__name__}: {error}"))
    finally:
        connection.close()


def run_limited(function, *args, timeout: float = TIME_LIMIT_S):
    context = multiprocessing.get_context("spawn")
    receiver, sender = context.Pipe(duplex=False)
    process = context.Process(target=_worker, args=(sender, function, args), daemon=True)
    process.start()
    sender.close()
    try:
        if not receiver.poll(timeout):
            raise ParseFailed("파일 처리 시간이 초과되었습니다")
        try:
            ok, value = receiver.recv()
        except EOFError as error:
            raise ParseFailed("파일 처리 중 프로세스가 종료되었습니다") from error
    finally:
        process.kill()
        process.join()
        receiver.close()
    if not ok:
        raise ParseFailed(value)
    return value


def image_size(path: str) -> tuple[int, int]:
    from PIL import Image

    with Image.open(path) as image:
        image.verify()
    with Image.open(path) as image:
        return image.size


def render_pdf_first_page(source: str, target: str) -> tuple[int, int]:
    import pypdfium2

    document = pypdfium2.PdfDocument(source)
    try:
        if len(document) == 0:
            raise ValueError("페이지가 없습니다")
        image = document[0].render(scale=RENDER_DPI / 72).to_pil()
        image.save(target, format="PNG")
        return image.size
    finally:
        document.close()


def image_warnings(size: tuple[int, int]) -> list[dict]:
    """이미지 도면은 거절하지 않고, 해상도가 낮으면 고해상도 원본을 권하는 경고만 붙입니다."""
    if max(size) >= LOW_RES_LONG_SIDE_PX:
        return []
    return [
        {
            "code": "LOW_RES",
            "message": f"해상도가 낮습니다(긴 변 {max(size)}px). 벽과 치수 글자가 뭉개져 배율과 위치가 부정확할 수 있습니다. "
            f"긴 변 {LOW_RES_LONG_SIDE_PX}px 이상의 원본이나 300dpi 스캔, 또는 CAD에서 내보낸 PDF·DXF를 올려 주세요.",
        }
    ]


def _scale_denominator(text: str) -> int | None:
    """도면 글자에서 축척(1:200, S=1/100 등)을 찾습니다. 여러 개면 가장 자주 나온 값을 씁니다."""
    found = [int(m.group(1)) for m in SCALE_PATTERN.finditer(text)]
    found = [n for n in found if MIN_SCALE <= n <= MAX_SCALE]
    return max(set(found), key=found.count) if found else None


def _path_rings(obj, raw) -> list[list[tuple[float, float]]]:
    """경로 객체에서 닫힌 꺾은선들을 페이지 좌표(pt)로 꺼냅니다. 곡선은 끝점만 씁니다."""
    import ctypes

    a, b, c, d, e, f = obj.get_matrix().get()
    rings: list[list[tuple[float, float]]] = []
    current: list[tuple[float, float]] = []
    x, y = ctypes.c_float(), ctypes.c_float()
    for i in range(raw.FPDFPath_CountSegments(obj.raw)):
        segment = raw.FPDFPath_GetPathSegment(obj.raw, i)
        if not raw.FPDFPathSegment_GetPoint(segment, ctypes.byref(x), ctypes.byref(y)):
            continue
        point = (a * x.value + c * y.value + e, b * x.value + d * y.value + f)
        if raw.FPDFPathSegment_GetType(segment) == raw.FPDF_SEGMENT_MOVETO:
            if len(current) >= 3 and current[0] == current[-1]:
                rings.append(current[:-1])
            current = [point]
        else:
            current.append(point)
        if raw.FPDFPathSegment_GetClose(segment) and len(current) >= 3:
            rings.append(current if current[0] != current[-1] else current[:-1])
            current = []
    if len(current) >= 4 and current[0] == current[-1]:
        rings.append(current[:-1])
    return rings


def inspect_pdf(source: str, target: str) -> dict:
    """PDF 첫 페이지를 살펴 CAD에서 내보낸 벡터 도면인지, 스캔본(이미지)인지 판별하고 밑그림을 만듭니다.

    - 벡터: 선 객체가 많고 이미지가 페이지를 덮지 않습니다. 고해상도로 렌더링하고, 축척 표기가 있으면
      배율(m/px)과 닫힌 외곽선(공간 후보, 미터 좌표)을 돌려줍니다.
    - 스캔본: 큰 이미지가 페이지 대부분을 덮습니다. 이미지 도면과 같이 다루고 원본 해상도로 경고를 판단합니다.
    """
    import pypdfium2
    from pypdfium2 import raw
    from shapely.geometry import Polygon

    document = pypdfium2.PdfDocument(source)
    try:
        if len(document) == 0:
            raise ValueError("페이지가 없습니다")
        page = document[0]
        width_pt, height_pt = page.get_size()
        paths: list = []
        image_area = 0.0
        image_px = (0, 0)
        for obj in page.get_objects(max_depth=1):
            if obj.type == raw.FPDF_PAGEOBJ_PATH:
                paths.append(obj)
            elif obj.type == raw.FPDF_PAGEOBJ_IMAGE:
                left, bottom, right, top = obj.get_bounds()
                image_area += max(0.0, right - left) * max(0.0, top - bottom)
                size = tuple(obj.get_px_size())
                if size[0] * size[1] > image_px[0] * image_px[1]:
                    image_px = size
        coverage = image_area / max(width_pt * height_pt, 1.0)
        nested_paths = sum(1 for o in page.get_objects(max_depth=4) if o.type == raw.FPDF_PAGEOBJ_PATH)
        vector = nested_paths >= VECTOR_MIN_PATHS and coverage < SCAN_IMAGE_COVERAGE

        dpi = min(VECTOR_RENDER_DPI if vector else RENDER_DPI, MAX_RENDER_PX * 72 / max(width_pt, height_pt))
        image = page.render(scale=dpi / 72).to_pil()
        image.save(target, format="PNG")

        textpage = page.get_textpage()
        denominator = _scale_denominator(textpage.get_text_range())
        textpage.close()

        meta: dict = {"pdf_kind": "vector" if vector else "raster", "image_size": list(image.size), "pages": len(document), "warnings": []}
        warnings = meta["warnings"]
        if len(document) > 1:
            warnings.append({"code": "MULTI_PAGE", "message": f"{len(document)}쪽 중 첫 쪽만 씁니다. 층마다 한 쪽씩 따로 올려 주세요."})
        outline = None
        if vector:
            meta["path_count"] = nested_paths
            if denominator:
                meta["scale_denominator"] = denominator
                meta["m_per_px"] = denominator * 0.0254 / dpi
                to_m = denominator * 0.0254 / 72  # 종이 위 1pt → 실제 미터
                polygons = []
                for obj in paths:
                    for ring in _path_rings(obj, raw):
                        converted = [(round(x * to_m, 3), round(y * to_m, 3)) for x, y in ring]
                        polygon = Polygon(converted)
                        if polygon.is_valid and polygon.area >= MIN_POLYGON_AREA_M2:
                            polygons.append((polygon.area, converted if polygon.exterior.is_ccw else converted[::-1]))
                polygons.sort(key=lambda item: -item[0])
                outline = {"unit_to_m": to_m, "unit_assumed": False, "polygons": [p for _, p in polygons[:MAX_PDF_POLYGONS]], "lines": [], "truncated": len(polygons) > MAX_PDF_POLYGONS}
            else:
                warnings.append({"code": "NO_SCALE", "message": "도면에서 축척 표기(예: 1:200)를 찾지 못했습니다. 기준선 도구로 가로·세로 배율을 맞춰 주세요."})
        else:
            warnings.append(
                {"code": "SCAN_PDF", "message": "스캔본(이미지) PDF로 처리했습니다. CAD에서 바로 내보낸 PDF나 DXF가 있으면 그 파일이 더 정확합니다."}
            )
            effective = image_px if image_px[0] else image.size
            meta["source_px"] = list(effective)
            warnings.extend(image_warnings(effective))
        return {"meta": meta, "outline": outline}
    finally:
        document.close()


def parse_dxf(source: str) -> dict:
    """닫힌 폴리라인은 공간 후보로, 나머지 선은 밑그림으로 추출합니다. 좌표는 미터이고 원점을 맞춥니다."""
    import ezdxf
    from shapely.geometry import Polygon

    document = ezdxf.readfile(source)
    code = int(document.header.get("$INSUNITS", 0))
    modelspace = document.modelspace()

    rings: list[list[tuple[float, float]]] = []
    segments: list[tuple[float, float, float, float]] = []
    world_xy = True
    for entity in modelspace:
        if entity.dxf.hasattr("extrusion") and tuple(entity.dxf.extrusion) != (0, 0, 1):
            world_xy = False
        match entity.dxftype():
            case "LWPOLYLINE":
                points = [(float(x), float(y)) for x, y in entity.get_points("xy")]
                closed = entity.closed
            case "POLYLINE":
                points = [(float(v.dxf.location.x), float(v.dxf.location.y)) for v in entity.vertices]
                closed = entity.is_closed
            case "LINE":
                a, b = entity.dxf.start, entity.dxf.end
                segments.append((float(a.x), float(a.y), float(b.x), float(b.y)))
                continue
            case _:
                continue
        if closed and len(points) >= 3:
            rings.append(points)
        else:
            segments.extend((*p, *q) for p, q in pairwise(points))

    xs = [x for ring in rings for x, _ in ring] + [v for s in segments for v in (s[0], s[2])]
    ys = [y for ring in rings for _, y in ring] + [v for s in segments for v in (s[1], s[3])]
    if not xs:
        raise ValueError("선이나 폴리라인을 찾지 못했습니다")
    min_x, min_y = min(xs), min(ys)
    extent = max(max(xs) - min_x, max(ys) - min_y)

    assumed = code not in UNIT_TO_M
    # 단위 표시가 없으면 건물 치수 범위로 추정합니다. 사용자가 실측 대조에서 확인합니다.
    factor = UNIT_TO_M.get(code, 0.001 if extent > 1000 else 1.0)

    def convert(x: float, y: float) -> tuple[float, float]:
        return (round((x - min_x) * factor, 3), round((y - min_y) * factor, 3))

    polygons = []
    for ring in rings:
        converted = [convert(x, y) for x, y in ring]
        polygon = Polygon(converted)
        if polygon.is_valid and polygon.area >= MIN_POLYGON_AREA_M2:
            polygons.append(converted if polygon.exterior.is_ccw else converted[::-1])
    lines = [(*convert(s[0], s[1]), *convert(s[2], s[3])) for s in segments[:MAX_DXF_LINES]]
    return {
        "unit_to_m": factor,
        "unit_assumed": assumed,
        "polygons": polygons,
        "lines": lines,
        "truncated": len(segments) > MAX_DXF_LINES,
        "origin": [min_x, min_y],
        "cad_reference": {"origin": [min_x, min_y], "unit_code": code} if world_xy and not assumed else None,
    }


def sniff_extension(head: bytes, filename: str) -> str | None:
    """확장자가 아니라 파일 시작 바이트로 형식을 판단합니다."""
    if head.startswith(b"%PDF"):
        return "pdf"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head[4:8] == b"ftyp":
        return "mp4"
    if head.startswith(b"glTF"):
        return "glb"
    if Path(filename).suffix.lower() == ".dxf" and b"SECTION" in head:
        return "dxf"
    return None
