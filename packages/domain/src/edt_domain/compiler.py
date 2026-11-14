"""구조 문서에서 보행 영역을 만듭니다. 절차는 docs/02-architecture.md 6절을 따릅니다."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from shapely import make_valid, set_precision
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry import Point as ShapelyPoint
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .geometry import door_frame, footprint_polygon, hex_slots, queue_positions, service_spots
from .schema import LayoutDoc, OpenService, Point, VenueGeometry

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
    opened = snapped.buffer(-SLIVER_M, join_style="mitre").buffer(SLIVER_M, join_style="mitre")
    return sorted(_polygons(set_precision(opened, 0.001)), key=lambda p: -p.area)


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


def compile_space(venue: VenueGeometry, layout: LayoutDoc | None = None) -> CompiledSpace:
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
    door_swings: list[tuple[str, Polygon]] = []
    pending_portals: list[tuple[object, Polygon, object]] = []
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
        if not (state.passable if state else opening.passable):
            continue
        leaf = opening.width_m / opening.swing.leaves if opening.swing else 0.0
        inward = leaf if opening.swing is not None and opening.swing.direction == "into_space" else 0.0
        door_swings.append((opening.id, frame.strip(-max(inward, DOOR_FRONT_CLEAR_M), 0.0)))
        if opening.connects_to == "outside":
            connector = frame.strip(-0.01, APRON_DEPTH_M)
            pending_portals.append((opening, frame.strip(0.0, APRON_DEPTH_M), frame))
        elif opening.connects_to in spaces:
            gap = spaces[opening.connects_to].distance(ShapelyPoint(frame.midpoint))
            if gap > MAX_WALL_GAP_M:
                issues.append(Issue("G-02", "error", f"연결 공간과 {gap:.2f}m 떨어져 있습니다", opening.id))
                continue
            connector = frame.strip(-0.01, gap + 0.01)
            door_swings.append((opening.id, frame.strip(gap, gap + DOOR_FRONT_CLEAR_M)))
        else:
            issues.append(Issue("G-02", "error", f"연결 대상을 찾을 수 없습니다: {opening.connects_to}", opening.id))
            continue
        connectors.append(connector)

    solids: list[Polygon] = [footprint_polygon(c.footprint) for c in floor.columns]
    solids += [footprint_polygon(f.footprint) for f in floor.fixed_objects if f.mobility != "movable"]
    solids += [Polygon(z.boundary) for z in floor.no_go_zones]
    solids += [Polygon(z.boundary) for z in floor.floor_zones if not z.walkable]
    fixed_solid = unary_union(solids) if solids else Polygon()

    placed = {o.id: footprint_polygon(o.footprint) for o in (layout.objects if layout else [])}
    blocking = [placed[o.id] for o in (layout.objects if layout else []) if o.blocks_walking]
    hall = unary_union(list(spaces.values()))

    base = unary_union([*spaces.values(), *connectors]).difference(fixed_solid)
    components = _clean(base.difference(unary_union(blocking)) if blocking else base)

    portals: list[Portal] = []
    for opening, apron, frame in pending_portals:
        state = states.get(opening.id)
        roles = set(opening.roles)
        is_entry = bool(roles & {"main_entrance", "entrance"})
        is_exit = "exit" in roles
        if state is not None and state.use is not None:
            is_entry = "entry" in state.use
            is_exit = "exit" in state.use
        portals.append(
            Portal(
                opening_id=opening.id,
                apron=apron,
                spawn_points=_spawn_points(frame, opening.width_m),
                exit_zones=_exit_zones(frame, opening.width_m),
                is_entry=is_entry,
                is_exit=is_exit,
                is_emergency="emergency_exit" in roles,
            )
        )

    entries = [p for p in portals if p.is_entry]
    if not entries:
        issues.append(Issue("G-06", "error", "건물 밖으로 통하는 입구가 없습니다"))
    if not [p for p in portals if p.is_exit]:
        issues.append(Issue("G-06", "error", "건물 밖으로 통하는 출구가 없습니다"))
    walls = unary_union([s.buffer(WALL_RENDER_THICKNESS_M, join_style="mitre") for s in spaces.values()])
    walls = walls.difference(hall).difference(unary_union(connectors)) if connectors else walls.difference(hall)
    if not components or not entries:
        return CompiledSpace(None, None, tuple(portals), walls, tuple(issues))

    entry_point = ShapelyPoint(entries[0].apron.representative_point())
    main = next((c for c in components if c.covers(entry_point)), None)
    if main is None:
        issues.append(Issue("L-05", "error", "입구가 보행 영역에 연결되지 않습니다", entries[0].opening_id))
        return CompiledSpace(None, None, tuple(portals), walls, tuple(issues))
    if len(components) > 1:
        lost = sum(c.area for c in components if c is not main)
        issues.append(Issue("G-03", "warning", f"입구에서 도달할 수 없는 구역 {lost:.1f}㎡가 있습니다"))

    for portal in portals:
        if not main.covers(ShapelyPoint(portal.apron.representative_point())):
            code, text = ("L-06", "비상구로 가는 경로가 막혔습니다") if portal.is_emergency else ("L-05", "출입구로 가는 경로가 막혔습니다")
            issues.append(Issue(code, "error", text, portal.opening_id))

    clear = main.buffer(-BODY_RADIUS_M, join_style="mitre")
    if layout is not None:
        issues += _check_layout(layout, placed, hall, fixed_solid, door_swings, main, clear)

    return CompiledSpace(main, clear, tuple(portals), walls, tuple(issues), tuple(connectors))


def _check_layout(layout, placed, hall, fixed_solid, door_swings, main, clear) -> list[Issue]:
    issues: list[Issue] = []
    ids = list(placed)
    labels = {o.id: o.label for o in layout.objects}
    for i, a in enumerate(ids):
        if not hall.contains(placed[a]):
            issues.append(Issue("L-01", "error", f"{labels[a]}이(가) 공간 밖에 있습니다", a))
        if placed[a].intersects(fixed_solid):
            issues.append(Issue("L-02", "error", f"{labels[a]}이(가) 기둥이나 고정 시설과 겹칩니다", a))
        for b in ids[i + 1 :]:
            if placed[a].intersects(placed[b]):
                issues.append(Issue("L-02", "error", f"{labels[a]}이(가) {labels[b]}와 겹칩니다", a))
        if any(placed[a].intersects(swing) for _, swing in door_swings):
            issues.append(Issue("L-03", "error", f"{labels[a]}이(가) 문 앞이나 회전 영역을 차지합니다", a))

    for obj in layout.objects:
        service = obj.service
        if service is None:
            if obj.blocks_walking and not placed[obj.id].buffer(0.3).intersects(main):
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
