"""Place a replaceable set of fixtures and accents in one indoor room."""
import math
from dataclasses import dataclass

from edt_domain.commands import can_customize
from edt_domain.compiler import DOOR_FRONT_CLEAR_M, MAX_WALL_GAP_M, WALL_RENDER_THICKNESS_M
from edt_domain.geometry import door_frame, footprint_polygon, installation_base, structural_walls
from edt_domain.layout_report import validate_layout
from edt_domain.schema import Floor, FurnitureDesign, LayoutObject, RectFootprint, RoomFinishes, RoomInterior
from fastapi import HTTPException
from shapely import prepare
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

from .place_reconstruction import Snapshot


@dataclass(frozen=True)
class Palette:
    lamp: str
    rail: str
    art: tuple[str, ...]
    brightness_pct: int
    temperature_k: int
    fabric: str | None = None
    rug: str | None = None


_STYLES = {
    "natural": Palette("#bb8855", "#a9794d", ("#708363",), 100, 3200, "#ebddc3", "#c49c6d"),
    "modern": Palette("#353637", "#494844", ("#525d60",), 100, 4200),
    "lounge": Palette("#bd8c47", "#926431", ("#8b4350",), 75, 2700, "#bc927c", "#803c47"),
    "gallery": Palette("#f4ecdc", "#e2d3bb", ("#b75a38", "#506761", "#cc8f50"), 120, 5000),
}
_LABELS = {
    "pendant_lamp": "펜던트 조명", "flush_light": "천장 직부등", "cove_light": "간접 조명",
    "wall_sconce": "벽걸이 조명", "framed_art": "액자", "linen_curtain": "리넨 커튼",
    "woven_rug": "직조 러그", "plant_indoor": "관엽 화분",
}


def _rectangle(center, width, depth, angle=0):
    return RectFootprint(shape="rect", center=tuple(round(x, 4) for x in center),
                         size=(width, depth), rotation_deg=angle % 360)


def _wall_item(edge, along, width, depth, neighbors, thickness, gap=.012):
    point = edge.interpolate(along)
    (x, y), (x2, y2) = edge.coords
    dx, dy = (x2-x)/edge.length, (y2-y)/edge.length
    # Exterior walls extend outwards. Shared partitions straddle their survey line.
    setback = thickness/2 if not neighbors.is_empty and neighbors.distance(point) < 1e-6 else 0
    offset = setback + gap + depth/2
    return _rectangle((point.x - dy*offset, point.y + dx*offset), width, depth,
                      math.degrees(math.atan2(-dy, -dx)))


class _Room:
    def __init__(self, snapshot, room, style, prefix, items, keepout):
        floor = snapshot.geometry.floors[0]
        self.style, self.palette, self.prefix = style, _STYLES[style], prefix
        self.excluded = set(snapshot.evidence.omitted_decor)
        self.limit = 256 - len(items)
        self.added = []
        self.top = min(room.ceiling_m, room.clear_height_m)
        self.thickness = floor.wall_thickness_m or WALL_RENDER_THICKNESS_M
        rooms = {s.id: Polygon(s.boundary) for s in floor.spaces}
        self.area = rooms[room.id]
        self.neighbors = unary_union([rooms[s.id] for s in floor.spaces if s.id != room.id and not s.is_outdoor])
        walls = structural_walls(floor, rooms, self.thickness)
        avoid = [*walls.values(), *(footprint_polygon(o.footprint) for o in
                                     [*floor.fixed_objects, *floor.columns, *floor.overhead_obstructions])]
        avoid.extend(Polygon(z.boundary) for z in [*floor.no_go_zones, *floor.floor_zones])
        avoid.extend(Point(o.position).buffer(.45) for o in floor.safety_assets)
        avoid.extend(Point(s.pos).buffer(.4) for s in snapshot.doc.tour)
        avoid.extend(LineString(path.points).buffer(snapshot.doc.min_aisle_m/2) for path in snapshot.doc.aisle_paths)
        for ring in keepout:
            polygon = Polygon(ring)
            if not polygon.is_valid or polygon.area <= 0:
                raise HTTPException(422, "층간 이동 구간의 경계를 확인해 주세요.")
            avoid.append(polygon.buffer(.055))
        self.edges = [LineString([a, b]) for a, b in zip(room.boundary, room.boundary[1:]+room.boundary[:1])]
        self.windows = []
        boundaries = {s.id: s.boundary for s in floor.spaces}
        for opening in floor.openings:
            frame = door_frame(boundaries[opening.space_id], opening)
            if not frame:
                continue
            if opening.kind == "window" and not opening.passable:
                self.windows.append((opening, frame.strip(-.32, self.thickness+.32).buffer(.06)))
            else:
                depth = max(DOOR_FRONT_CLEAR_M, opening.width_m if opening.swing else 0)
                avoid.append(frame.strip(-depth, MAX_WALL_GAP_M+depth).buffer(.06))
        self.free = self.area.difference(unary_union(avoid))
        prepare(self.free)
        self.taken = []
        self.tables = []
        for item in items:
            bottom = installation_base(floor, item)
            shape = footprint_polygon(item.footprint)
            self.taken.append((shape, bottom, bottom + item.height_m, item.model_preset))
            table = item.type == "table" or item.model_preset in (
                "table_party", "table_round", "banquet_round", "table_high_round", "bar_counter_oak")
            if table and self.area.covers(shape):
                self.tables.append(shape.centroid)
        # Prefer the focal wall visible on entry, then the two side walls.
        self.walls = sorted((e for e in self.edges if e.length >= .8),
                            key=lambda e: (-e.centroid.y, -e.length))

    def put(self, preset, footprint, base, height, color, window=None):
        if len(self.added) >= self.limit or preset in self.excluded or base < 0 or height <= 0:
            return False
        high = base + height
        if high > self.top:
            return False
        shape = footprint_polygon(footprint)
        if not self.free.covers(shape) or any(op is not window and pane.intersects(shape)
                                             for op, pane in self.windows):
            return False
        for other, low, top, kind in self.taken:
            if preset == "woven_rug" and not low and kind != "woven_rug":
                continue
            if base < top+.025 and high+.025 > low and shape.distance(other) < .06:
                return False
            if preset == "plant_indoor" and shape.distance(other) < .45:
                return False
        self.added.append(LayoutObject(id=f"{self.prefix}{self.style}_{len(self.added)+1}", type="prop",
                                       label=_LABELS[preset], footprint=footprint, model_preset=preset,
                                       color=color, height_m=height, mount_offset_m=base,
                                       blocks_walking=preset == "plant_indoor"))
        self.taken.append((shape, base, high, preset))
        return True

    def ceiling(self):
        # Keep the shade above head height and use a short surface-mounted
        # fixture if a pendant's shade and cord would no longer fit.
        drop = min(.78, round(self.top-2.12, 3))
        hanging = (self.style in ("natural", "lounge") and drop >= .34 and
                   "pendant_lamp" not in self.excluded)
        preset = "pendant_lamp" if hanging else "flush_light"
        height = drop if hanging else .12
        base = math.floor((self.top-height-.001)*1000)/1000
        if base < 2.1:
            return
        x0, y0, x1, y1 = self.area.bounds
        count = min(10, max(1, math.ceil(self.area.area/14)))
        # Two rows straddling the centre aisle also read clearly from the entry.
        nx = min(5, max(1, round(math.sqrt(count*(x1-x0)/(y1-y0)))))
        if nx > 1:
            nx -= nx % 2
        ny = min(5, max(1, round(count/nx)))
        grid = [Point(x0+(ix+.5)*(x1-x0)/nx, y0+(iy+.5)*(y1-y0)/ny)
                for iy in range(ny) for ix in range(nx)]
        if hanging:
            # Finish small dining sets, rather than leaving one table unlit.
            count = min(10, max(count, len(self.tables)))
        groups = [self.tables, grid] if hanging else [grid, self.tables]
        placed = []
        for group in [*groups, [self.free.representative_point()]]:
            points = list(group)
            while points and len(placed) < count:
                # Fill opposite ends before a second row in a large hall.
                if placed and len(points) > count-len(placed):
                    points.sort(key=lambda p: min(p.distance(q) for q in placed), reverse=True)
                point = points.pop(0)
                if any(point.distance(other) < 1.65 for other in placed):
                    continue
                fp = _rectangle((point.x, point.y), .38, .38)
                if self.put(preset, fp, base, height, self.palette.lamp):
                    placed.append(point)

    def mount(self, edge, at, preset, width, depth, base, height, color):
        if min(at, edge.length-at) < width/2+.08:
            return False
        fp = _wall_item(edge, at, width, depth, self.neighbors, self.thickness)
        return self.put(preset, fp, base, height, color)

    def wall_lights(self):
        # This slim rail sits on the wall, unlike the overhead pendants.
        if self.top-.44 < 1.85:
            return
        count = 0
        for edge in self.walls:
            width = min(2.2 if self.style == "modern" else 1.65, edge.length-.25)
            if width < .75:
                continue
            for portion in (.5, .25, .75):
                if self.mount(edge, edge.length*portion, "cove_light", width, .12,
                              self.top-.44, .12, self.palette.rail):
                    count += 1
                    break
            if count >= (1 if self.area.area < 26 else 2):
                break

    def artwork(self):
        width, height = {"modern": (1.34, .84), "gallery": (.78, 1.05)}.get(self.style, (.86, .98))
        base = min(1.58-height/2, self.top-.55-height)
        if base < .65:
            return
        for edge in self.walls:
            for portion in (.5, .28, .72):
                center = edge.length*portion
                art = self.palette.art
                if not self.mount(edge, center, "framed_art", width, .055, base, height, art[len(art)//2]):
                    continue
                if self.style == "gallery":
                    self.mount(edge, center-.99, "framed_art", width, .055, base, height, art[0])
                    self.mount(edge, center+.99, "framed_art", width, .055, base, height, art[2])
                elif self.style == "lounge":
                    for offset in (-1.04, 1.04):
                        self.mount(edge, center+offset, "wall_sconce", .2, .17, base+height/2-.1,
                                   .36, self.palette.rail)
                return

    def textiles(self, room):
        if self.palette.fabric:
            for window, _ in self.windows:
                if window.space_id != room.id or window.connects_to not in (None, "outside"):
                    continue
                wall = self.edges[window.edge_index]
                center = window.offset_m+window.width_m/2
                width = window.width_m+.2
                head = (window.sill_m or 0)+window.height_m
                if head < 1.2 or head > self.top-.06 or min(center, wall.length-center) < width/2+.02:
                    continue
                fp = _wall_item(wall, center, width, .16, self.neighbors, self.thickness, gap=.05)
                if self.put("linen_curtain", fp, .08, min(head+.12, self.top-.06)-.08, self.palette.fabric, window):
                    break
        if self.palette.rug:
            for point in [*self.tables, self.free.representative_point()]:
                fp = _rectangle((point.x, point.y), 1.85, 1.35)
                if self.put("woven_rug", fp, 0, .018, self.palette.rug):
                    break

    def plant(self):
        if self.style not in ("natural", "lounge"):
            return
        for wall in self.walls:
            for distance in (.49, wall.length-.49):
                fp = _wall_item(wall, distance, .48, .48, self.neighbors, self.thickness, gap=.18)
                if self.put("plant_indoor", fp, 0, 1.32, "#526d45"):
                    return


def _design_furniture(floor: Floor, space_id: str, items: list[LayoutObject],
                      edits: dict[str, FurnitureDesign] | None) -> list[LayoutObject]:
    """Replace only the requested overrides. Removing the room style clears its overrides."""
    rooms = [(s.id, Polygon(s.boundary)) for s in floor.spaces if not s.is_outdoor]
    pending = set(edits or {})
    result = items.copy()
    for i, item in enumerate(items):
        if edits is None:
            if item.furniture_design is None:
                continue
        elif item.id not in pending:
            continue
        if not can_customize(item):
            continue
        center = Point(item.footprint.center)
        owner = next((key for key, polygon in rooms if polygon.covers(center)), None)
        if owner != space_id:
            continue
        pending.discard(item.id)
        design = edits[item.id] if edits is not None else None
        if design is not None and not design.model_dump():
            design = None
        result[i] = item.model_copy(update={"furniture_design": design})
    if pending:
        raise HTTPException(422, "선택한 공간에 있는 기본 가구만 변경할 수 있어요.")
    return result


def style_room(snapshot: Snapshot, space_id: str, style: str | None, keepout=(), *,
               brightness_pct: int | None = None, temperature_k: int | None = None,
               finishes: RoomFinishes | None = None, furniture: dict[str, FurnitureDesign] | None = None) -> Snapshot:
    """An omitted style edits the current look without rerunning the placement algorithm."""
    floor = snapshot.geometry.floors[0]
    index = next((i for i, room in enumerate(floor.spaces) if room.id == space_id), None)
    if index is None or floor.spaces[index].is_outdoor:
        raise HTTPException(422, "인테리어를 적용할 실내 공간을 선택해 주세요.")
    room = floor.spaces[index]
    prefix = f"style_{index}_"

    def generated_style(obj):
        if not obj.id.startswith(prefix) or obj.model_preset not in _LABELS:
            return None
        name, _, serial = obj.id.removeprefix(prefix).partition("_")
        return name if name in _STYLES and serial.isdigit() else None

    interiors = snapshot.doc.room_interiors.copy()
    if style == "none":
        interiors.pop(space_id, None)
        items = [o for o in snapshot.doc.objects if not generated_style(o)]
        items = _design_furniture(floor, space_id, items, None)
        doc = snapshot.doc.model_copy(update={"objects": items, "room_interiors": interiors})
        return snapshot.model_copy(update={"doc": doc})

    existing = interiors.get(space_id)
    selected = style
    if selected is None:
        # Legacy layouts only recorded the theme on their generated fixtures.
        selected = existing.style if existing else next(
            (name for o in snapshot.doc.objects if (name := generated_style(o))), None)
        if not selected:
            raise HTTPException(422, "먼저 이 공간에 인테리어 스타일을 적용해 주세요.")
    if selected not in _STYLES:
        raise HTTPException(422, "인테리어 스타일을 다시 선택해 주세요.")
    defaults = existing if existing and existing.style == selected else _STYLES[selected]
    if finishes is None:
        finishes = existing if existing and existing.style == selected else RoomFinishes()
    interiors[space_id] = RoomInterior(
        style=selected,
        brightness_pct=defaults.brightness_pct if brightness_pct is None else brightness_pct,
        temperature_k=defaults.temperature_k if temperature_k is None else temperature_k,
        floor_finish=finishes.floor_finish, wall_finish=finishes.wall_finish, ceiling_finish=finishes.ceiling_finish,
    )
    updated = snapshot.doc.model_copy(update={"room_interiors": interiors})
    if style is None:
        if furniture:
            updated = updated.model_copy(update={"objects": _design_furniture(floor, space_id, updated.objects, furniture)})
        return snapshot.model_copy(update={"doc": updated})

    items = [o for o in snapshot.doc.objects if not generated_style(o)]
    plan = _Room(snapshot, room, style, prefix, items, keepout)
    if plan.limit <= 0:
        raise HTTPException(422, "이 층에 놓인 집기가 많아 장식을 추가할 수 없어요.")
    if not plan.free.is_empty:
        plan.ceiling()
        plan.wall_lights()
        plan.artwork()
        plan.textiles(room)
        plan.plant()
    doc = updated.model_copy(update={"objects": items+plan.added})
    report = validate_layout(snapshot.geometry, doc)
    # A plant is the only new walking obstacle. Drop it if a seating approach
    # or existing route is compromised, keeping all other furnishings intact.
    if plan.added and plan.added[-1].blocks_walking:
        before = validate_layout(snapshot.geometry, snapshot.doc.model_copy(update={"objects": items}))
        previous = {r.target: r.width_m for r in before.route_widths}
        if (report.blocked or (report.seat_access and before.seat_access and
                               report.seat_access.reachable < before.seat_access.reachable)
                or any(r.width_m < previous.get(r.target, doc.min_aisle_m) for r in report.route_widths)):
            plan.added.pop()
            doc = doc.model_copy(update={"objects": items+plan.added})
            report = validate_layout(snapshot.geometry, doc)
    if report.blocked:
        raise HTTPException(422, next(i.message for i in report.issues if i.severity == "error"))
    if not plan.added:
        raise HTTPException(422, "기존 배치와 통로를 유지하며 조명이나 소품을 놓을 자리가 부족해요.")
    if plan.added == [obj for obj in snapshot.doc.objects if generated_style(obj)]:
        # Reapplying room A must not reorder it relative to room B.
        doc = updated
    return snapshot.model_copy(update={"doc": doc})
