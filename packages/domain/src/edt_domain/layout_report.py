"""배치안 검증 보고서. 컴파일 오류에 통로 폭(L-04)과 높이(L-07) 분석을 더합니다."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import numpy as np
import shapely
from pydantic import Field
from shapely import STRtree, prepare
from shapely.geometry import MultiPolygon, Polygon, box
from shapely.geometry import Point as ShapelyPoint
from shapely.geometry.base import BaseGeometry
from shapely.ops import nearest_points, unary_union

from .compiler import CompiledSpace, Issue, compile_space
from .door_sweep import DoorSweep
from .aisle_paths import AisleMeasurement, measure_paths
from .sightlines import SightResult, measure_sightlines
from .seat_access import SeatAccess, measure_seats
from .walkthrough import walkthrough_region
from .geometry import footprint_polygon, installation_base, surface_above
from .schema import CircleFootprint, ClosedDoorPanel, Doc, Footprint, LayoutDoc, Point, VenueGeometry

MIN_ANALYZED_WIDTH_M = 0.4
WIDTH_STEP_M = 0.05
OBJECT_REACH_M = 0.3
MIN_NARROW_AREA_M2 = 0.4
MAX_NARROW_ZONES = 40
_WIDTH_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix="aisle-width")


class IssueReport(Doc):
    code: str
    severity: str
    message: str
    ref: str | None = None


class RouteWidth(Doc):
    target: str
    width_m: float


class MeasuredClearance(Doc):
    id: str
    distance_m: float | None = None
    start: Point | None = None
    end: Point | None = None


class LayoutReport(Doc):
    issues: list[IssueReport]
    route_widths: list[RouteWidth]
    narrow_zones: list[list[Point]]
    walkable_area_m2: float | None
    blocked: bool
    dimensions: list[MeasuredClearance] = Field(default_factory=list)
    object_bases_m: dict[str, float] = Field(default_factory=dict, exclude_if=lambda v: not v)
    closed_doors: list[ClosedDoorPanel] = Field(default_factory=list, exclude_if=lambda v: not v)
    door_sweeps: list[DoorSweep] | None = None
    aisle_paths: list[AisleMeasurement] = Field(default_factory=list, exclude_if=lambda v: not v)
    sightlines: list[SightResult] = Field(default_factory=list, exclude_if=lambda v: not v)
    seat_access: SeatAccess | None = Field(default=None, exclude_if=lambda v: v is None)


def _measurement_shape(footprint: Footprint) -> tuple[BaseGeometry, float]:
    # Keep circles analytic so a diagonal measurement is independent of tessellation.
    if isinstance(footprint, CircleFootprint):
        return ShapelyPoint(footprint.center), footprint.radius_m
    return footprint_polygon(footprint), 0.0


def _measure_dimensions(venue: VenueGeometry, layout: LayoutDoc) -> list[MeasuredClearance]:
    if not layout.dimensions:
        return []
    floor = venue.floors[0]
    objects = {o.id: o.footprint for o in layout.objects}
    fixtures = {("fixed", o.id): o.footprint for o in floor.fixed_objects}
    fixtures.update({("column", o.id): o.footprint for o in floor.columns})
    boundaries = {s.id: s.boundary for s in floor.spaces}
    results = []
    for d in layout.dimensions:
        source = objects.get(d.object_id)
        target = objects.get(d.target_id) if d.target_kind == "object" else fixtures.get((d.target_kind, d.target_id))
        boundary = boundaries.get(d.target_id) if d.target_kind == "boundary" else None
        if source is None or (target is None and not boundary):
            results.append(MeasuredClearance(id=d.id))
            continue
        first, radius_a = _measurement_shape(source)
        second, radius_b = _measurement_shape(target) if target is not None else (Polygon(boundary).boundary, 0.0)
        a, b = nearest_points(first, second)
        length = a.distance(b)
        gap = max(0.0, length - radius_a - radius_b)
        dx, dy = ((b.x - a.x) / length, (b.y - a.y) / length) if length else (0.0, 0.0)
        offset = min(radius_a, length)
        start = a.x + offset * dx, a.y + offset * dy
        end = start[0] + gap * dx, start[1] + gap * dy
        results.append(MeasuredClearance(id=d.id, distance_m=round(gap, 4), start=start, end=end))
    return results


def _parts(geometry: BaseGeometry) -> list[Polygon]:
    if isinstance(geometry, Polygon):
        return [] if geometry.is_empty else [geometry]
    if isinstance(geometry, MultiPolygon) or hasattr(geometry, "geoms"):
        return [p for g in geometry.geoms for p in _parts(g)]
    return []


class _WidthAnalysis:
    """보행 영역을 w/2만큼 줄여도 이어져 있으면 그 경로는 폭 w로 통행 가능합니다. 문 자체의 폭은 제외합니다."""

    def __init__(self, space: CompiledSpace, max_width: float):
        self.main = space.walkable
        self.passages = space.door_passages
        # Each door probe is local. Clip the floor once so GEOS does not scan
        # the entire furnished hall for every door at every trial width.
        margin = max(max_width, MIN_ANALYZED_WIDTH_M) / 2 + 0.1
        self.passage_floors = []
        for passage in self.passages:
            left, bottom, right, top = passage.bounds
            self.passage_floors.append(self.main.intersection(box(left - margin, bottom - margin, right + margin, top + margin)))
        self.entry = ShapelyPoint(next(p for p in space.portals if p.is_entry).apron.representative_point())
        self.cache: dict[float, STRtree] = {}
        self.eroded: dict[float, BaseGeometry] = {}

    def reachable(self, width: float) -> STRtree:
        """폭 width로 입구에서 닿는 조각들. 합치는 비용을 피해 접촉 관계만 따라갑니다."""
        key = round(width, 3)
        if key not in self.cache:
            self.eroded[key] = self.main.buffer(-width / 2, quad_segs=8)
            pieces = _parts(self.eroded[key])
            pieces += [p.buffer(width / 2 + 0.05).intersection(floor) for p, floor in zip(self.passages, self.passage_floors)]
            tree = STRtree(pieces)
            seen = {i for i in tree.query(self.entry, predicate="intersects").tolist()}
            frontier = list(seen)
            while frontier:
                piece = pieces[frontier.pop()]
                prepare(piece)
                for neighbor in tree.query(piece).tolist():
                    if neighbor not in seen and piece.intersects(pieces[neighbor]):
                        seen.add(neighbor)
                        frontier.append(neighbor)
            reachable = [pieces[i] for i in sorted(seen)]
            prepare(reachable)
            self.cache[key] = STRtree(reachable)
        return self.cache[key]

    def passes(self, targets: np.ndarray, grows: np.ndarray, width: float) -> np.ndarray:
        tree = self.reachable(width)
        probes = targets.copy()
        probes[grows] = shapely.buffer(targets[grows], width / 2 + OBJECT_REACH_M, quad_segs=8)
        probe_ids, piece_ids = tree.query(probes)
        result = np.zeros(len(probes), dtype=bool)
        hits = shapely.intersects(tree.geometries[piece_ids], probes[probe_ids])
        result[probe_ids[hits]] = True
        return result

    def narrow_routes(self, targets, threshold: float):
        """입구에서 도달하는지 같은 폭의 대상을 한 번에 질의하고 5cm 단위로 이분 탐색한다."""
        shapes = np.asarray([t[2] for t in targets], dtype=object)
        grows = np.asarray([t[3] for t in targets], dtype=bool)
        narrow = np.flatnonzero(~self.passes(shapes, grows, threshold))
        widths = np.zeros(len(shapes))
        if not narrow.size:
            return []
        steps = round((threshold - MIN_ANALYZED_WIDTH_M) / WIDTH_STEP_M)
        reachable = narrow[self.passes(shapes[narrow], grows[narrow], MIN_ANALYZED_WIDTH_M)]
        pending = [(reachable, 0, steps)]

        def test_width(partition):
            indices, low, high = partition
            middle = (low + high) // 2
            passed = self.passes(shapes[indices], grows[indices], MIN_ANALYZED_WIDTH_M + middle * WIDTH_STEP_M)
            return (indices[passed], middle, high), (indices[~passed], low, middle)

        # Distinct widths at one depth use independent GEOS buffers. Submit only
        # branches with actual destinations and keep one bounded pool for the API.
        while pending:
            branches = []
            for indices, low, high in pending:
                if indices.size and high - low > 1:
                    branches.append((indices, low, high))
                elif indices.size:
                    widths[indices] = round(MIN_ANALYZED_WIDTH_M + low * WIDTH_STEP_M, 2)
            mapper = _WIDTH_POOL.map if len(branches) > 1 and len(shapes) >= 64 else map
            pending = [part for pair in mapper(test_width, branches) for part in pair]
        return [(targets[i][0], targets[i][1], float(widths[i])) for i in narrow]

    def narrow_zones(self, width: float) -> list[list[Point]]:
        """기준 폭보다 좁은 틈. 문 주변은 제외합니다."""
        self.reachable(width)
        opened = self.eroded[round(width, 3)].buffer(width / 2, quad_segs=8)
        doors = [p.buffer(0.4) for p in self.passages]
        narrow = self.main.difference(opened).difference(unary_union(doors)) if doors else self.main.difference(opened)
        zones = sorted((p for p in _parts(narrow) if p.area >= MIN_NARROW_AREA_M2), key=lambda p: -p.area)
        return [[(round(x, 2), round(y, 2)) for x, y in list(p.simplify(0.02).exterior.coords)[:-1]] for p in zones[:MAX_NARROW_ZONES]]


def _height_issues(venue: VenueGeometry, layout: LayoutDoc, footprints: list[Polygon], bases: dict[str, float]) -> list[Issue]:
    floor = venue.floors[0]
    spaces = [(s, Polygon(s.boundary)) for s in floor.spaces]
    beams = [(o, footprint_polygon(o.footprint)) for o in floor.overhead_obstructions]
    platforms = [(zone, zone.height_range[1]) for zone in floor.floor_zones if zone.height_range[1] > 0]
    sections: dict[int, tuple[float, BaseGeometry]] = {}
    issues: list[Issue] = []
    min_clear = min((s.clear_height_m for s, _ in spaces if not s.is_outdoor), default=float("inf"))
    min_beam = min((b.bottom_m for b, _ in beams), default=float("inf"))
    for item, polygon in zip(layout.objects, footprints, strict=True):
        try:
            base = installation_base(floor, item)
        except ValueError as error:
            issues.append(Issue("L-13", "error", str(error), item.id))
            continue
        if item.support_zone_id or item.mount_offset_m:
            bases[item.id] = base
        top = base + item.height_m
        for index, (zone, maximum) in enumerate(platforms):
            if zone.id == item.support_zone_id or base >= maximum - 1e-8 or top <= 0:
                continue
            cutoff = max(0, base) + 1e-8
            # Furniture usually shares a mounting height. Keep one horizontal
            # section per platform, including for large surveyed terrain.
            previous = sections.get(index)
            if previous is None or previous[0] != cutoff:
                previous = sections[index] = (cutoff, surface_above(zone, cutoff))
            surface = previous[1]
            if surface.intersects(polygon) and surface.intersection(polygon).area > 1e-8:
                issues.append(Issue("L-13", "error", f"{item.label}의 밑면이 단차 {zone.id}와 겹칩니다. 위치 또는 설치 기준면을 확인하세요", item.id))
        if top <= min(min_clear, min_beam):
            continue
        owner = max(spaces, key=lambda pair: pair[1].intersection(polygon).area, default=None)
        if owner and not owner[0].is_outdoor and owner[1].intersects(polygon) and top > owner[0].clear_height_m:
            issues.append(Issue("L-07", "error", f"{item.label}의 상단 {top:g}m가 사용 가능 높이 {owner[0].clear_height_m}m를 넘습니다", item.id))
        for beam, shape in beams:
            if shape.intersects(polygon) and top > beam.bottom_m:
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


def validate_layout(venue: VenueGeometry, layout: LayoutDoc, *, require_portals: bool = True) -> LayoutReport:
    space = compile_space(venue, layout, require_portals=require_portals)
    footprints = [footprint_polygon(o.footprint) for o in layout.objects]
    bases: dict[str, float] = {}
    issues = [*space.issues, *_height_issues(venue, layout, footprints, bases)]
    routes: list[RouteWidth] = []
    zones: list[list[Point]] = []

    if space.walkable is not None and any(p.is_entry for p in space.portals):
        threshold = layout.min_aisle_m
        analysis = _WidthAnalysis(space, threshold)
        targets: list[tuple[str, str, BaseGeometry, bool]] = [
            (o.id, o.label, shape, True) for o, shape in zip(layout.objects, footprints, strict=True) if o.blocks_walking
        ]
        targets += [(p.opening_id, "출구", p.apron, False) for p in space.portals if p.is_exit]
        zone_job = None
        if len(targets) >= 64:
            # Both reports start from the same threshold erosion. Finish the area
            # overlay while the route search evaluates other independent widths.
            analysis.reachable(threshold)
            zone_job = _WIDTH_POOL.submit(analysis.narrow_zones, threshold)
        for name, label, width in analysis.narrow_routes(targets, threshold):
            routes.append(RouteWidth(target=name, width_m=width))
            if width > 0:
                issues.append(Issue("L-04", "warning", f"입구에서 {label}까지 경로의 최소 폭이 {width:.2f}m로 기준 {threshold:.2f}m보다 좁습니다", name))
        zones = zone_job.result() if zone_job is not None else analysis.narrow_zones(threshold)
    if space.walkable is not None:
        issues += _zone_issues(layout, space.walkable)

    return LayoutReport(
        issues=[IssueReport(code=i.code, severity=i.severity, message=i.message, ref=i.ref) for i in issues],
        route_widths=routes,
        narrow_zones=zones,
        walkable_area_m2=None if space.walkable is None else round(space.walkable.area, 2),
        blocked=any(i.severity == "error" for i in issues),
        dimensions=_measure_dimensions(venue, layout),
        object_bases_m=bases,
        closed_doors=list(space.closed_doors),
        door_sweeps=list(space.door_sweeps),
        seat_access=measure_seats(venue, layout, space),
        aisle_paths=measure_paths(layout.aisle_paths, walkthrough_region(venue, space), layout.min_aisle_m) if layout.aisle_paths else [],
        sightlines=measure_sightlines(venue.floors[0], layout, space.closed_doors),
    )
