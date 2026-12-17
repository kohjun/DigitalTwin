"""Measure a sightline against the same metre-based building and furniture as the plan."""

import math
from dataclasses import dataclass
from typing import Literal

from shapely.geometry import LineString, Point, Polygon
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .geometry import footprint_polygon, installation_base, surface_patches
from .mesh import wall_sections
from .schema import ClosedDoorPanel, Doc, Floor, LayoutDoc, LayoutObject, SightPoint

XYZ = tuple[float, float, float]


class SightResult(Doc):
    id: str
    status: Literal["clear", "blocked", "unassessed"]
    observer: XYZ | None = None
    target: XYZ | None = None
    distance_m: float | None = None
    contact: XYZ | None = None
    blocker: str | None = None
    blocker_id: str | None = None
    reason: str | None = None


@dataclass
class Solid:
    key: str
    name: str
    area: BaseGeometry
    bottom: float
    top: float
    slope: XYZ | None = None
    item_id: str | None = None


def _solids(floor, spaces, layout, panels):
    names = {s.id: s.name for s in floor.spaces}
    for group, key, area, bottom, top in wall_sections(floor, spaces):
        if top > bottom and not area.is_empty:
            yield Solid(key, names[key] + " 벽" if group == "walls" else "문턱", area, bottom, top)
    recesses = unary_union([Polygon(z.boundary) for z in floor.floor_zones if z.level_m < 0 or z.slope or z.survey])
    for s in floor.spaces:
        area = spaces[s.id]
        yield Solid(s.id, s.name + " 바닥", area.difference(recesses), -.05, 0)
        if not s.is_outdoor:
            yield Solid(s.id, s.name + " 천장", area, s.ceiling_m, s.ceiling_m + .05)
    for zone in floor.floor_zones:
        area = Polygon(zone.boundary)
        if zone.slope or zone.survey:
            low, high = zone.height_range
            for patch, plane in surface_patches(zone):
                yield Solid(zone.id, "측량 지형" if zone.survey else "경사면", patch, min(0, low)-.05, high, plane)
        elif zone.level_m > 0:
            yield Solid(zone.id, "단차", area, 0, zone.level_m)
        elif zone.level_m < 0:
            yield Solid(zone.id, "낮춘 바닥", area, zone.level_m - .05, zone.level_m)
            yield Solid(zone.id, "단차 옆면", area.buffer(.01, join_style="mitre").difference(area), zone.level_m, 0)
    for door in panels:
        yield Solid(door.opening_id, "닫힌 문", LineString([door.start, door.end]), door.base_m, door.base_m + door.height_m)
    for column in floor.columns:
        area = footprint_polygon(column.footprint)
        owner = next((s for s in floor.spaces if spaces[s.id].intersects(area)), None)
        yield Solid(column.id, "기둥", area, 0, owner.ceiling_m if owner else 3)
    for item in floor.fixed_objects:
        yield Solid(item.id, "고정 시설 · " + item.id, footprint_polygon(item.footprint), 0, item.height_m)
    for beam in floor.overhead_obstructions:
        yield Solid(beam.id, "상부 장애물 · " + beam.id, footprint_polygon(beam.footprint), beam.bottom_m, math.inf)
    for item in layout.objects:
        try:
            base = installation_base(floor, item)
        except ValueError:
            base = math.nan
        yield Solid(item.id, item.label, footprint_polygon(item.footprint), base, base + item.height_m, item_id=item.id)


def _anchor(floor: Floor, spaces, item: LayoutObject, point: SightPoint) -> XYZ:
    fp = item.footprint
    area = footprint_polygon(fp)
    x, y = area.representative_point().coords[0] if fp.shape == "polygon" else fp.center
    angle = math.radians(fp.rotation_deg) if fp.shape == "rect" else 0
    dx, dy = point.offset_m
    pos = Point(x + dx * math.cos(angle) - dy * math.sin(angle), y + dx * math.sin(angle) + dy * math.cos(angle))
    if not area.buffer(1e-8).covers(pos):
        raise ValueError(f"{item.label}의 기준점이 물품 외곽을 벗어납니다")
    rooms = [s for s in floor.spaces if spaces[s.id].covers(pos)]
    z = installation_base(floor, item) + point.height_m
    if not rooms or all(not s.is_outdoor and z > s.ceiling_m for s in rooms):
        raise ValueError(f"{item.label}의 기준점이 해당 층 공간을 벗어납니다")
    return pos.x, pos.y, z


def _intervals(ray, area):
    if isinstance(ray, Point):
        if area.covers(ray):
            yield 0., 1.
        return
    parts = [ray.intersection(area)]
    while parts:
        part = parts.pop()
        if part.is_empty:
            continue
        if hasattr(part, "geoms"):
            parts.extend(part.geoms)
        else:
            left = ray.project(Point(part.coords[0]), normalized=True)
            right = ray.project(Point(part.coords[-1]), normalized=True)
            yield min(left, right), max(left, right)


def _first_hit(start: XYZ, end: XYZ, ray, solid: Solid) -> float | None:
    # Clip the horizontal intersection to both half-spaces of the vertical
    # section. The clearance above or below a plane is linear along the ray.
    top_a = top_b = solid.top
    if solid.slope:
        a, b, c = solid.slope
        top_a, top_b = (a*x + b*y + c for x, y, _ in (start, end))
    lo, hi = 0., 1.
    for first, last in [(start[2] - solid.bottom, end[2] - solid.bottom), (top_a - start[2], top_b - end[2])]:
        if first < 0 and last < 0:
            return None
        if first < 0:
            lo = max(lo, first / (first - last))
        elif last < 0:
            hi = min(hi, first / (first - last))
    # Contact only at the eye or target (e.g. a point on the court surface)
    # does not obscure the open segment between them.
    return min((max(lo, t0) for t0, t1 in _intervals(ray, solid.area)
                if max(lo, t0) <= min(hi, t1) and min(hi, t1) > 1e-9 and max(lo, t0) < 1-1e-9), default=None)


def measure_sightlines(floor: Floor, layout: LayoutDoc, panels: list[ClosedDoorPanel]) -> list[SightResult]:
    if not layout.sightlines:
        return []
    spaces = {s.id: Polygon(s.boundary) for s in floor.spaces}
    solids = list(_solids(floor, spaces, layout, panels))
    objects = {item.id: item for item in layout.objects}
    results = []
    for line in layout.sightlines:
        try:
            start, end = (_anchor(floor, spaces, objects[p.object_id], p) for p in (line.observer, line.target))
            if math.dist(start, end) < 1e-8:
                raise ValueError("관람 위치와 목표 지점이 겹칩니다")
            ray = Point(start[:2]) if start[:2] == end[:2] else LineString([start[:2], end[:2]])
            first, blocker = math.inf, None
            for solid in solids:
                if solid.item_id in (line.observer.object_id, line.target.object_id) or not ray.intersects(solid.area):
                    continue
                if math.isnan(solid.bottom):
                    raise ValueError(f"{solid.name}의 설치 높이를 확인하세요")
                t = _first_hit(start, end, ray, solid)
                if t is not None and t < first:
                    first, blocker = t, solid
            result = dict(id=line.id, observer=start, target=end, distance_m=math.dist(start, end))
            if blocker:
                contact = tuple(a + first * (b-a) for a, b in zip(start, end))
                results.append(SightResult(**result, status="blocked", contact=contact, blocker=blocker.name, blocker_id=blocker.key))
            else:
                results.append(SightResult(**result, status="clear"))
        except (ValueError, KeyError) as error:
            results.append(SightResult(id=line.id, status="unassessed", reason=str(error)))
    return results
