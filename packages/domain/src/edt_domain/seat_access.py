"""좌석별 접근 위치가 기준 입구에서 이어진 평면 보행 영역 안에 있는지 검사합니다."""

import math
from itertools import pairwise
from typing import Literal

from pydantic import Field
from shapely import prepare
from shapely.geometry import LineString, Polygon
from shapely.geometry import Point as SpatialPoint
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .compiler import CompiledSpace
from .geometry import footprint_polygon, polygon_parts
from .schema import CircleFootprint, Doc, LayoutDoc, LayoutObject, Point, RectFootprint, VenueGeometry
from .walkthrough import walkthrough_region

# Same body as the interactive tour (collision.ts DEFAULT_RADIUS), including at doors.
WALKER_RADIUS_M = 0.35
# Compiled floor coordinates are snapped to a millimetre grid.
EDGE_OFFSET_M = WALKER_RADIUS_M + 0.001

# Edge order for rectangles is front, right, back, left, before plan rotation.
# Dining chairs are approached from the aisle behind the chair. Fixed benches
# and sofas have a backrest and the approach positions are on their front edge.
CATALOG_EDGE = {"banquet_chair": 2, "chair_wood": 2, "sofa_3seat": 0, "terrace_bench": 0}


class SeatCircle(Doc):
    center: Point
    radius_m: float
    first_deg: int


class SeatRowAccess(Doc):
    object_id: str
    seats: int
    edge_index: int | None
    status: Literal["measured", "edge_needed", "placement_needed", "entry_needed", "first_seat_needed"]
    reachable: int | None = None
    reachable_ranges: list[tuple[int, int]] = Field(default_factory=list)
    approach_line: tuple[Point, Point] | None = None
    approach_circle: SeatCircle | None = None


class SeatAccess(Doc):
    entry_id: str | None
    diameter_m: float
    reachable: int
    blocked: int
    unassessed: int
    rows: list[SeatRowAccess]


def _outline(item: LayoutObject) -> list[Point]:
    fp = item.footprint
    if isinstance(fp, RectFootprint):
        x, y = fp.center
        w, d = fp.size
        c, s = math.cos(math.radians(fp.rotation_deg)), math.sin(math.radians(fp.rotation_deg))
        return [
            (x + c * dx - s * dy, y + s * dx + c * dy)
            for dx, dy in [(-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2)]
        ]
    if fp.shape == "polygon":
        return list(Polygon(fp.points).exterior.coords)[:-1]
    return []


def _slot_ranges(intervals, count: int, origin: float) -> list[tuple[int, int]]:
    result = []
    for start, end in sorted(intervals):
        lo = max(1, math.ceil(start * count + origin - 1e-9))
        hi = min(count, math.floor(end * count + origin + 1e-9))
        if lo <= hi:
            if result and lo <= result[-1][1] + 1:
                result[-1] = (result[-1][0], max(hi, result[-1][1]))
            else:
                result.append((lo, hi))
    return result


def _seat_ranges(line: LineString, area: BaseGeometry, count: int) -> list[tuple[int, int]]:
    if area.covers(line):
        return [(1, count)]
    if area.disjoint(line):
        return []
    remaining = [area.intersection(line)]
    intervals = []
    while remaining:
        part = remaining.pop()
        if hasattr(part, "geoms"):
            remaining.extend(part.geoms)
            continue
        if part.is_empty:
            continue
        (x, y), (u, v) = line.coords
        dx, dy = u - x, v - y
        fractions = [((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy) for px, py in part.coords]
        intervals.append((min(fractions), max(fractions)))
    return _slot_ranges(intervals, count, 0.5)


def _circular_ranges(circle: SeatCircle, area: BaseGeometry, count: int) -> list[tuple[int, int]]:
    """Intersect the exact seat circle with boundary segments, independent of the seat count."""
    if area.is_empty:
        return []
    cx, cy = circle.center
    radius, origin = circle.radius_m, math.radians(circle.first_deg)

    def inside(turn):
        angle = origin + turn * math.tau
        return area.covers(SpatialPoint(cx + radius * math.cos(angle), cy + radius * math.sin(angle)))

    if count == 1:
        return [(1, 1)] if inside(0) else []
    cuts = {0.0, 1.0}
    for polygon in polygon_parts(area):
        for ring in [polygon.exterior, *polygon.interiors]:
            for (x, y), (u, v) in pairwise(ring.coords):
                dx, dy = u - x, v - y
                length2 = dx * dx + dy * dy
                if not length2:
                    continue
                # Project the centre onto the infinite line; intersections are symmetric about it.
                t = ((cx - x) * dx + (cy - y) * dy) / length2
                nx, ny = x + t * dx - cx, y + t * dy - cy
                chord2 = radius * radius - nx * nx - ny * ny
                if chord2 < -1e-10:
                    continue
                half = math.sqrt(max(0.0, chord2) / length2)
                for dt in (-half, half):
                    if 0 <= t + dt <= 1:
                        cuts.add(((math.atan2(ny + dt * dy, nx + dt * dx) - origin) / math.tau) % 1)
    ordered = sorted(cuts)
    intervals = [(a, b) for a, b in pairwise(ordered) if inside((a + b) / 2)]
    intervals.extend((a, a) for a in ordered[:-1] if inside(a))
    return _slot_ranges(intervals, count, 1)


def measure_seats(venue: VenueGeometry, layout: LayoutDoc, compiled: CompiledSpace) -> SeatAccess | None:
    seats = [o for o in layout.objects if o.seat_count]
    if not seats:
        return None
    entry = next((p for p in compiled.portals if p.is_entry), None)
    region = walkthrough_region(venue, compiled)
    reachable = Polygon()
    floor_area = None
    if region is not None and entry is not None:
        floor_area = unary_union([Polygon(s.boundary) for s in venue.floors[0].spaces])
        prepare(floor_area)
        # Keep the selected entrance apron so even the exterior door must admit the tour body.
        centers = region.union(entry.apron.intersection(compiled.walkable)).buffer(
            -WALKER_RADIUS_M, quad_segs=16
        )
        start = entry.apron.representative_point()
        component = next((p for p in getattr(centers, "geoms", [centers]) if p.covers(start)), None)
        if component is not None:
            reachable = component.intersection(floor_area)
            prepare(reachable)
    rows = []
    for item in seats:
        edge = item.seat_access_edge
        if edge is None and isinstance(item.footprint, RectFootprint) and not item.model_asset_id:
            edge = CATALOG_EDGE.get(item.model_preset)
        result = {"object_id": item.id, "seats": item.seat_count, "edge_index": edge}
        vertices = _outline(item)
        circular = isinstance(item.footprint, CircleFootprint)
        if edge is None or edge >= (4 if circular else len(vertices)):
            rows.append(SeatRowAccess(**result, status="first_seat_needed" if circular else "edge_needed"))
        elif floor_area is None:
            rows.append(SeatRowAccess(**result, status="entry_needed"))
        else:
            shape = footprint_polygon(item.footprint)
            if (
                shape.is_empty
                or not shape.is_valid
                or not floor_area.covers(shape)
                or item.seat_count > 2**53 - 1
            ):
                rows.append(SeatRowAccess(**result, status="placement_needed"))
                continue
            if circular:
                circle = SeatCircle(
                    center=item.footprint.center,
                    radius_m=item.footprint.radius_m + EDGE_OFFSET_M,
                    first_deg=edge * 90 - 90,
                )
                result["approach_circle"] = circle
                ranges = _circular_ranges(circle, reachable, item.seat_count)
            else:
                a, b = vertices[edge], vertices[(edge + 1) % len(vertices)]
                length = math.dist(a, b)
                if not length:
                    rows.append(SeatRowAccess(**result, status="placement_needed"))
                    continue
                scale = (1 if shape.exterior.is_ccw else -1) * EDGE_OFFSET_M / length
                outward = ((b[1] - a[1]) * scale, (a[0] - b[0]) * scale)
                line = LineString([(x + outward[0], y + outward[1]) for x, y in (a, b)])
                result["approach_line"] = tuple(line.coords)
                ranges = _seat_ranges(line, reachable, item.seat_count)
            rows.append(
                SeatRowAccess(
                    **result,
                    status="measured",
                    reachable=sum(hi - lo + 1 for lo, hi in ranges),
                    reachable_ranges=ranges,
                )
            )
    return SeatAccess(
        entry_id=entry.opening_id if entry else None,
        diameter_m=2 * WALKER_RADIUS_M,
        rows=rows,
        reachable=sum(r.reachable or 0 for r in rows),
        blocked=sum(r.seats - r.reachable for r in rows if r.reachable is not None),
        unassessed=sum(r.seats for r in rows if r.reachable is None),
    )
