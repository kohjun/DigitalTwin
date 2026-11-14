"""배치안 검증 보고서. 컴파일 오류에 통로 폭(L-04)과 높이(L-07) 분석을 더합니다."""

from __future__ import annotations

from shapely import STRtree
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry import Point as ShapelyPoint
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .compiler import CompiledSpace, Issue, compile_space
from .geometry import footprint_polygon
from .schema import Doc, LayoutDoc, Point, VenueGeometry

MIN_ANALYZED_WIDTH_M = 0.4
WIDTH_STEP_M = 0.05
OBJECT_REACH_M = 0.3
MIN_NARROW_AREA_M2 = 0.4
MAX_NARROW_ZONES = 40


class IssueReport(Doc):
    code: str
    severity: str
    message: str
    ref: str | None = None


class RouteWidth(Doc):
    target: str
    width_m: float


class LayoutReport(Doc):
    issues: list[IssueReport]
    route_widths: list[RouteWidth]
    narrow_zones: list[list[Point]]
    walkable_area_m2: float | None
    blocked: bool


def _parts(geometry: BaseGeometry) -> list[Polygon]:
    if isinstance(geometry, Polygon):
        return [] if geometry.is_empty else [geometry]
    if isinstance(geometry, MultiPolygon) or hasattr(geometry, "geoms"):
        return [p for g in geometry.geoms for p in _parts(g)]
    return []


class _WidthAnalysis:
    """보행 영역을 w/2만큼 줄여도 이어져 있으면 그 경로는 폭 w로 통행 가능합니다. 문 자체의 폭은 제외합니다."""

    def __init__(self, space: CompiledSpace):
        self.main = space.walkable
        self.passages = space.door_passages
        self.entry = ShapelyPoint(next(p for p in space.portals if p.is_entry).apron.representative_point())
        self.cache: dict[float, STRtree] = {}

    def reachable(self, width: float) -> STRtree:
        """폭 width로 입구에서 닿는 조각들. 합치는 비용을 피해 접촉 관계만 따라갑니다."""
        key = round(width, 3)
        if key not in self.cache:
            pieces = _parts(self.main.buffer(-width / 2))
            pieces += [p.buffer(width / 2 + 0.05).intersection(self.main) for p in self.passages]
            tree = STRtree(pieces)
            seen = {i for i in tree.query(self.entry, predicate="intersects").tolist()}
            frontier = list(seen)
            while frontier:
                for neighbor in tree.query(pieces[frontier.pop()], predicate="intersects").tolist():
                    if neighbor not in seen:
                        seen.add(neighbor)
                        frontier.append(neighbor)
            self.cache[key] = STRtree([pieces[i] for i in sorted(seen)])
        return self.cache[key]

    def passes(self, target: BaseGeometry, width: float, grows: bool) -> bool:
        probe = target.buffer(width / 2 + OBJECT_REACH_M) if grows else target
        return self.reachable(width).query(probe, predicate="intersects").size > 0

    def largest_width(self, target: BaseGeometry, grows: bool, upper: float) -> float:
        """통행 가능한 최대 폭을 5cm 단위로 찾습니다."""
        low, high = 0, round((upper - MIN_ANALYZED_WIDTH_M) / WIDTH_STEP_M)
        if not self.passes(target, MIN_ANALYZED_WIDTH_M, grows):
            return 0.0
        while high - low > 1:
            middle = (low + high) // 2
            if self.passes(target, MIN_ANALYZED_WIDTH_M + middle * WIDTH_STEP_M, grows):
                low = middle
            else:
                high = middle
        return round(MIN_ANALYZED_WIDTH_M + low * WIDTH_STEP_M, 2)

    def narrow_zones(self, width: float) -> list[list[Point]]:
        """기준 폭보다 좁은 틈. 문 주변은 제외합니다."""
        opened = self.main.buffer(-width / 2).buffer(width / 2)
        doors = [p.buffer(0.4) for p in self.passages]
        narrow = self.main.difference(opened).difference(unary_union(doors)) if doors else self.main.difference(opened)
        zones = sorted((p for p in _parts(narrow) if p.area >= MIN_NARROW_AREA_M2), key=lambda p: -p.area)
        return [[(round(x, 2), round(y, 2)) for x, y in list(p.simplify(0.02).exterior.coords)[:-1]] for p in zones[:MAX_NARROW_ZONES]]


def _height_issues(venue: VenueGeometry, layout: LayoutDoc) -> list[Issue]:
    floor = venue.floors[0]
    spaces = [(s, Polygon(s.boundary)) for s in floor.spaces]
    beams = [(o, footprint_polygon(o.footprint)) for o in floor.overhead_obstructions]
    issues: list[Issue] = []
    for item in layout.objects:
        polygon = footprint_polygon(item.footprint)
        owner = max(spaces, key=lambda pair: pair[1].intersection(polygon).area, default=None)
        if owner and owner[1].intersects(polygon) and item.height_m > owner[0].clear_height_m:
            issues.append(Issue("L-07", "error", f"{item.label}의 높이 {item.height_m}m가 사용 가능 높이 {owner[0].clear_height_m}m를 넘습니다", item.id))
        for beam, shape in beams:
            if shape.intersects(polygon) and item.height_m > beam.bottom_m:
                issues.append(Issue("L-07", "error", f"{item.label}이(가) 천장 구조물 아래 높이 {beam.bottom_m}m를 넘습니다", item.id))
    return issues


# 구역의 절반 이상이 벽 밖이거나 시설로 덮여 있으면 혼잡도가 실제보다 낮게 보입니다.
MIN_ZONE_WALKABLE_SHARE = 0.5


def _zone_issues(layout: LayoutDoc, walkable: BaseGeometry) -> list[Issue]:
    issues: list[Issue] = []
    for zone in layout.zones:
        polygon = Polygon(zone.polygon)
        share = polygon.intersection(walkable).area / polygon.area if polygon.area > 0 else 0.0
        if share < MIN_ZONE_WALKABLE_SHARE:
            issues.append(Issue("L-11", "warning", f"구역 {zone.label}의 {share:.0%}만 사람이 다닐 수 있는 곳입니다. 경계를 확인하세요", zone.id))
    return issues


def validate_layout(venue: VenueGeometry, layout: LayoutDoc) -> LayoutReport:
    space = compile_space(venue, layout)
    issues = [*space.issues, *_height_issues(venue, layout)]
    routes: list[RouteWidth] = []
    zones: list[list[Point]] = []

    if space.walkable is not None and any(p.is_entry for p in space.portals):
        analysis = _WidthAnalysis(space)
        threshold = layout.min_aisle_m
        targets: list[tuple[str, str, BaseGeometry, bool]] = [
            (o.id, o.label, footprint_polygon(o.footprint), True) for o in layout.objects if o.blocks_walking
        ]
        targets += [(p.opening_id, "출구", p.apron, False) for p in space.portals if p.is_exit]
        for name, label, shape, grows in targets:
            if analysis.passes(shape, threshold, grows):
                continue
            width = analysis.largest_width(shape, grows, threshold)
            routes.append(RouteWidth(target=name, width_m=width))
            if width > 0:
                issues.append(Issue("L-04", "warning", f"입구에서 {label}까지 경로의 최소 폭이 {width:.2f}m로 기준 {threshold:.2f}m보다 좁습니다", name))
        zones = analysis.narrow_zones(threshold)
    if space.walkable is not None:
        issues += _zone_issues(layout, space.walkable)

    return LayoutReport(
        issues=[IssueReport(code=i.code, severity=i.severity, message=i.message, ref=i.ref) for i in issues],
        route_widths=routes,
        narrow_zones=zones,
        walkable_area_m2=None if space.walkable is None else round(space.walkable.area, 2),
        blocked=any(i.severity == "error" for i in issues),
    )
