"""Stateless, all-or-nothing edits of a reconstructed place, in floor metres."""
import math
from typing import Literal

import shapely
from edt_domain.commands import (
    AddObject,
    CommandError,
    DeleteObject,
    MoveObject,
    RotateObject,
    apply_commands,
)
from edt_domain.geometry import door_frame, footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.schema import (
    BrightnessPercent,
    ColorTemperature,
    FurnitureDesign,
    LayoutObject,
    RectFootprint,
    RoomFinishes,
)
from edt_domain.seat_access import WALKER_RADIUS_M
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

from .place_reconstruction import Snapshot
from .place_scene import _PROPS
from .place_shell import furniture_area

Kind = Literal["chair", "table", "sofa", "plant", "bench", "bed", "bookcase", "tv"]
InteriorStyle = Literal["natural", "modern", "lounge", "gallery", "none"]
_KINDS = {spec[0]: kind for kind, spec in _PROPS.items()} | {
    "banquet_round": "table", "table_high_round": "table", "table_round": "table", "banquet_chair": "chair",
    "plant_indoor": "plant",
}


class DraftAction(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True, allow_inf_nan=False)

    op: Literal["add", "move", "rotate", "remove", "arrange", "alternative", "style", "lighting", "customize"]
    space_id: str | None = Field(default=None, min_length=1, max_length=200)
    interior_style: InteriorStyle | None = None
    brightness_pct: BrightnessPercent | None = None
    temperature_k: ColorTemperature | None = None
    finishes: RoomFinishes | None = None
    furniture: dict[str, FurnitureDesign] | None = Field(default=None, max_length=256)
    kind: Kind | None = None
    object_id: str | None = Field(default=None, min_length=1, max_length=100)
    count: int = Field(default=1, ge=1, le=24)
    dx_m: float = Field(default=0, ge=-80, le=80)
    dy_m: float = Field(default=0, ge=-80, le=80)
    rotation_deg: float = Field(default=90, ge=-360, le=360)
    style: Literal["open", "social", "rows"] = "open"


def object_kind(obj: LayoutObject) -> str | None:
    if (not obj.blocks_walking or obj.service or obj.support_zone_id or obj.mount_offset_m
            or obj.model_asset_id or obj.footprint.shape == "polygon"):
        return None
    return _KINDS.get(obj.model_preset)


def _floor_area(snapshot):
    floor, doc = snapshot.geometry.floors[0], snapshot.doc
    rooms = {s.id: s.boundary for s in floor.spaces}
    avoid = [footprint_polygon(o.footprint).buffer(.05) for o in [*floor.fixed_objects, *floor.columns]]
    avoid.extend(Polygon(zone.boundary) for zone in floor.no_go_zones)
    avoid.extend(LineString(path.points).buffer(doc.min_aisle_m / 2 + .01) for path in doc.aisle_paths)
    avoid.extend(Point(stop.pos).buffer(WALKER_RADIUS_M) for stop in doc.tour)
    for door in floor.openings:
        if door.kind == "door" and (frame := door_frame(rooms[door.space_id], door)):
            avoid.append(frame.strip(-1.05, .05).buffer(.05))
    return furniture_area(floor).difference(unary_union(avoid))


def _occupied(objects):
    return unary_union([footprint_polygon(o.footprint) for o in objects if o.blocks_walking])


def _axis(a, b):
    # Cover both extremes even when the site is smaller than the normal grid step.
    if a > b:
        return []
    n = min(40, max(1, math.ceil((b - a) / .25)))
    return [round(a + i * (b - a) / n, 4) for i in range(n + 1)]


def _spot(area, size, score, margin):
    """Rank a bounded grid, skipping holes, walls and other furniture."""
    if area.is_empty:
        return None
    x0, y0, x1, y1 = area.bounds
    w, d = size[0] / 2, size[1] / 2
    xs, ys = _axis(x0+w+margin, x1-w-margin), _axis(y0+d+margin, y1-d-margin)
    shapely.prepare(area)
    for x, y in sorted(((x, y) for x in xs for y in ys), key=score):
        if area.covers(box(x-w, y-d, x+w, y+d)):
            return x, y
    return None


def _chair_at_table(objects, area, size):
    """Use free table edges first, facing the tabletop and allowing access behind the chair."""
    w, d = size
    for obj in reversed(objects):
        if object_kind(obj) != "table":
            continue
        x, y = obj.footprint.center
        left, bottom, right, top = footprint_polygon(obj.footprint).bounds
        for dx, dy, angle in ((0, 1, 0), (0, -1, 180), (1, 0, 270), (-1, 0, 90)):
            cx = x + dx * ((right - left + d) / 2 + .1)
            cy = y + dy * ((top - bottom + d) / 2 + .1)
            sx, sy = (d/2, w/2) if dx else (w/2, d/2)
            reach = Point(cx + dx * (d/2 + .37), cy + dy * (d/2 + .37))
            if area.covers(box(cx-sx, cy-sy, cx+sx, cy+sy)) and area.covers(reach.buffer(.35)):
                return (cx, cy), angle


def _add(snapshot, action, free):
    kind = action.kind
    if not kind or action.object_id:
        raise HTTPException(422, "추가할 가구 종류를 지정해 주세요.")
    preset, label, group, w, d, height, seats = _PROPS[kind]
    if kind == "plant" and snapshot.place.category != "outdoor":
        preset = "plant_indoor"
    items = list(snapshot.doc.objects)
    ids = {o.id for o in items}
    occupied = _occupied(items)
    mx, my = snapshot.place.width_m / 2, snapshot.place.depth_m / 2
    target = (mx * .5, my * 1.3) if kind in ("table", "chair", "bed") else (mx, 2 * my)
    index = 0
    for _ in range(action.count):
        chair = None
        if kind == "chair":
            chair = _chair_at_table(items, free.difference(occupied.buffer(.05)), (w, d))
        if chair:
            center, angle = chair
        else:
            for gap in (.75, .3, .05):
                room = free.difference(occupied.buffer(gap))
                for angle, size in [(0, (w, d)), (90, (d, w))]:
                    center = _spot(room, size, lambda p: math.dist(p, target), min(.35, gap))
                    if center:
                        break
                if center:
                    break
            if not center:
                raise HTTPException(422, f"{label} {action.count}개를 놓을 자리가 부족해요. 수량을 줄여 주세요.")
        index += 1
        while (ident := f"agent_{kind}_{index}") in ids:
            index += 1
        ids.add(ident)
        fp = RectFootprint(shape="rect", center=center, size=(w, d), rotation_deg=angle)
        item = LayoutObject(id=ident, label=label, type=group, model_preset=preset,
                            footprint=fp, height_m=height, seat_count=seats)
        items.append(item)
        occupied = occupied.union(footprint_polygon(fp))
        yield AddObject(op="add_object", object=item)


def _groups(items):
    """Preserve dining sets as rigid groups. Keep plants and built-ins in place."""
    movable = [o for o in items if object_kind(o) not in (None, "plant")]
    groups = {o.id: [o] for o in movable if object_kind(o) == "table"}
    tables = {key: footprint_polygon(group[0].footprint) for key, group in groups.items()}
    for o in movable:
        if o.id in tables:
            continue
        if tables and object_kind(o) == "chair":
            shape = footprint_polygon(o.footprint)
            key = min(tables, key=lambda k: tables[k].distance(shape))
            if tables[key].distance(shape) <= .32:
                groups[key].append(o)
                continue
        groups[o.id] = [o]
    return sorted(groups.values(), key=lambda group: -round(_occupied(group).envelope.area, 4))


def _score(style, original, bounds, depth, multiple):
    x0, y0, x1, y1 = bounds
    mx, my = (x0+x1)/2, (y0+y1)/2
    # Leave one row of seating on each side of the hub rather than occupying
    # the midpoint first and forcing the last groups into the corners.
    if multiple and (y1-y0) > 2*depth + 2.3:
        my += (.5*depth + .42) * (1 if original[1] >= my else -1)

    def score(p):
        x, y = p
        drift = math.dist(p, original)
        if style == "open":
            return -abs(x-mx) + .25 * drift
        if style == "social":
            return math.dist(p, (mx, my)) + .15 * drift
        # Fill transverse rows from the rear, aligned either side of the aisle.
        return (-y, abs(abs(x-mx) - (x1-x0)/4), drift)
    return score


def _arrange(snapshot, action, free):
    groups = _groups(snapshot.doc.objects)
    if not groups:
        raise HTTPException(422, "재배치할 가구가 없어요. 먼저 테이블이나 의자를 추가해 주세요.")
    moving = {o.id for group in groups for o in group}
    fixed = _occupied(o for o in snapshot.doc.objects if o.id not in moving)
    rooms = [Polygon(s.boundary) for s in snapshot.geometry.floors[0].spaces]
    occupied = fixed
    for group in groups:
        left, bottom, right, top = _occupied(group).bounds
        ox, oy = (left + right) / 2, (bottom + top) / 2
        room = next((r for r in rooms if r.covers(Point(group[0].footprint.center))), None)
        if room is None:
            raise HTTPException(422, "기존 가구가 방 밖에 있어요. 가구 위치를 확인해 주세요.")
        width, depth = right-left, top-bottom
        score = _score(action.style, (ox, oy), room.bounds, depth, len(groups) > 2)
        for gap in (.76, .32, .06):
            area = free.intersection(room).difference(occupied.buffer(gap))
            center = _spot(area, (width, depth), score, gap)
            if center:
                break
        if not center:
            raise HTTPException(422, "이 배치안은 통로를 확보하기 어려워요. 다른 배치안을 선택해 주세요.")
        x, y = center
        occupied = occupied.union(box(x-width/2, y-depth/2, x+width/2, y+depth/2))
        for o in group:
            cx, cy = o.footprint.center
            yield MoveObject(op="move_object", id=o.id, center=(cx+x-ox, cy+y-oy))


def _edit(snapshot, action):
    if not (action.object_id or action.kind) or (action.object_id and action.count != 1):
        raise HTTPException(422, "수정할 가구를 지정해 주세요.")
    targets = [
        o for o in reversed(snapshot.doc.objects)
        if (not action.object_id or o.id == action.object_id)
        and object_kind(o) and (not action.kind or action.kind == object_kind(o))
    ][:action.count]
    if len(targets) != action.count:
        raise HTTPException(422, "요청한 가구를 찾을 수 없어요. 종류와 수량을 확인해 주세요.")
    for obj in targets:
        fp = obj.footprint
        if action.op == "remove":
            yield DeleteObject(op="delete_object", id=obj.id)
        elif action.op == "rotate":
            if not isinstance(fp, RectFootprint):
                raise HTTPException(422, "원형 가구는 방향을 바꿀 수 없어요.")
            yield RotateObject(op="rotate_object", id=obj.id, rotation_deg=fp.rotation_deg+action.rotation_deg)
        else:
            x, y = fp.center
            yield MoveObject(op="move_object", id=obj.id, center=(x + action.dx_m, y + action.dy_m))


def editable_area(snapshot: Snapshot, keepout):
    free = _floor_area(snapshot)
    for ring in keepout:
        polygon = Polygon(ring)
        if not polygon.is_valid or polygon.area <= 0:
            raise HTTPException(422, "층간 이동 구간의 경계를 확인해 주세요.")
        free = free.difference(polygon.buffer(.055))
    return free


def apply_action(snapshot: Snapshot, action: DraftAction, keepout=()) -> Snapshot:
    if action.op != "customize" and (action.finishes is not None or action.furniture is not None):
        raise HTTPException(422, "마감과 가구 디자인은 개별 편집에서 변경해 주세요.")
    if action.op in ("style", "lighting", "customize"):
        from .place_interiors import style_room

        if action.op == "customize":
            if not action.space_id:
                raise HTTPException(422, "마감과 가구를 변경할 실내 공간을 선택해 주세요.")
            if (action.finishes is None and not action.furniture) or (
                    action.interior_style or action.brightness_pct is not None or action.temperature_k is not None):
                raise HTTPException(422, "변경할 마감이나 가구 디자인만 지정해 주세요.")
            return style_room(snapshot, action.space_id, None, finishes=action.finishes, furniture=action.furniture)
        if action.op == "style" and not action.interior_style:
            raise HTTPException(422, "인테리어 스타일을 선택해 주세요.")
        if action.op == "lighting" and (action.interior_style or (
                action.brightness_pct is None and action.temperature_k is None)):
            raise HTTPException(422, "조명 밝기나 색온도만 지정해 주세요.")
        target = action.space_id
        if target is None:
            rooms = [s.id for s in snapshot.geometry.floors[0].spaces if s.kind != "outdoor"]
            if len(rooms) != 1:
                raise HTTPException(422, "‘인테리어’에서 꾸밀 실내 공간을 선택해 주세요.")
            target = rooms[0]
        return style_room(snapshot, target, action.interior_style, keepout,
                          brightness_pct=action.brightness_pct, temperature_k=action.temperature_k)
    free = editable_area(snapshot, keepout)
    if action.op in ("alternative", "arrange"):
        commands = _arrange(snapshot, action, free)
    elif action.op == "add":
        commands = _add(snapshot, action, free)
    else:
        commands = _edit(snapshot, action)
    try:
        doc = apply_commands(snapshot.doc, list(commands), venue=snapshot.geometry)
    except CommandError as exc:
        raise HTTPException(422, str(exc)) from exc
    previous = {o.id: o for o in snapshot.doc.objects}
    if doc == snapshot.doc:
        raise HTTPException(422, "현재와 같은 배치예요. 다른 위치나 방향을 지정해 주세요.")
    if any(not free.covers(footprint_polygon(o.footprint)) for o in doc.objects if previous.get(o.id) != o):
        raise HTTPException(422, "벽이나 출입구, 통로와 겹쳐요. 다른 위치를 지정해 주세요.")
    report = validate_layout(snapshot.geometry, doc)
    if report.blocked:
        raise HTTPException(422, next(issue.message for issue in report.issues if issue.severity == "error"))
    return snapshot.model_copy(update={"doc": doc})
