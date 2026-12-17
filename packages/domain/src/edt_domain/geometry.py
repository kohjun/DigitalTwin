"""문서의 도형을 Shapely 도형과 위치 목록으로 바꾸는 순수 함수."""

from __future__ import annotations

import math
from dataclasses import dataclass

from shapely import STRtree, box
from shapely.affinity import rotate
from shapely.geometry import LineString, Polygon
from shapely.geometry import Point as ShapelyPoint
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .schema import (
    BatchService,
    CircleFootprint,
    ClosedDoorPanel,
    Floor,
    FloorZone,
    Footprint,
    LayoutObject,
    Opening,
    OpenService,
    Point,
    PolygonFootprint,
    QueueSpec,
    RectFootprint,
    ServersService,
)

SERVICE_SPOT_SPACING_M = 0.7


def polygon_parts(region: BaseGeometry) -> list[Polygon]:
    if isinstance(region, Polygon):
        return [] if region.is_empty else [region]
    return [polygon for part in getattr(region, "geoms", ()) for polygon in polygon_parts(part)]


def footprint_polygon(fp: Footprint) -> Polygon:
    match fp:
        case RectFootprint(center=(cx, cy), size=(w, d), rotation_deg=angle):
            footprint = box(cx - w / 2, cy - d / 2, cx + w / 2, cy + d / 2)
            return rotate(footprint, angle, origin=(cx, cy)) if angle % 360 else footprint
        case CircleFootprint(center=center, radius_m=r):
            return ShapelyPoint(center).buffer(r)
        case PolygonFootprint(points=points):
            return Polygon(points)
    raise TypeError(f"알 수 없는 footprint: {fp!r}")


def supports_footprint(surface: Polygon, fp: Footprint) -> bool:
    if isinstance(fp, CircleFootprint):
        center = ShapelyPoint(fp.center)
        return surface.covers(center) and surface.boundary.distance(center) + 1e-8 >= fp.radius_m
    return surface.buffer(1e-8).covers(footprint_polygon(fp))


def surface_plane(zone: FloorZone) -> tuple[float, float, float]:
    """Height ax + by + c. The two surveyed heights sit at the extremes along the heading."""
    if zone.slope is None:
        return 0.0, 0.0, zone.level_m
    angle = math.radians(zone.slope.heading_deg % 360)
    ux, uy = math.cos(angle), math.sin(angle)
    projections = [ux*x + uy*y for x, y in zone.boundary]
    start = min(projections)
    span = max(projections) - start
    if span <= 1e-9:
        raise ValueError(f"{zone.id}의 경사 방향 길이가 0입니다")
    grade = (zone.slope.end_level_m - zone.level_m) / span
    return ux*grade, uy*grade, zone.level_m - start*grade


def surface_patches(zone: FloorZone, extent=None):
    from .terrain import survey_patches
    if zone.survey:
        patches, index = survey_patches(tuple(zone.survey.points), tuple(zone.survey.faces))
        if extent is None:
            yield from patches
        else:
            yield from (patches[i] for i in index.query(extent))
    else:
        yield Polygon(zone.boundary), surface_plane(zone)


def surface_level(zone: FloorZone, pos: Point) -> float:
    point = ShapelyPoint(pos)
    for poly, (a, b, c) in surface_patches(zone, point):
        if poly.covers(point):
            return a*pos[0] + b*pos[1] + c
    raise ValueError(f"{zone.id}의 경계 밖 좌표입니다")


def surface_above(zone: FloorZone, height: float) -> BaseGeometry:
    """Part of a platform whose surface rises above a horizontal object or door sill."""
    poly = Polygon(zone.boundary)
    low, high = zone.height_range
    if high <= height:
        return Polygon()
    if low >= height:
        return poly
    return unary_union([_plane_above(shape, coeffs, height) for shape, coeffs in surface_patches(zone)])


def _plane_above(shape, coeffs, height):
    a, b, c = coeffs
    corners = list(shape.exterior.coords)
    heights = [a*x + b*y + c for x, y in corners]
    if max(heights) <= height:
        return Polygon()
    if min(heights) >= height:
        return shape
    grade = math.hypot(a, b)
    ux, uy = a / grade, b / grade
    across = [-uy*x + ux*y for x, y in corners]
    start, end = (height - c) / grade, (max(heights) - c) / grade + 1
    left, right = min(across) - 1, max(across) + 1
    cut = Polygon([(ux*s - uy*t, uy*s + ux*t) for s, t in
                   [(start, left), (end, left), (end, right), (start, right)]])
    return shape.intersection(cut)


def support_height(zone: FloorZone | None, fp: Footprint) -> float:
    if zone is None:
        return 0.0
    if zone.survey:
        from shapely import get_coordinates
        from .terrain import circle_contacts
        footprint = footprint_polygon(fp)
        heights = []
        for poly, (a, b, c) in surface_patches(zone, footprint):
            if isinstance(fp, CircleFootprint):
                points = circle_contacts(fp.center, fp.radius_m, list(poly.exterior.coords)[:-1], poly, a, b)
            else:
                points = get_coordinates(poly.intersection(footprint))
            heights.extend(a*x+b*y+c for x, y in points)
        # The broad-phase compiler also inspects invalid drafts. installation_base
        # reports the unsupported footprint before accepting installation heights.
        return max(heights, default=0.0)
    if not zone.slope:
        return zone.level_m
    a, b, c = surface_plane(zone)
    if isinstance(fp, CircleFootprint):
        x, y = fp.center
        return a*x + b*y + c + fp.radius_m*math.hypot(a, b)
    return max(a*x + b*y + c for x, y in footprint_polygon(fp).exterior.coords)


def installation_base(floor: Floor, item: LayoutObject) -> float:
    """집기 밑면의 층 바닥 기준 높이(m). 층 자체의 표고는 도면 원점으로 내보낼 때 더합니다."""
    if not item.support_zone_id:
        return item.mount_offset_m
    zone = next((z for z in floor.floor_zones if z.id == item.support_zone_id), None)
    if zone is None:
        raise ValueError(f"{item.label}의 설치 기준면이 삭제되었습니다. 다른 기준면을 선택하세요")
    if not supports_footprint(Polygon(zone.boundary), item.footprint):
        raise ValueError(f"{item.label}의 밑면 전체를 {zone.id} 안에 놓거나 설치 기준면을 변경하세요")
    return support_height(zone, item.footprint) + item.mount_offset_m


@dataclass(frozen=True)
class DoorFrame:
    """문이 놓인 구간과 공간 바깥쪽을 향하는 단위 법선."""

    start: Point
    end: Point
    normal: Point

    @property
    def midpoint(self) -> Point:
        return ((self.start[0] + self.end[0]) / 2, (self.start[1] + self.end[1]) / 2)

    def strip(self, near: float, far: float) -> Polygon:
        """문 폭만큼의 띠를 법선 방향 near에서 far까지 만듭니다."""
        (ax, ay), (bx, by), (nx, ny) = self.start, self.end, self.normal
        return Polygon(
            [
                (ax + nx * near, ay + ny * near),
                (bx + nx * near, by + ny * near),
                (bx + nx * far, by + ny * far),
                (ax + nx * far, ay + ny * far),
            ]
        )

    def closed_panel(self, opening: Opening) -> ClosedDoorPanel:
        return ClosedDoorPanel(opening_id=opening.id, start=self.start, end=self.end,
                               height_m=opening.height_m, base_m=opening.sill_m or 0.0,
                               leaves=max(1, opening.swing.leaves) if opening.swing else 1)


def structural_walls(floor: Floor, polygons: dict[str, Polygon], thickness: float) -> dict[str, BaseGeometry]:
    """Assign each wall to one room, including partitions on a shared survey line."""
    rooms = sorted((s for s in floor.spaces if not s.is_outdoor), key=lambda s: -s.ceiling_m)
    footprints = [polygons[s.id] for s in rooms]
    enclosed = unary_union(footprints)
    neighbors = STRtree(footprints)
    claimed = Polygon()
    result = {}
    for i, (room, footprint) in enumerate(zip(rooms, footprints, strict=True)):
        strips = [footprint.buffer(thickness, join_style="mitre").difference(enclosed)]
        for j in neighbors.query(footprint, predicate="touches"):
            if j > i:
                shared = footprint.boundary.intersection(footprints[j].boundary)
                if shared.length:
                    strips.append(shared.buffer(thickness / 2, cap_style="flat", join_style="mitre"))
        band = unary_union(strips).difference(claimed)
        result[room.id] = band
        claimed = claimed.union(band)
    return result


def door_frame(boundary: list[Point], opening: Opening) -> DoorFrame | None:
    """경계 변 위의 문 위치를 계산합니다. 변을 벗어나면 None을 돌려줍니다."""
    if not 0 <= opening.edge_index < len(boundary):
        return None
    a = boundary[opening.edge_index]
    b = boundary[(opening.edge_index + 1) % len(boundary)]
    length = math.dist(a, b)
    if length == 0 or opening.offset_m < 0 or opening.offset_m + opening.width_m > length + 1e-9:
        return None
    ux, uy = (b[0] - a[0]) / length, (b[1] - a[1]) / length
    start = (a[0] + ux * opening.offset_m, a[1] + uy * opening.offset_m)
    end = (start[0] + ux * opening.width_m, start[1] + uy * opening.width_m)
    return DoorFrame(start=start, end=end, normal=(uy, -ux))


def queue_positions(spec: QueueSpec) -> list[Point]:
    """대기열 경로를 간격대로 나눈 대기 위치. 인덱스 0이 맨 앞입니다."""
    line = LineString(spec.path)
    count = int(line.length // spec.spacing_m) + 1
    return [(p.x, p.y) for p in (line.interpolate(i * spec.spacing_m) for i in range(count))]


def service_spots(service: ServersService | BatchService, footprint: Polygon) -> list[Point]:
    """시설 앞면을 따라 서비스 받는 위치를 나란히 배치합니다."""
    count = service.units if isinstance(service, ServersService) else service.units * service.capacity_per_unit
    ax, ay = service.access_point
    nearest = footprint.exterior.interpolate(footprint.exterior.project(ShapelyPoint(ax, ay)))
    nx, ny = ax - nearest.x, ay - nearest.y
    norm = math.hypot(nx, ny) or 1.0
    tx, ty = -ny / norm, nx / norm
    return [
        (ax + tx * (i - (count - 1) / 2) * SERVICE_SPOT_SPACING_M, ay + ty * (i - (count - 1) / 2) * SERVICE_SPOT_SPACING_M)
        for i in range(count)
    ]


def hex_slots(service: OpenService, clear: Polygon, front: Polygon) -> list[Point]:
    """목표 밀도의 육각 격자 위치를 시설에 가까운 앞쪽부터 정렬해 돌려줍니다."""
    area = Polygon(service.area)
    spacing = math.sqrt(2 / (math.sqrt(3) * service.density_target_pm2))
    minx, miny, maxx, maxy = area.bounds
    points: list[Point] = []
    row = 0
    y = miny + spacing / 2
    while y <= maxy:
        x = minx + spacing / 2 + (spacing / 2 if row % 2 else 0)
        while x <= maxx:
            p = ShapelyPoint(x, y)
            if area.contains(p) and clear.contains(p):
                points.append((x, y))
            x += spacing
        y += spacing * math.sqrt(3) / 2
        row += 1
    return sorted(points, key=lambda q: (front.distance(ShapelyPoint(q)), q))
