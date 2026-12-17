"""Measure a hinged leaf turning from its closed position through ninety degrees."""

import math
from dataclasses import dataclass, replace
from typing import Literal

from shapely import STRtree
from shapely.geometry import LineString, Polygon, box
from shapely.geometry import Point as GeometryPoint
from shapely.geometry.base import BaseGeometry

from .geometry import door_frame, footprint_polygon, support_height, surface_above
from .schema import CircleFootprint, Doc, Floor, FloorZone, Footprint, LayoutDoc, Point

ObstacleKind = Literal["object", "fixed", "column", "platform", "overhead"]
EPS = 1e-8


class SwingContact(Doc):
    kind: ObstacleKind
    ref: str
    label: str
    angle_deg: float


class SwingLeaf(Doc):
    hinge: Point
    closed_tip: Point
    open_tip: Point
    contacts: list[SwingContact]


class DoorSweep(Doc):
    opening_id: str
    leaves: list[SwingLeaf]


@dataclass(frozen=True)
class _Obstacle:
    kind: ObstacleKind
    ref: str
    label: str
    bottom: float
    top: float
    shape: BaseGeometry
    radius: float = 0.0
    slope_zone: FloorZone | None = None

    @property
    def index_shape(self):
        if not self.radius:
            return self.shape
        x0, y0, x1, y1 = self.shape.bounds
        return box(x0 - self.radius, y0 - self.radius, x1 + self.radius, y1 + self.radius)


def _obstacles(floor: Floor, layout: LayoutDoc):
    def solid(kind, ref, label, bottom, top, fp: Footprint):
        if isinstance(fp, CircleFootprint):
            return _Obstacle(kind, ref, label, bottom, top, GeometryPoint(fp.center), fp.radius_m)
        return _Obstacle(kind, ref, label, bottom, top, footprint_polygon(fp))

    levels = {zone.id: zone for zone in floor.floor_zones}
    for item in layout.objects:
        bottom = support_height(levels.get(item.support_zone_id), item.footprint) + item.mount_offset_m
        yield solid("object", item.id, item.label, bottom, bottom + item.height_m, item.footprint)
    for fixture in floor.fixed_objects:
        yield solid("fixed", fixture.id, fixture.kind, 0, fixture.height_m, fixture.footprint)
    for column in floor.columns:
        yield solid("column", column.id, "기둥", 0, math.inf, column.footprint)
    for beam in floor.overhead_obstructions:
        yield solid("overhead", beam.id, beam.kind, beam.bottom_m, math.inf, beam.footprint)
    for zone in floor.floor_zones:
        if zone.height_range[1] > 0:
            yield _Obstacle("platform", zone.id, zone.kind, 0, zone.height_range[1], Polygon(zone.boundary),
                            slope_zone=zone if zone.slope or zone.survey else None)


def _contact_angle(hinge: Point, closed: Point, opened: Point, radius: float, obstacle: _Obstacle) -> float | None:
    """Intersection with the cumulative circular sector is monotone, even for a thin post."""
    pivot = GeometryPoint(hinge)
    at_rest = (hinge[0] + closed[0], hinge[1] + closed[1])
    shape = obstacle.shape
    if LineString([hinge, at_rest]).distance(shape) <= obstacle.radius + EPS:
        return 0.0
    if pivot.distance(shape) > radius + obstacle.radius + EPS:
        return None

    def touches(degrees: float) -> bool:
        angle = math.radians(degrees)
        cosine, sine = (0.0, 1.0) if degrees == 90 else (math.cos(angle), math.sin(angle))
        dx = closed[0] * cosine + opened[0] * sine
        dy = closed[1] * cosine + opened[1] * sine
        tip = (hinge[0] + dx, hinge[1] + dy)
        if obstacle.radius:
            # A circle first meets one radial edge or the circular outer arc.
            cx, cy = shape.x - hinge[0], shape.y - hinge[1]
            bearing = math.atan2(cx * opened[0] + cy * opened[1], cx * closed[0] + cy * closed[1])
            return 0 <= bearing <= angle or LineString([hinge, tip]).distance(shape) <= obstacle.radius + EPS
        # The far chord at 2R lies beyond the entire quarter disk. Intersect
        # the angular wedge first, then test distance against the true radius.
        wedge = Polygon([hinge, (hinge[0] + 2 * closed[0], hinge[1] + 2 * closed[1]),
                         (hinge[0] + 2 * dx, hinge[1] + 2 * dy)])
        inside = shape.intersection(wedge)
        return not inside.is_empty and pivot.distance(inside) <= radius + EPS

    if not touches(90):
        return None
    low, high = 0.0, 90.0
    while high - low > .005:
        mid = (low + high) / 2
        if touches(mid):
            high = mid
        else:
            low = mid
    return round((low + high) / 2, 1)


def measure_door_sweeps(floor: Floor, layout: LayoutDoc) -> list[DoorSweep]:
    boundaries = {room.id: room.boundary for room in floor.spaces}
    doors = [door for door in floor.openings if door.kind == "door" and door.swing and door.swing.leaves in (1, 2)]
    if not doors:
        return []
    obstacles = list(_obstacles(floor, layout))
    index = STRtree([item.index_shape for item in obstacles])
    results = []
    for door in doors:
        frame = door_frame(boundaries.get(door.space_id, []), door)
        if frame is None or door.width_m <= 0 or door.height_m <= 0:
            continue
        swing = door.swing
        radius = door.width_m / swing.leaves
        side = -1 if swing.direction == "into_space" else 1
        opened = (side * radius * frame.normal[0], side * radius * frame.normal[1])
        start_hinges = (True, False) if swing.leaves == 2 else (swing.hinge == "start",)
        leaves = []
        for start in start_hinges:
            hinge, other = (frame.start, frame.end) if start else (frame.end, frame.start)
            closed = ((other[0] - hinge[0]) / swing.leaves, (other[1] - hinge[1]) / swing.leaves)
            bounds = box(hinge[0] - radius, hinge[1] - radius, hinge[0] + radius, hinge[1] + radius)
            contacts = []
            sill = door.sill_m or 0
            for i in index.query(bounds):
                item = obstacles[i]
                if item.top <= sill + EPS or item.bottom >= sill + door.height_m - EPS:
                    continue
                if item.slope_zone:
                    item = replace(item, shape=surface_above(item.slope_zone, max(0, sill) + EPS))
                    if item.shape.is_empty:
                        continue
                angle = _contact_angle(hinge, closed, opened, radius, item)
                if angle is not None:
                    contacts.append(SwingContact(kind=item.kind, ref=item.ref, label=item.label, angle_deg=angle))
            contacts.sort(key=lambda hit: (hit.angle_deg, hit.kind, hit.ref))
            leaves.append(SwingLeaf(hinge=hinge, closed_tip=(hinge[0] + closed[0], hinge[1] + closed[1]),
                                    open_tip=(hinge[0] + opened[0], hinge[1] + opened[1]), contacts=contacts))
        results.append(DoorSweep(opening_id=door.id, leaves=leaves))
    return results
