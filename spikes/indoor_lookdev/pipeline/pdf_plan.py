"""벡터 PDF 도면 읽기: 경로(선·곡선·채움)를 스타일과 함께 페이지 좌표(pt, y 위쪽)로 꺼냅니다.

CAD에서 출력한 PDF는 레이어 정보가 없고 글자도 윤곽선으로 바뀌어 있는 경우가 많습니다. 그래서 선 굵기·색·채움
조합(스타일)으로 벽·치수·가구·글자를 나눕니다. 이 모듈은 PDF를 읽는 부분만 맡고, 분류·공간 추출은
pdf_extract.py가 합니다.
"""

from __future__ import annotations

import ctypes
import math
from dataclasses import dataclass, field

BEZIER_STEPS = 12


@dataclass(frozen=True)
class Style:
    width: float
    stroke: tuple[int, int, int] | None
    fill: tuple[int, int, int] | None

    @property
    def key(self) -> str:
        s = "-" if self.stroke is None else "{:02x}{:02x}{:02x}".format(*self.stroke)
        f = "-" if self.fill is None else "{:02x}{:02x}{:02x}".format(*self.fill)
        return f"w{self.width:g}/s{s}/f{f}"


@dataclass
class SubPath:
    """한 붓 그리기. pieces는 ('L', p0, p1) 또는 ('C', p0, c1, c2, p3)."""

    pieces: list[tuple] = field(default_factory=list)
    closed: bool = False

    def points(self) -> list[tuple[float, float]]:
        """곡선을 펼친 꺾은선."""
        out: list[tuple[float, float]] = []
        for piece in self.pieces:
            if piece[0] == "L":
                if not out:
                    out.append(piece[1])
                out.append(piece[2])
            else:
                _, p0, c1, c2, p3 = piece
                if not out:
                    out.append(p0)
                for i in range(1, BEZIER_STEPS + 1):
                    t = i / BEZIER_STEPS
                    u = 1 - t
                    out.append(
                        (
                            u**3 * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t**3 * p3[0],
                            u**3 * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t**3 * p3[1],
                        )
                    )
        if self.closed and out and out[0] != out[-1]:
            out.append(out[0])
        return out

    @property
    def has_curve(self) -> bool:
        return any(p[0] == "C" for p in self.pieces)


@dataclass
class PathObj:
    index: int
    style: Style
    subpaths: list[SubPath]

    def bbox(self) -> tuple[float, float, float, float]:
        xs = [p[0] for s in self.subpaths for p in s.points()]
        ys = [p[1] for s in self.subpaths for p in s.points()]
        return (min(xs), min(ys), max(xs), max(ys)) if xs else (0.0, 0.0, 0.0, 0.0)

    def segments(self) -> list[tuple[tuple[float, float], tuple[float, float]]]:
        """직선 조각만(곡선 제외)."""
        return [(p[1], p[2]) for s in self.subpaths for p in s.pieces if p[0] == "L" and p[1] != p[2]]


def read_paths(source: str) -> tuple[list[PathObj], tuple[float, float]]:
    """첫 쪽의 모든 경로 객체. 좌표는 페이지 pt(원점 왼쪽 아래, y 위쪽)."""
    import pypdfium2 as pdfium
    from pypdfium2 import raw

    document = pdfium.PdfDocument(source)
    try:
        page = document[0]
        size = page.get_size()
        width = ctypes.c_float()
        r, g, b, a = (ctypes.c_uint() for _ in range(4))
        fill_mode, stroke_on = ctypes.c_int(), ctypes.c_int()
        x, y = ctypes.c_float(), ctypes.c_float()
        objects: list[PathObj] = []
        for index, obj in enumerate(page.get_objects(max_depth=4)):
            if obj.type != raw.FPDF_PAGEOBJ_PATH:
                continue
            raw.FPDFPageObj_GetStrokeWidth(obj.raw, ctypes.byref(width))
            raw.FPDFPath_GetDrawMode(obj.raw, ctypes.byref(fill_mode), ctypes.byref(stroke_on))
            raw.FPDFPageObj_GetStrokeColor(obj.raw, *(ctypes.byref(v) for v in (r, g, b, a)))
            stroke = (r.value, g.value, b.value) if stroke_on.value else None
            raw.FPDFPageObj_GetFillColor(obj.raw, *(ctypes.byref(v) for v in (r, g, b, a)))
            fill = (r.value, g.value, b.value) if fill_mode.value else None
            ma, mb, mc, md, me, mf = obj.get_matrix().get()
            to_page = lambda px, py, m=(ma, mb, mc, md, me, mf): (m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5])  # noqa: E731

            subpaths: list[SubPath] = []
            current: SubPath | None = None
            last = None
            pending: list[tuple[float, float]] = []
            for i in range(raw.FPDFPath_CountSegments(obj.raw)):
                segment = raw.FPDFPath_GetPathSegment(obj.raw, i)
                raw.FPDFPathSegment_GetPoint(segment, ctypes.byref(x), ctypes.byref(y))
                point = to_page(x.value, y.value)
                kind = raw.FPDFPathSegment_GetType(segment)
                if kind == raw.FPDF_SEGMENT_MOVETO or current is None:
                    current = SubPath()
                    subpaths.append(current)
                    last, pending = point, []
                elif kind == raw.FPDF_SEGMENT_LINETO:
                    current.pieces.append(("L", last, point))
                    last = point
                elif kind == raw.FPDF_SEGMENT_BEZIERTO:
                    pending.append(point)
                    if len(pending) == 3:
                        current.pieces.append(("C", last, pending[0], pending[1], pending[2]))
                        last, pending = pending[2], []
                if raw.FPDFPathSegment_GetClose(segment):
                    start = current.pieces[0][1] if current.pieces else last
                    if last != start:
                        current.pieces.append(("L", last, start))
                    current.closed = True
            subpaths = [s for s in subpaths if s.pieces]
            if subpaths:
                objects.append(PathObj(index, Style(round(width.value, 3), stroke, fill), subpaths))
        return objects, size
    finally:
        document.close()


def seg_length(a, b) -> float:
    return math.dist(a, b)


def seg_angle(a, b) -> float:
    """0–180도 방향."""
    return math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) % 180.0
