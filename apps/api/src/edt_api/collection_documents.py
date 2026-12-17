"""One-floor, self-contained collection documents. Never publish a team's editor document."""

import math
import re

from edt_domain.schema import (
    CircleFootprint,
    Column,
    DoorState,
    FixedObject,
    Floor,
    FloorZone,
    LayoutAppearance,
    LayoutDoc,
    LayoutObject,
    NoGoZone,
    Opening,
    OverheadObstruction,
    Space,
    VenueGeometry,
)

from .design_examples import entrance, footprint, ground_floor, space
from .event_models import Layout, LayoutRevision
from .models import Venue, VenueVersion

# Only built-in shapes may cross the project boundary. A private or unrecognised
# asset becomes a plain shape of the same size, preserving seats and walkability.
_NAMES = {
    "chair_wood": "목재 의자", "banquet_chair": "연회 의자", "chair_row": "의자열",
    "bar_stool": "바 의자", "armchair": "암체어", "sofa_3seat": "소파", "terrace_bench": "벤치",
    "table_party": "식탁", "table_round": "원형 테이블", "table_high_round": "스탠딩 테이블",
    "table_buffet": "뷔페 테이블", "banquet_round": "연회 원탁", "table_billiard": "당구대",
    "table_poker": "게임 테이블", "bar_counter_oak": "카운터", "bookcase": "서가",
    "plant_indoor": "관엽 화분", "plant_tall": "키 큰 화분", "pendant_lamp": "펜던트 조명",
    "flush_light": "천장 직부등", "cove_light": "간접 조명",
    "floor_lamp": "스탠드", "wall_sconce": "벽 조명", "framed_art": "액자",
    "linen_curtain": "커튼", "woven_rug": "러그", "partition_wall": "칸막이",
    "screen": "스크린", "speaker": "스피커", "booth": "부스", "stage": "무대",
    "photo_zone": "포토존", "reception": "접수대", "dj_booth": "DJ 부스", "signage": "안내판",
    "platform_bed": "침대", "beanbag": "빈백", "round_plinth": "전시대", "arcade_machine": "게임기",
    "gate": "게이트", "queue_area": "대기 공간", "rest_area": "휴식 공간", "hq": "운영 부스",
    "market_stall": "가판대", "trail_map": "안내도", "portable_hoop": "농구대",
    "practice_court": "연습 코트", "portable_scoreboard": "점수판",
}
_TYPES = {"table", "chair_row", "booth", "photo_zone", "stage", "screen", "food",
          "reception", "gate", "queue_area", "rest_area", "hq", "signage"}
_CATEGORIES = {"cafe": "cafe", "party": "party_room", "banquet": "hall"}


def _public_item(item: LayoutObject, index: int, zones: dict[str, str]) -> LayoutObject:
    preset = item.model_preset if item.model_preset in _NAMES else None
    label = _NAMES.get(preset, "좌석" if item.seat_count else "물품")
    return LayoutObject(
        id=f"item_{index}", label=f"{label} {index}", type=item.type if item.type in _TYPES else "prop",
        model_preset=preset, color=item.color if re.fullmatch(r"#[\da-fA-F]{6}", item.color or "", re.ASCII) else None,
        furniture_design=item.furniture_design,
        footprint=item.footprint.model_copy(deep=True), height_m=item.height_m, mount_offset_m=item.mount_offset_m,
        support_zone_id=zones.get(item.support_zone_id), seat_count=item.seat_count,
        seat_access_edge=item.seat_access_edge, blocks_walking=item.blocks_walking,
    )


def snapshot(geometry: VenueGeometry, doc: LayoutDoc) -> tuple[VenueGeometry, LayoutDoc, dict[str, str]]:
    """Return only public geometry/layout and a separate, private lookup for review."""
    try:
        floor = geometry.on_floor(doc.floor_id).floors[0]
    except ValueError:
        raise ValueError("공개할 층을 찾을 수 없습니다.") from None
    if not floor.spaces:
        raise ValueError("공개할 층에 공간이 없습니다.")
    rooms = {room.id: f"room_{i}" for i, room in enumerate(floor.spaces, 1)}
    zones = {zone.id: f"surface_{i}" for i, zone in enumerate(floor.floor_zones, 1)}
    doors = {door.id: f"opening_{i}" for i, door in enumerate(floor.openings, 1)}
    openings = []
    for door in floor.openings:
        if door.space_id not in rooms or (door.connects_to not in (None, "outside") and door.connects_to not in rooms):
            raise ValueError("연결할 공간을 확인할 수 없는 문이나 창이 있습니다.")
        openings.append(Opening(
            id=doors[door.id], kind=door.kind, space_id=rooms[door.space_id],
            connects_to=rooms.get(door.connects_to, door.connects_to), edge_index=door.edge_index,
            offset_m=door.offset_m, width_m=door.width_m, height_m=door.height_m, sill_m=door.sill_m,
            roles=door.roles, passable=door.passable, swing=door.swing, source=door.source,
            photo_candidate=door.photo_candidate,
        ))
    # Build new documents rather than scrubbing arbitrary metadata after serialization.
    public = Floor(
        id="floor_1", name="공개 층", elevation_m=0, openings=openings,
        spaces=[Space(id=rooms[s.id], name=f"공간 {i}", kind="outdoor" if s.is_outdoor else "hall",
                      boundary=s.boundary, ceiling_m=s.ceiling_m, clear_height_m=s.clear_height_m, source=s.source)
                for i, s in enumerate(floor.spaces, 1)],
        columns=[Column(id=f"column_{i}", footprint=c.footprint.model_copy(deep=True), source=c.source)
                 for i, c in enumerate(floor.columns, 1)],
        fixed_objects=[FixedObject(id=f"fixed_{i}", kind="고정물", footprint=o.footprint.model_copy(deep=True),
                                   height_m=o.height_m, mobility=o.mobility, source=o.source)
                       for i, o in enumerate(floor.fixed_objects, 1)],
        floor_zones=[FloorZone(id=zones[z.id], kind="바닥", boundary=z.boundary, level_m=z.level_m,
                               slope=z.slope, walkable=z.walkable, source=z.source)
                     for z in floor.floor_zones],
        overhead_obstructions=[OverheadObstruction(id=f"overhead_{i}", kind="천장 구조물",
                                                   footprint=o.footprint.model_copy(deep=True),
                                                   bottom_m=o.bottom_m, source=o.source)
                               for i, o in enumerate(floor.overhead_obstructions, 1)],
        no_go_zones=[NoGoZone(id=f"restricted_{i}", boundary=z.boundary, reason="출입 제한")
                     for i, z in enumerate(floor.no_go_zones, 1)],
    )
    clean_geometry = VenueGeometry(schema_version="1.0", units="m", origin_note="공개 배치", floors=[public])
    clean_doc = LayoutDoc(
        schema_version="1.0", floor_id=public.id, min_aisle_m=doc.min_aisle_m, appearance=doc.appearance,
        room_interiors={rooms[key]: style for key, style in doc.room_interiors.items() if key in rooms},
        objects=[_public_item(obj, i, zones) for i, obj in enumerate(doc.objects, 1)],
        door_states=[DoorState(opening_id=doors[d.opening_id], passable=d.passable, use=d.use)
                     for d in doc.door_states if d.opening_id in doors],
    )
    private_ids = {obj.id: src.id for obj, src in zip(clean_doc.objects, doc.objects, strict=True)}
    return clean_geometry, clean_doc, private_ids


def new_copy(title: str, category: str, geometry: VenueGeometry, doc: LayoutDoc) -> tuple[Venue, VenueVersion, Layout]:
    """Start a private, editable draft. A copied drawing never inherits approval or survey status."""
    venue = Venue(name=title, venue_type=_CATEGORIES.get(category, "other"), floor_count=1)
    version = VenueVersion(number=1, geometry=geometry.model_dump(mode="json"), editor={})
    venue.versions.append(version)
    layout = Layout(venue_version=version, name="배치안 A")
    layout.revisions.append(LayoutRevision(number=0, doc=doc.model_dump(mode="json"),
                                            commands=[], actor={"kind": "user"}))
    return venue, version, layout


def _room(width, depth, height, entry_x):
    room = space("room_1", "메인 홀", "hall", 0, 0, width, depth, height)
    openings = [entrance(room.id, 1.6, entry_x - .8)]
    for index in range(3):
        openings.append(Opening(id=f"window_{index}", kind="window", space_id=room.id, edge_index=3,
                                offset_m=.45 + index * depth / 3, width_m=depth / 3 - .9,
                                height_m=2.05, sill_m=.65, passable=False, source="drawing"))
    return ground_floor([room], openings)


def _item(preset, x, y, width, depth, height, color, *, seats=0, angle=0, offset=0):
    if preset in {"table_round", "banquet_round"}:
        shape = CircleFootprint(shape="circle", center=(x, y), radius_m=width / 2)
    else:
        shape = footprint(x, y, width, depth, angle)
    kind = "table" if preset.startswith("table_") or preset == "banquet_round" else "prop"
    if seats:
        kind = "chair_row"
    elif preset in _TYPES:
        kind = preset
    return LayoutObject(id=preset, type=kind, label=_NAMES[preset], footprint=shape, height_m=height,
                        blocks_walking=offset == 0, mount_offset_m=offset, color=color,
                        seat_count=seats, model_preset=preset)


def _layout(items, color, finish, light):
    appearance = LayoutAppearance(wall_color="#fffaf1", floor_color=color, floor_finish=finish, light=light,
                                  exposure=1., saturation=.94, contrast=1.)
    objects = [item.model_copy(update={"id": f"item_{i}", "label": f"{item.label} {i}"})
               for i, item in enumerate(items, 1)]
    return LayoutDoc(schema_version="1.0", appearance=appearance, objects=objects)


def _cafe():
    items = []
    for x in (1.55, 4.65, 7.0):
        for y in (2.1, 5.9):
            items.append(_item("table_round", x, y, .86, .86, .74, "#ba865d"))
            for delta, angle in ((-.78, 180), (.78, 0)):
                items.append(_item("chair_wood", x, y + delta, .46, .48, .82, "#89977d", seats=1, angle=angle))
            items.append(_item("pendant_lamp", x, y, .38, .38, .94, "#e8c692", offset=2.25))
    items.extend([
        _item("bar_counter_oak", 9.25, 4, 3.6, .76, 1.05, "#956746", angle=270),
        _item("bookcase", 9.6, 6.98, 1.6, .42, 2.2, "#966f54", angle=270),
        _item("plant_indoor", 9.3, .7, .58, .58, 1.6, "#708060"),
        _item("plant_indoor", .55, 4, .6, .6, 1.6, "#708060"),
    ])
    return _room(10, 8, 3.2, 3.1), _layout(items, "#ecd8bd", "oak", "day")


def _party():
    items = []
    for x in (3.15, 5.05):
        items.append(_item("table_party", x, 4.35, 1.84, .84, .75, "#bc845b"))
        for y, angle in ((3.55, 180), (5.15, 0)):
            for dx in (-.45, .45):
                items.append(_item("chair_wood", x + dx, y, .46, .48, .82, "#ac7058", seats=1, angle=angle))
    items.extend([
        _item("sofa_3seat", 9.42, 7.25, 2.56, .92, .84, "#cbaa8b", seats=3),
        _item("sofa_3seat", 9.42, 3.65, 2.56, .92, .84, "#cbaa8b", seats=3, angle=180),
        _item("table_round", 9.42, 5.45, .98, .98, .46, "#95664b"),
        _item("bar_counter_oak", .63, 4.35, 3.25, .78, 1.05, "#976c54", angle=90),
        _item("photo_zone", 4.1, 8.1, 3.35, 1.05, 2.2, "#dfbea2"),
        _item("screen", 4.1, .4, 2.5, .38, 1.95, "#685b52", angle=180),
        _item("plant_tall", 1.1, 7.84, .6, .6, 1.7, "#748360"),
        _item("plant_tall", 11.4, 8.35, .6, .6, 1.7, "#748360"),
        _item("floor_lamp", 11.42, 5.45, .44, .44, 1.8, "#d9ad78"),
    ])
    return _room(12, 9, 3.4, 7.1), _layout(items, "#e7d9c8", "oak", "warm")


def _banquet():
    items = []
    for x in (3.4, 9, 14.6):
        for y in (3.45, 8.32):
            items.append(_item("banquet_round", x, y, 1.8, 1.8, .75, "#f2e6d0"))
            for n in range(6):
                angle = n * 60 + 30
                cx = round(x + 1.27 * math.cos(math.radians(angle)), 3)
                cy = round(y + 1.27 * math.sin(math.radians(angle)), 3)
                items.append(_item("banquet_chair", cx, cy, .46, .5, .88, "#bda57d", seats=1, angle=angle - 90))
    items.append(_item("stage", 9, 11.94, 6, 1.68, .42, "#966949"))
    for x in (2.7, 15.3):
        items.append(_item("table_buffet", x, 12, 2.65, .82, .83, "#ead6b6"))
    for x in (5.32, 12.68):
        items.append(_item("speaker", x, 11.76, .46, .46, 1.6, "#51453e"))
    for x in (.76, 17.24):
        items.append(_item("plant_tall", x, 1.1, .68, .68, 1.8, "#788566"))
    return _room(18, 13, 4.8, 6.25), _layout(items, "#ede4d6", "stone", "warm")


EXAMPLES: dict[str, tuple[VenueGeometry, LayoutDoc]] = {
    "cafe": _cafe(), "party": _party(), "banquet": _banquet(),
}
