"""실내 둘러보기(1인칭·3인칭·돌하우스 웹 뷰어)에 넘길 충돌 경계, 시작 위치, 경계 상자, 지오메트리 해시.

충돌 경계는 시뮬레이션과 같은 compile_space() 보행 영역을 실내 기준으로 자른 것입니다. compile_space는 외부 출입문
바깥으로 2m 완충 구역(apron)을 보행 영역에 넣는데, 둘러보기에는 바깥 바닥이 없으므로 공간 내부와 문 구멍(외부 문은
벽 두께까지, 내부 문은 공간 사이 틈까지)만 남깁니다. 배치안(LayoutDoc)을 주면 걷기를 막는 시설물(blocks_walking)과
문 상태(door_states)가 compile_space에서 그대로 반영됩니다.

좌표는 venue (x, y) 미터입니다. Three.js에서는 (x, 높이, -y). 뷰어는 반경 0.35m 원과 이 고리들의 선분으로 충돌을
처리하므로, 보행 영역에 사람 폭 여유를 미리 빼지 않습니다(시뮬레이션과 같은 원래 영역).
"""

from __future__ import annotations

import hashlib
import json
import math
from typing import Literal

from pydantic import Field
from shapely.geometry import LineString, Polygon
from shapely.geometry import Point as ShapelyPoint
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .compiler import (
    MAX_WALL_GAP_M,
    WALL_RENDER_THICKNESS_M,
    CompiledSpace,
    CompileError,
    Issue,
    compile_space,
)
from .geometry import door_frame, installation_base, polygon_parts
from .schema import ClosedDoorPanel, Doc, FloorZone, LayoutDoc, Opening, Point, VenueGeometry

STEP_IN_M = 1.2
CLEARANCE_M = 0.5
SMALL_SPACE_M2 = 20.0
FOV_HALF_DEG = 32
SEARCH_HALF_DEG = 75
RAY_STEP_DEG = 2
VIEW_LIMIT_M = 30.0
RING_DECIMALS = 4
# 해시에서 뺄 서술용 키: 이름·출처·메모가 바뀌어도 메시·라이트맵 좌표는 그대로이기 때문입니다.
DESCRIPTIVE_KEYS = frozenset({"name", "label", "origin_note", "note", "notes", "description", "source", "cad_reference"})


class CollisionPolygon(Doc):
    """보행 영역 한 덩어리. 바깥 고리 + 구멍(기둥·고정 시설·걷기를 막는 배치 시설물·무대 등). 고리는 닫지 않습니다."""

    outer: list[Point]
    holes: list[list[Point]]


class WalkSpawn(Doc):
    pos: Point
    heading_deg: float
    """venue +x에서 반시계 방향 각도. Three.js 카메라 yaw = heading - 90°."""
    space_id: str
    via: list[str]
    """주 출입구부터 거쳐 온 문 id."""
    label: str
    mean_view_m: float


class WalkBounds(Doc):
    min: Point
    max: Point


class WalkthroughDoc(Doc):
    schema_version: Literal["1.0"] = "1.0"
    polygons: list[CollisionPolygon]
    segment_count: int
    area_m2: float
    walkable_area_m2: float
    """잘라 내기 전 compile_space 보행 영역(외부 문 바깥 완충 구역 포함)."""
    spawn: WalkSpawn | None
    bounds: WalkBounds
    geometry_sha256: str
    object_bases_m: dict[str, float] = Field(default_factory=dict, exclude_if=lambda v: not v)
    walk_levels: list[FloorZone] = Field(default_factory=list, exclude_if=lambda v: not v)
    closed_doors: list[ClosedDoorPanel] = Field(default_factory=list, exclude_if=lambda v: not v)


# 지오메트리 해시 -------------------------------------------------------------------


def _canonical(value):
    if isinstance(value, dict):
        return {k: _canonical(v) for k, v in sorted(value.items()) if k not in DESCRIPTIVE_KEYS}
    if isinstance(value, list | tuple):
        return [_canonical(v) for v in value]
    if isinstance(value, float):
        millimetres = round(value * 1000)
        return 0 if millimetres == 0 else millimetres
    return value


def geometry_digest(venue: VenueGeometry) -> str:
    """키 정렬 + 실수 1mm 반올림 정규화 후 sha256. 서술용 키(이름·출처·메모)는 뺍니다.

    고화질 번들을 만든 지오메트리와 지금 버전의 지오메트리가 같은지 비교하는 데 씁니다. JSON 키 순서나
    부동소수점 표현(예: 20 vs 20.0, 1e-7 오차)만 다르면 같은 값이 나옵니다. 1mm 경계(x.xxx5)에 딱 걸친 값은
    아주 작은 오차로도 반올림 방향이 바뀔 수 있습니다.
    """
    data = _canonical(venue.model_dump(mode="json"))
    text = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# 보행 영역 -----------------------------------------------------------------------


def walkthrough_region(venue: VenueGeometry, compiled: CompiledSpace) -> BaseGeometry | None:
    """compile_space 보행 영역을 공간 내부 + 문 구멍으로 자릅니다. 외부 문은 벽 두께, 내부 문은 공간 사이 틈까지."""
    if compiled.walkable is None:
        return None
    floor = venue.floors[0]
    keep = [Polygon(s.boundary) for s in floor.spaces]
    boundaries = {s.id: s.boundary for s in floor.spaces}
    for opening in floor.openings:
        if opening.kind != "door" or opening.space_id not in boundaries:
            continue
        frame = door_frame(boundaries[opening.space_id], opening)
        if frame is None:
            continue
        thickness = floor.wall_thickness_m or WALL_RENDER_THICKNESS_M
        depth = thickness if opening.connects_to == "outside" else MAX_WALL_GAP_M
        keep.append(frame.strip(-0.01, depth + 0.02))
    region = compiled.walkable.intersection(unary_union(keep))
    return None if region.is_empty else region


def _ring(coords) -> list[Point]:
    return [(round(x, RING_DECIMALS), round(y, RING_DECIMALS)) for x, y in list(coords)[:-1]]


# 시작 위치 -----------------------------------------------------------------------


def _ray_length(boundary: BaseGeometry, origin: Point, angle_rad: float) -> float:
    end = (origin[0] + math.cos(angle_rad) * VIEW_LIMIT_M, origin[1] + math.sin(angle_rad) * VIEW_LIMIT_M)
    hit = LineString([origin, end]).intersection(boundary)
    points = [hit] if hit.geom_type == "Point" else [g for g in getattr(hit, "geoms", []) if g.geom_type == "Point"]
    start = ShapelyPoint(origin)
    return min((start.distance(p) for p in points), default=VIEW_LIMIT_M)


def best_heading(space: Polygon, origin: Point, center_deg: float) -> tuple[float, float]:
    """center_deg ± 75° 안에서 시야 부채꼴(65°) 평균 가시 거리가 가장 긴 방향과 그 거리(간이 isovist)."""
    boundary = space.boundary
    rays = {a: _ray_length(boundary, origin, math.radians(a)) for a in range(-180, 180, RAY_STEP_DEG)}

    def ray_at(deg: float) -> float:
        key = round(deg / RAY_STEP_DEG) * RAY_STEP_DEG
        return rays[((key + 180) % 360) - 180]

    def view(deg: float) -> float:
        samples = [ray_at(deg + o) for o in range(-FOV_HALF_DEG, FOV_HALF_DEG + 1, RAY_STEP_DEG)]
        return sum(samples) / len(samples)

    candidates = [((center_deg + o + 180) % 360) - 180 for o in range(-SEARCH_HALF_DEG, SEARCH_HALF_DEG + 1, RAY_STEP_DEG)]
    best = max(candidates, key=view)
    return best, view(best)


def _passable(opening: Opening, layout: LayoutDoc | None) -> bool:
    """배치안의 문 상태(door_states)가 있으면 그것을, 없으면 공간의 기본값을 따릅니다(compile_space와 같은 규칙)."""
    state = next((d for d in (layout.door_states if layout else []) if d.opening_id == opening.id), None)
    return opening.allows_passage(state)


def _entrance(openings: list[Opening], layout: LayoutDoc | None) -> Opening | None:
    states = {s.opening_id: s for s in layout.door_states} if layout else {}
    doors = [o for o in openings if o.kind == "door" and o.connects_to == "outside"
             and o.allows_passage(states.get(o.id)) and o.entry_exit(states.get(o.id))[0]]
    return next((o for o in doors if "main_entrance" in o.roles), None) or next(iter(doors), None)


def spawn_hint(venue: VenueGeometry, region: BaseGeometry | None, layout: LayoutDoc | None = None) -> WalkSpawn | None:
    """주 출입구로 들어와, 그 공간이 전실처럼 작으면(20㎡ 미만) 이어진 가장 큰 공간의 문을 1.2m 들어선 위치.

    벽에서 0.5m 이상 떨어진 곳을 고르고, 문 안쪽 방향 ±75° 안에서 시야가 가장 넓은 방향을 봅니다.
    배치안에서 닫힌 문은 지나가지 않습니다. 외부 문이 없으면 가장 큰 공간 안쪽 점에서 경계 상자 중심을 봅니다.
    """
    if region is None:
        return None
    floor = venue.floors[0]
    spaces = {s.id: s for s in floor.spaces}
    polys = {s.id: Polygon(s.boundary) for s in floor.spaces}
    entrance = _entrance(floor.openings, layout)
    if entrance is None or entrance.space_id not in polys:
        accessible = {sid: poly.intersection(region) for sid, poly in polys.items()}
        biggest = max(accessible, key=lambda sid: accessible[sid].area)
        inside = accessible[biggest]
        if inside.is_empty:
            return None
        point = inside.representative_point()
        cx, cy = region.centroid.x, region.centroid.y
        heading = math.degrees(math.atan2(cy - point.y, cx - point.x)) if (cx, cy) != (point.x, point.y) else 0.0
        return WalkSpawn(pos=(round(point.x, 3), round(point.y, 3)), heading_deg=round(heading, 1), space_id=biggest, via=[], label=spaces[biggest].name or biggest, mean_view_m=0.0)

    first = entrance.space_id
    door, target, via = entrance, first, [entrance.id]
    if polys[first].area < SMALL_SPACE_M2:
        inner = [
            o
            for o in floor.openings
            if o.kind == "door" and _passable(o, layout) and o.id != entrance.id and o.connects_to != "outside" and first in (o.space_id, o.connects_to) and o.connects_to in polys and o.space_id in polys
        ]
        if inner:
            door = max(inner, key=lambda o: polys[o.connects_to if o.space_id == first else o.space_id].area)
            target = door.connects_to if door.space_id == first else door.space_id
            via.append(door.id)
    frame = door_frame(spaces[door.space_id].boundary, door)
    if frame is None:
        return None
    # DoorFrame.normal은 door.space_id 공간의 바깥쪽. 목표 공간이 문 소유 공간이면 안쪽(-normal)으로 들어갑니다
    sign = -1.0 if target == door.space_id else 1.0
    nx, ny = frame.normal[0] * sign, frame.normal[1] * sign
    mx, my = frame.midpoint
    pos = (mx + nx * STEP_IN_M, my + ny * STEP_IN_M)
    for extra in (0.0, 0.3, 0.6, 0.9, 1.5):
        candidate = (pos[0] + nx * extra, pos[1] + ny * extra)
        point = ShapelyPoint(candidate)
        if region.contains(point) and region.boundary.distance(point) >= CLEARANCE_M:
            pos = candidate
            break
    else:
        inside = polys[target].intersection(region)
        if inside.is_empty:
            return None
        nearest = inside.representative_point()
        pos = (nearest.x, nearest.y)
    heading, view = best_heading(polys[target], pos, math.degrees(math.atan2(ny, nx)))
    name = spaces[target].name or target
    return WalkSpawn(pos=(round(pos[0], 3), round(pos[1], 3)), heading_deg=round(heading, 1), space_id=target, via=via, label=name, mean_view_m=round(view, 2))


# 진입점 -----------------------------------------------------------------------------


def build_walkthrough(venue: VenueGeometry, layout: LayoutDoc | None = None) -> WalkthroughDoc:
    """둘러보기 문서. 공간 구조 오류(G-*)나 보행 영역이 없으면 CompileError. 배치안 검증 오류(L-*)는 막지 않습니다."""
    compiled = compile_space(venue, layout, require_portals=False)
    structural = tuple(i for i in compiled.errors if i.code.startswith("G-"))
    if structural:
        raise CompileError(structural)
    region = walkthrough_region(venue, compiled)
    if region is None or compiled.walkable is None:
        raise CompileError(compiled.errors or ())
    polygons = [CollisionPolygon(outer=_ring(p.exterior.coords), holes=[_ring(h.coords) for h in p.interiors]) for p in polygon_parts(region)]
    floor = venue.floors[0]
    rooms = unary_union([Polygon(s.boundary) for s in floor.spaces])
    bases = {}
    for item in layout.objects if layout else ():
        if item.support_zone_id or item.mount_offset_m:
            try:
                bases[item.id] = installation_base(floor, item)
            except ValueError as error:
                raise CompileError((Issue("L-13", "error", str(error), item.id),)) from error
    minx, miny, maxx, maxy = rooms.bounds
    return WalkthroughDoc(
        polygons=polygons,
        segment_count=sum(len(p.outer) + sum(len(h) for h in p.holes) for p in polygons),
        area_m2=round(region.area, 2),
        walkable_area_m2=round(compiled.walkable.area, 2),
        spawn=spawn_hint(venue, region, layout),
        bounds=WalkBounds(min=(round(minx, 3), round(miny, 3)), max=(round(maxx, 3), round(maxy, 3))),
        geometry_sha256=geometry_digest(venue),
        object_bases_m=bases,
        closed_doors=list(compiled.closed_doors),
        walk_levels=[zone for zone in floor.floor_zones if zone.walkable and (zone.slope or zone.survey or any(zone.height_range))],
    )
