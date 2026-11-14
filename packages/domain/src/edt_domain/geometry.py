"""문서의 도형을 Shapely 도형과 위치 목록으로 바꾸는 순수 함수."""

from __future__ import annotations

import math
from dataclasses import dataclass

from shapely.affinity import rotate
from shapely.geometry import LineString, Polygon, box
from shapely.geometry import Point as ShapelyPoint

from .schema import (
    BatchService,
    CircleFootprint,
    Footprint,
    Opening,
    OpenService,
    Point,
    PolygonFootprint,
    QueueSpec,
    RectFootprint,
    ServersService,
)

SERVICE_SPOT_SPACING_M = 0.7


def footprint_polygon(fp: Footprint) -> Polygon:
    match fp:
        case RectFootprint(center=(cx, cy), size=(w, d), rotation_deg=angle):
            return rotate(box(cx - w / 2, cy - d / 2, cx + w / 2, cy + d / 2), angle, origin=(cx, cy))
        case CircleFootprint(center=center, radius_m=r):
            return ShapelyPoint(center).buffer(r)
        case PolygonFootprint(points=points):
            return Polygon(points)
    raise TypeError(f"알 수 없는 footprint: {fp!r}")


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
