"""Editable place sketches. Coordinates identify a place, never the shape or scale of its interior."""

import math
from typing import Literal

from edt_domain.schema import (
    AislePath,
    CircleFootprint,
    Floor,
    LayoutDoc,
    LayoutObject,
    Opening,
    RectFootprint,
    Space,
    TourStop,
    VenueGeometry,
)
from pydantic import BaseModel, ConfigDict, Field, model_validator

Category = Literal["cafe", "restaurant", "party", "hall", "studio", "outdoor", "reading"]
DecorPreset = Literal["pendant_lamp", "framed_art", "linen_curtain", "wall_sconce", "woven_rug"]
_LABELS = {
    "cafe": "카페", "restaurant": "음식점", "party": "파티룸",
    "hall": "연회장", "studio": "스튜디오", "outdoor": "야외 공간", "reading": "열람 공간",
}
_LINE = r"^[^\x00-\x1f\x7f]*$"


class PlaceDraft(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True, allow_inf_nan=False)

    name: str = Field(min_length=1, max_length=200, pattern=_LINE)
    address: str = Field(default="", max_length=300, pattern=_LINE)
    category: Category
    width_m: float = Field(ge=4, le=80)
    depth_m: float = Field(ge=4, le=80)
    floor_label: str = Field(default="", max_length=40, pattern=_LINE)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    source_label: str = Field(default="", max_length=100, pattern=_LINE)

    @model_validator(mode="after")
    def coordinate_pair(self):
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("위도와 경도를 함께 입력하세요")
        return self

    @property
    def venue_type(self) -> str:
        return _LABELS[self.category]

    def generate(self) -> tuple[VenueGeometry, LayoutDoc]:
        w, d = self.width_m, self.depth_m
        outdoor = self.category == "outdoor"
        height = 0 if outdoor else 4.2 if self.category == "hall" else 3
        space = Space(id="main", name=self.name, kind="outdoor" if outdoor else "hall",
                      boundary=[(0, 0), (w, 0), (w, d), (0, d)], ceiling_m=height,
                      clear_height_m=height, source="estimated")
        door = Opening(id="entrance", space_id=space.id, kind="door", edge_index=0,
                       offset_m=w / 2 - .75, width_m=1.5, height_m=2.2, passable=True,
                       connects_to="outside", roles=["main_entrance", "exit"], source="estimated")
        floor = Floor(id="ground", name=self.floor_label or ("야외" if outdoor else "지상층"),
                      elevation_m=0, spaces=[space], openings=[door])
        geometry = VenueGeometry(schema_version="1.0", units="m", floors=[floor],
                                 origin_note="가상 배치의 남서쪽 모서리 · 치수와 출입구는 추정값")
        items, end_y = _furnish(self.category, w, d)
        start = (w / 2, 1.0)
        return geometry, LayoutDoc(
            schema_version="1.0", objects=items,
            tour=[TourStop(label="입구에서 보기", pos=start, heading_deg=90, pitch_deg=-10)],
            aisle_paths=[AislePath(id="main_aisle", label="입구에서 중앙 통로",
                                   points=[start, (w / 2, end_y)])],
        )


def _furnish(category: Category, w: float, d: float) -> tuple[list[LayoutObject], float]:
    """Keep a straight central aisle. Cap repeated sets even on very large sites."""
    items: list[LayoutObject] = []

    def add(preset, label, x, y, size, height, rotation=0, seats=0, kind="prop"):
        center = (round(x, 3), round(y, 3))
        if isinstance(size, tuple):
            fp = RectFootprint(shape="rect", center=center, size=size, rotation_deg=rotation)
        else:
            fp = CircleFootprint(shape="circle", center=center, radius_m=size / 2)
        items.append(LayoutObject(id=f"{preset}_{len(items) + 1}", type=kind, label=label, footprint=fp,
                                  height_m=height, seat_count=seats, model_preset=preset))

    if category == "outdoor":
        stalls = min(8, max(1, int(w / 3.8)))
        for n in range(stalls):
            add("market_stall", f"마켓 가판대 {n + 1}", w * (n + .5) / stalls, d - .9,
                (2.4, 1.38), 2.55, kind="booth")
        for x, angle in [(.6, 90), (w - .6, 270)]:
            add("terrace_bench", "휴식 벤치", x, (d - 1.6) / 2, (1.65, .57), .8, angle, 3, "chair_row")
        return items, d - 2.35

    if category == "studio":
        add("sofa_3seat", "촬영 소파", w / 2, d - .6, (1.8, .78), .78, seats=3, kind="chair_row")
        add("table_party", "소품 작업대", .6, (d - 1.2) / 2, (1.6, .8), .75, 90, kind="table")
        for x in ((.46, w - .46) if d >= 5.5 else (w - .46,)):
            add("plant_tall", "배경 화분", x, d - .5, (.55, .55), 1.55)
        return items, d - 1.8

    # A wider café can keep the queue in the centre, with extra two-tops along the walls.
    cafe_wings = category == "cafe" and w >= 10 and d >= 8
    # Leave a service bay behind the tables when there is room for one.
    if d >= 6 and category in ("party", "cafe"):
        if category == "party":
            add("dj_booth", "DJ 콘솔", w / 2, d - .65, (2.2, .8), .95, kind="booth")
        else:
            add("bar_counter_oak", "주문 카운터", w / 2, d - (1.65 if cafe_wings else .65),
                (.8, 2.6), 1.05, 90)
            if cafe_wings:
                for x in (w / 2 - 2.5, w / 2 + 2.5):
                    add("plant_tall", "카운터 옆 화분", x, d - .45, (.5, .5), 1.35)
        d -= 2

    if category == "party":
        count = min(5, int(d / 4))
        for n in range(count):
            y = d * (n + .5) / count
            for x, angle in [(.62, 90), (w - .62, 270)]:
                add("sofa_3seat", "라운지 소파", x, y + .48, (1.8, .78), .78, angle, 3, "chair_row")
                add("table_high_round", "스탠딩 테이블", x, y - 1.1, .7, 1.08, kind="table")
        return items, d - .65

    # A six-chair round occupies about 2.8 × 2.7 m. Small rooms get two-seat tables.
    banquet = category == "hall" and w >= 10 and d >= 5.6
    four = category == "restaurant" and w >= 5.8 and d >= 4.5
    group_width = 2.8 if banquet else 1.6 if four else .86
    # Round tables need an extra aisle behind the wall-side chairs.
    row_step = 4.3 if banquet else 3.3
    side = (w - 1.6) / 2
    column_step = 2.1 if category == "cafe" else group_width + 1.4
    columns = min(3, max(1, int(side / column_step)))
    for col in range(columns):
        x = side * (col + .5) / columns + (.65 if banquet else 0)
        row_depth = d + 2 if cafe_wings and col == 0 else d
        rows = min(12 // columns, max(1, int((row_depth - 1.3) / row_step)))
        for cx in (x, w - x):
            for row in range(rows):
                # In a shallow room reserve the full cross aisle on the entry side.
                cy = max(2.25, .65 + (row_depth - 1.3) * (row + .5) / rows)
                if category == "hall":
                    add("banquet_round", "연회 원탁", cx, cy, 1.8 if banquet else .86, .75, kind="table")
                    for k in range(6 if banquet else 2):
                        angle = k * 60 + 30 if banquet else k * 180 + 90
                        radius = 1.22 if banquet else .75
                        add("banquet_chair", "연회 의자", cx + radius * math.cos(math.radians(angle)),
                            cy + radius * math.sin(math.radians(angle)), (.46, .5), .88,
                            angle - 90, 1, "chair_row")
                else:
                    add("table_party", {"restaurant": "식탁", "reading": "열람 테이블"}.get(category, "카페 테이블"),
                        cx, cy, (group_width, .8 if four else .68), .75, kind="table")
                    for dx in (-.4, .4) if four else (0,):
                        for sign, angle in ((-1, 180), (1, 0)):
                            add("banquet_chair" if category == "reading" else "chair_wood",
                                "열람 의자" if category == "reading" else "우드 체어", cx + dx, cy + sign * (.72 if four else .66),
                                (.46, .48), .82, angle, 1, "chair_row")
    return items, d - .65
