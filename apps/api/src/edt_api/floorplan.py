"""업로드 도면 처리. 외부 파일을 파싱하므로 별도 프로세스에서 시간 제한을 두고 실행합니다."""

from __future__ import annotations

import multiprocessing
from itertools import pairwise
from pathlib import Path

MAX_DXF_LINES = 20000
RENDER_DPI = 200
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


def parse_dxf(source: str) -> dict:
    """닫힌 폴리라인은 공간 후보로, 나머지 선은 밑그림으로 추출합니다. 좌표는 미터이고 원점을 맞춥니다."""
    import ezdxf
    from shapely.geometry import Polygon

    document = ezdxf.readfile(source)
    code = int(document.header.get("$INSUNITS", 0))
    modelspace = document.modelspace()

    rings: list[list[tuple[float, float]]] = []
    segments: list[tuple[float, float, float, float]] = []
    for entity in modelspace:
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
