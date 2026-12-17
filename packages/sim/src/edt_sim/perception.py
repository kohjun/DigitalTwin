"""시야 격자: 각 위치에서 어떤 시설이 보이는지 미리 계산합니다(docs/05 B3).

배치가 정해진 뒤 한 번만 계산하고, 매 틱에는 참가자가 있는 칸의 목록만 읽습니다.
- 시야 공간은 실 경계 안입니다. 벽이나 실 사이 경계를 넘는 시선은 막힙니다.
- 눈높이 이상인 시설물(높은 부스 벽 등)과 기둥, 고정 시설이 시선을 가립니다. 대상 자신은 빼고 봅니다.
- 시선은 칸 중심에서 대상 외곽선의 가장 가까운 점까지입니다.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
import shapely
from edt_domain.geometry import footprint_polygon, installation_base
from edt_domain.schema import LayoutDoc, VenueGeometry
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import nearest_points, unary_union

CELL_M = 1.0
END_GAP_M = 0.05


@dataclass(frozen=True)
class Seen:
    station_id: str
    ux: float
    uy: float
    distance_m: float


class VisibilityIndex:
    def __init__(
        self,
        venue: VenueGeometry,
        layout: LayoutDoc,
        walkable: Polygon,
        targets: list[str],
        range_m: float,
        eye_height_m: float,
        cell_m: float = CELL_M,
    ):
        floor = venue.floors[0]
        self.cell_m = cell_m
        hall = unary_union([Polygon(s.boundary) for s in floor.spaces]).buffer(0.01)
        shapes = {o.id: footprint_polygon(o.footprint) for o in layout.objects}
        blockers: list[Polygon] = [footprint_polygon(c.footprint) for c in floor.columns]
        owners: list[str | None] = [None] * len(blockers)
        for item in floor.fixed_objects:
            if item.height_m >= eye_height_m:
                blockers.append(footprint_polygon(item.footprint))
                owners.append(None)
        for item in layout.objects:
            base = installation_base(floor, item)
            if base <= eye_height_m <= base + item.height_m:
                blockers.append(shapes[item.id])
                owners.append(item.id)
        tree = shapely.STRtree(blockers) if blockers else None

        x0, y0, x1, y1 = walkable.bounds
        xs = np.arange(math.floor(x0), math.ceil(x1), cell_m) + cell_m / 2
        ys = np.arange(math.floor(y0), math.ceil(y1), cell_m) + cell_m / 2
        grid = [(float(x), float(y)) for x in xs for y in ys]
        inside = shapely.contains_xy(walkable, [p[0] for p in grid], [p[1] for p in grid])
        cells = [p for p, ok in zip(grid, inside, strict=True) if ok]

        lines, meta = [], []
        for cell in cells:
            origin = Point(cell)
            for sid in targets:
                shape = shapes.get(sid)
                if shape is None:
                    continue
                distance = origin.distance(shape)
                if distance > range_m or distance <= 0:
                    continue
                end = nearest_points(origin, shape)[1]
                dx, dy = end.x - cell[0], end.y - cell[1]
                length = math.hypot(dx, dy)
                trimmed = (cell[0] + dx * (1 - END_GAP_M / length), cell[1] + dy * (1 - END_GAP_M / length))
                lines.append(LineString([cell, trimmed]))
                meta.append((cell, sid, dx / length, dy / length, length))

        visible = np.ones(len(lines), dtype=bool)
        if lines:
            visible &= shapely.covers(hall, lines)
            if tree is not None:
                line_idx, blocker_idx = tree.query(lines, predicate="intersects")
                for li, bi in zip(line_idx, blocker_idx, strict=True):
                    if owners[bi] != meta[li][1]:
                        visible[li] = False

        self.cells: dict[tuple[int, int], list[Seen]] = {}
        for ok, (cell, sid, ux, uy, length) in zip(visible, meta, strict=True):
            if ok:
                self.cells.setdefault(self.key(cell), []).append(Seen(sid, ux, uy, round(length, 2)))

    def key(self, point: tuple[float, float]) -> tuple[int, int]:
        return (math.floor(point[0] / self.cell_m), math.floor(point[1] / self.cell_m))

    def seen_from(self, point: tuple[float, float]) -> list[Seen]:
        return self.cells.get(self.key(point), [])

    def visible_cells(self, station_id: str) -> int:
        """이 시설이 보이는 칸 수. 위치별 노출 잠재력을 비교할 때 씁니다."""
        return sum(1 for seen in self.cells.values() for s in seen if s.station_id == station_id)
