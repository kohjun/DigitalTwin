"""구조 문서에서 보행 영역을 만듭니다. 절차는 docs/02-architecture.md 6절을 따릅니다."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import shapely
from shapely import STRtree, make_valid, prepare, set_precision
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry import Point as ShapelyPoint
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .door_sweep import DoorSweep, measure_door_sweeps
from .geometry import (
    door_frame,
    footprint_polygon,
    hex_slots,
    queue_positions,
    service_spots,
    structural_walls,
    support_height,
)
from .schema import ClosedDoorPanel, LayoutDoc, OpenService, Point, VenueGeometry

BODY_RADIUS_M = 0.2
APRON_DEPTH_M = 2.0
WALL_RENDER_THICKNESS_M = 0.2
MAX_WALL_GAP_M = 1.0
DOOR_FRONT_CLEAR_M = 1.0
EXIT_ZONE_DEPTH_M = 0.6
SPAWN_SPACING_M = 0.5
SPAWN_CLEARANCE_M = 0.25
SLIVER_M = 0.005
MIN_COMPONENT_AREA_M2 = 0.05

Severity = Literal["error", "warning"]


@dataclass(frozen=True)
class Issue:
    code: str
    severity: Severity
    message: str
    ref: str | None = None


@dataclass(frozen=True)
class Portal:
    """건물 밖과 이어지는 문과 그 바깥 완충 구역."""

    opening_id: str
    apron: Polygon
    spawn_points: tuple[Point, ...]
    exit_zones: tuple[Polygon, ...]
    is_entry: bool
    is_exit: bool
    is_emergency: bool


@dataclass(frozen=True)
class CompiledSpace:
    walkable: Polygon | None
    clear: Polygon | None
    portals: tuple[Portal, ...]
    walls: BaseGeometry | None
    issues: tuple[Issue, ...]
    door_passages: tuple[Polygon, ...] = ()
    closed_doors: tuple[ClosedDoorPanel, ...] = ()
    door_sweeps: tuple[DoorSweep, ...] = ()

    @property
    def errors(self) -> tuple[Issue, ...]:
        return tuple(i for i in self.issues if i.severity == "error")

    @property
    def ok(self) -> bool:
        return not self.errors


class CompileError(Exception):
    def __init__(self, issues: tuple[Issue, ...]):
        super().__init__("; ".join(f"{i.code} {i.ref or ''}: {i.message}" for i in issues))
        self.issues = issues


def _polygons(geometry: BaseGeometry) -> list[Polygon]:
    if isinstance(geometry, Polygon):
        found = [geometry]
    elif isinstance(geometry, MultiPolygon) or hasattr(geometry, "geoms"):
        found = [g for part in geometry.geoms for g in _polygons(part)]
    else:
        found = []
    return [p for p in found if p.area >= MIN_COMPONENT_AREA_M2]


def _clean(geometry: BaseGeometry) -> list[Polygon]:
    """유효화, 1mm 격자 스냅, 슬리버 제거 후 큰 것부터 돌려줍니다."""
    snapped = set_precision(make_valid(geometry), 0.001)
    # Offset the snapped coordinates in floating precision. GEOS's grid-based
    # buffer can collapse an entire oblique room for a millimetre-scale inset.
    opened = set_precision(snapped, 0).buffer(-SLIVER_M, join_style="mitre").buffer(SLIVER_M, join_style="mitre")
    # Keep millimetre coordinates in the result, but let downstream pedestrian
    # clearance, portals and obstacle intersections operate in floating precision.
    cleaned = set_precision(set_precision(opened, 0.001), 0)
    return sorted(_polygons(cleaned), key=lambda p: -p.area)


def _spawn_points(frame, width: float) -> tuple[Point, ...]:
    """문 폭의 중심선을 기준으로 입장 위치를 만듭니다. 좁은 문에도 최소 한 줄은 생깁니다."""
    (ax, ay), (bx, by), (nx, ny) = frame.start, frame.end, frame.normal
    ux, uy = (bx - ax) / width, (by - ay) / width
    mx, my = frame.midpoint
    columns = max(1, int((width - 2 * SPAWN_CLEARANCE_M) // SPAWN_SPACING_M) + 1)
    points: list[Point] = []
    depth = SPAWN_SPACING_M
    while depth <= APRON_DEPTH_M - SPAWN_CLEARANCE_M:
        for i in range(columns):
            offset = (i - (columns - 1) / 2) * SPAWN_SPACING_M
            points.append((mx + nx * depth + ux * offset, my + ny * depth + uy * offset))
        depth += SPAWN_SPACING_M
    return tuple(points)


def _exit_zones(frame, width: float) -> tuple[Polygon, ...]:
    """넓은 출구는 1m 단위로 나눕니다. 에이전트가 출구 중심을 향하기 때문입니다."""
    count = int(width) if width >= 2.0 else 1
    near, far = APRON_DEPTH_M - EXIT_ZONE_DEPTH_M, APRON_DEPTH_M - 0.05
    (ax, ay), (bx, by), (nx, ny) = frame.start, frame.end, frame.normal
    zones = []
    for i in range(count):
        t0, t1 = i / count + 0.02, (i + 1) / count - 0.02
        p0 = (ax + (bx - ax) * t0, ay + (by - ay) * t0)
        p1 = (ax + (bx - ax) * t1, ay + (by - ay) * t1)
        zones.append(
            Polygon(
                [
                    (p0[0] + nx * near, p0[1] + ny * near),
                    (p1[0] + nx * near, p1[1] + ny * near),
                    (p1[0] + nx * far, p1[1] + ny * far),
                    (p0[0] + nx * far, p0[1] + ny * far),
                ]
            )
        )
    return tuple(zones)


def compile_space(venue: VenueGeometry, layout: LayoutDoc | None = None, *, require_portals: bool = True) -> CompiledSpace:
    issues: list[Issue] = []
    floor = venue.floors[0]
    if not floor.spaces:
        return CompiledSpace(None, None, (), None, (Issue("G-01", "error", "공간이 아직 없습니다"),))

    spaces: dict[str, Polygon] = {}
    for space in floor.spaces:
        polygon = Polygon(space.boundary)
        if not polygon.is_valid or polygon.area <= 0:
            issues.append(Issue("G-01", "error", "경계가 자기 교차하거나 면적이 0입니다", space.id))
        elif not polygon.exterior.is_ccw:
            issues.append(Issue("G-01", "error", "경계는 반시계 방향이어야 합니다", space.id))
        spaces[space.id] = polygon
    if issues:
        return CompiledSpace(None, None, (), None, tuple(issues))

    states = {d.opening_id: d for d in layout.door_states} if layout else {}
    boundaries = {s.id: s.boundary for s in floor.spaces}
    connectors: list[Polygon] = []
    door_fronts: list[tuple[Polygon, float, float]] = []
    pending_portals: list[tuple[object, Polygon, object]] = []
    closed_doors: list[ClosedDoorPanel] = []
    closed_strips: list[Polygon] = []
    thickness = floor.wall_thickness_m or WALL_RENDER_THICKNESS_M
    for opening in floor.openings:
        if opening.kind != "door":
            continue
        if opening.space_id not in boundaries:
            issues.append(Issue("G-02", "error", "존재하지 않는 공간을 참조합니다", opening.id))
            continue
        frame = door_frame(boundaries[opening.space_id], opening)
        if frame is None:
            issues.append(Issue("G-02", "error", "문이 경계 변을 벗어납니다", opening.id))
            continue
        state = states.get(opening.id)
        if not opening.allows_passage(state):
            closed_doors.append(frame.closed_panel(opening))
            closed_strips.append(frame.strip(-0.025, 0.025))
            continue
        sill = opening.sill_m or 0
        door_fronts.append((frame.strip(-DOOR_FRONT_CLEAR_M, 0.0), sill, sill + opening.height_m))
        if opening.connects_to == "outside":
            connector = frame.strip(-0.01, APRON_DEPTH_M)
            pending_portals.append((opening, frame.strip(0.0, APRON_DEPTH_M), frame))
        elif opening.connects_to in spaces:
            gap = spaces[opening.connects_to].distance(ShapelyPoint(frame.midpoint))
            if gap > MAX_WALL_GAP_M:
                issues.append(Issue("G-02", "error", f"연결 공간과 {gap:.2f}m 떨어져 있습니다", opening.id))
                continue
            connector = frame.strip(-thickness / 2 - 0.01, max(gap, thickness) + 0.01)
            door_fronts.append((frame.strip(gap, gap + DOOR_FRONT_CLEAR_M), sill, sill + opening.height_m))
        else:
            issues.append(Issue("G-02", "error", f"연결 대상을 찾을 수 없습니다: {opening.connects_to}", opening.id))
            continue
        connectors.append(connector)

    solids: list[Polygon] = [footprint_polygon(c.footprint) for c in floor.columns]
    solids += [footprint_polygon(f.footprint) for f in floor.fixed_objects if f.mobility != "movable"]
    solids += [Polygon(z.boundary) for z in floor.no_go_zones]
    platforms = {z.id: Polygon(z.boundary) for z in floor.floor_zones if not z.walkable}
    fixed_solid = unary_union([*solids, *platforms.values()]) if solids or platforms else Polygon()

    placed = {o.id: footprint_polygon(o.footprint) for o in (layout.objects if layout else [])}
    blocking = [placed[o.id] for o in (layout.objects if layout else []) if o.blocks_walking]
    hall = unary_union(list(spaces.values()))

    wall_band = unary_union(list(structural_walls(floor, spaces, thickness).values()))
    walls = wall_band.difference(unary_union(connectors))
    base = unary_union([*spaces.values(), *connectors]).difference(fixed_solid).difference(walls)
    if closed_strips:
        base = base.difference(unary_union(closed_strips))
    # Furniture is usually in disjoint groups, including when a few pieces overlap.
    union_obstacles = getattr(shapely, "disjoint_subset_union_all", unary_union) if shapely.geos_version >= (3, 12, 0) else unary_union
    components = _clean(base.difference(union_obstacles(blocking)) if blocking else base)

    portals: list[Portal] = []
    for opening, apron, frame in pending_portals:
        state = states.get(opening.id)
        is_entry, is_exit = opening.entry_exit(state)
        portals.append(
            Portal(
                opening_id=opening.id,
                apron=apron,
                spawn_points=_spawn_points(frame, opening.width_m),
                exit_zones=_exit_zones(frame, opening.width_m),
                is_entry=is_entry,
                is_exit=is_exit,
                is_emergency="emergency_exit" in opening.roles,
            )
        )

    entries = [p for p in portals if p.is_entry]
    sweeps = tuple(measure_door_sweeps(floor, layout)) if layout is not None else ()
    active_doors = {o.id for o in floor.openings if o.allows_passage(states.get(o.id))}
    for sweep in sweeps:
        if sweep.opening_id not in active_doors:
            continue
        contacts = sorted((hit for leaf in sweep.leaves for hit in leaf.contacts), key=lambda hit: hit.angle_deg)
        if contacts:
            first = contacts[0]
            issues.append(Issue("L-03", "error", f"{sweep.opening_id} 문짝이 {first.angle_deg:g}°에서 {first.label}에 닿습니다",
                                first.ref if first.kind == "object" else sweep.opening_id))
    if require_portals and not entries:
        issues.append(Issue("G-06", "error", "건물 밖으로 통하는 입구가 없습니다"))
    if require_portals and not any(p.is_exit for p in portals):
        issues.append(Issue("G-06", "error", "건물 밖으로 통하는 출구가 없습니다"))
    if not components or (require_portals and not entries):
        if not components and not require_portals:
            issues.append(Issue("G-03", "error", "도면에 걸을 수 있는 공간이 없습니다"))
        return CompiledSpace(None, None, tuple(portals), walls, tuple(issues), closed_doors=tuple(closed_doors), door_sweeps=sweeps)

    main = components[0]
    if entries:
        entry_point = entries[0].apron.representative_point()
        main = next((c for c in components if c.covers(entry_point)), None)
    if main is None:
        issues.append(Issue("L-05", "error", "입구가 보행 영역에 연결되지 않습니다", entries[0].opening_id))
        return CompiledSpace(None, None, tuple(portals), walls, tuple(issues), closed_doors=tuple(closed_doors), door_sweeps=sweeps)
    if len(components) > 1:
        lost = sum(c.area for c in components if c is not main)
        origin = "입구" if entries else "기본 시작 구역"
        issues.append(Issue("G-03", "warning", f"{origin}에서 도달할 수 없는 구역 {lost:.1f}㎡가 있습니다"))

    for portal in portals:
        if not main.covers(ShapelyPoint(portal.apron.representative_point())):
            code, text = ("L-06", "비상구로 가는 경로가 막혔습니다") if portal.is_emergency else ("L-05", "출입구로 가는 경로가 막혔습니다")
            issues.append(Issue(code, "error", text, portal.opening_id))

    clear = main.buffer(-BODY_RADIUS_M, join_style="mitre")
    if layout is not None:
        # A display mounted on a closed platform may occupy that platform, but still cannot intersect a column.
        supports = {o.support_zone_id for o in layout.objects if o.support_zone_id in platforms}
        other_solids = {key: unary_union([*solids, *(p for k, p in platforms.items() if k != key)]) for key in supports}
        levels = {z.id: z for z in floor.floor_zones}
        intervals = {}
        for obj in layout.objects:
            base_m = support_height(levels.get(obj.support_zone_id), obj.footprint) + obj.mount_offset_m
            intervals[obj.id] = (base_m, base_m + obj.height_m)
        issues += _check_layout(layout, placed, hall, fixed_solid, door_fronts, main, clear, other_solids, intervals)

    return CompiledSpace(main, clear, tuple(portals), walls, tuple(issues), tuple(connectors), tuple(closed_doors), sweeps)


def _check_layout(layout, placed, hall, fixed_solid, door_fronts, main, clear, other_solids, intervals) -> list[Issue]:
    issues: list[Issue] = []
    ids = list(placed)
    neighbors = STRtree(list(placed.values()))
    items = {o.id: o for o in layout.objects}
    # A thin floor textile can extend under furniture. A raised platform,
    # an uploaded mesh or two rugs occupying the same area still collide.
    rugs = {o.id for o in layout.objects if o.model_preset == "woven_rug" and o.type == "prop"
            and not o.model_asset_id and not o.blocks_walking and not o.service
            and not o.seat_count and not o.mount_offset_m and 0 < o.height_m <= .025}
    prepare(main)
    prepare(hall)
    shapes = neighbors.geometries
    inside_hall = shapely.contains(hall, shapes)
    solids = [other_solids.get(items[name].support_zone_id, fixed_solid) for name in ids]
    hits_fixed = shapely.intersects(solids, shapes)
    touches_walkable = {ids[i] for i in shapely.intersects(main, shapes).nonzero()[0]}
    at_doors = set()
    for front, bottom, top in door_fronts:
        for i in neighbors.query(front, predicate="intersects"):
            low, high = intervals[ids[i]]
            if low < top and bottom < high:
                at_doors.add(ids[i])
    for i, a in enumerate(ids):
        item = items[a]
        if not inside_hall[i]:
            issues.append(Issue("L-01", "error", f"{item.label}이(가) 공간 밖에 있습니다", a))
        if hits_fixed[i]:
            issues.append(Issue("L-02", "error", f"{item.label}이(가) 기둥이나 고정 시설과 겹칩니다", a))
        for j in sorted(neighbors.query(placed[a], predicate="intersects")):
            if j > i:
                b = ids[j]
                if (a in rugs) != (b in rugs) and intervals[a][0] == intervals[b][0]:
                    continue
                if intervals[a][0] < intervals[b][1] and intervals[b][0] < intervals[a][1]:
                    issues.append(Issue("L-02", "error", f"{item.label}이(가) {items[b].label}와 겹칩니다", a))
        if a in at_doors:
            issues.append(Issue("L-03", "error", f"{item.label}이(가) 문 앞 {DOOR_FRONT_CLEAR_M:g}m 통행 공간을 차지합니다", a))

    for obj in layout.objects:
        service = obj.service
        if service is None:
            if obj.support_zone_id in other_solids and not obj.seat_count:
                continue
            if obj.blocks_walking and obj.id not in touches_walkable and main.distance(placed[obj.id]) > 0.3:
                issues.append(Issue("L-05", "error", f"{obj.label}에 입구에서 접근할 수 없습니다", obj.id))
            continue
        if isinstance(service, OpenService):
            if not hex_slots(service, clear, placed[obj.id]):
                issues.append(Issue("L-08", "error", "개방 영역에 설 수 있는 위치가 없습니다", obj.id))
            continue
        if not main.covers(ShapelyPoint(service.access_point)):
            issues.append(Issue("L-05", "error", "시설 접근 지점에 도달할 수 없습니다", obj.id))
            continue
        points = [*queue_positions(service.queue), *service_spots(service, placed[obj.id])]
        blocked = [p for p in points if not clear.contains(ShapelyPoint(p))]
        if blocked:
            issues.append(Issue("L-08", "error", f"대기·서비스 위치 {len(blocked)}곳의 간격이 부족합니다", obj.id))
    return issues
