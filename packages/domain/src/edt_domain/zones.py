"""혼잡도를 보는 구역. 배치안에 구역이 없으면 공간(홀, 로비 등)을 구역으로 씁니다."""

from __future__ import annotations

from dataclasses import dataclass

from shapely.geometry import Polygon
from shapely.geometry.base import BaseGeometry

from .schema import LayoutDoc, VenueGeometry

# 이 밀도 이상인 시간을 혼잡 시간으로 셉니다 (재생 화면의 "혼잡" 단계 시작값).
CROWDED_PM2 = 1.0
MIN_ZONE_AREA_M2 = 0.5


@dataclass(frozen=True)
class ResolvedZone:
    id: str
    label: str
    polygon: Polygon
    # 사람이 실제로 설 수 있는 면적입니다. 밀도의 분모입니다.
    area_m2: float
    from_space: bool


def resolve_zones(venue: VenueGeometry, layout: LayoutDoc, walkable: BaseGeometry) -> list[ResolvedZone]:
    if layout.zones:
        sources = [(z.id, z.label, Polygon(z.polygon), False) for z in layout.zones]
    else:
        sources = [(s.id, s.name, Polygon(s.boundary), True) for s in venue.floors[0].spaces]
    zones = []
    for zone_id, label, polygon, from_space in sources:
        area = polygon.intersection(walkable).area
        if area >= MIN_ZONE_AREA_M2:
            zones.append(ResolvedZone(zone_id, label, polygon, round(area, 2), from_space))
    return zones
