"""Apply room measurements to the original photo sketch, never to a previous edit."""

import math
from dataclasses import dataclass

from edt_domain.geometry import door_frame, footprint_polygon
from edt_domain.schema import LayoutDoc, LayoutObject, RectFootprint, VenueGeometry
from fastapi import HTTPException
from shapely.geometry import LineString, Point, Polygon

from .place_reconstruction import Evidence, Snapshot
from .place_scene import photo_aisle
from .place_shell import furniture_area


@dataclass(frozen=True)
class RoomScale:
    width: float
    depth: float
    sx: float
    sy: float

    def point(self, pos):
        return round(pos[0]*self.sx, 4), round(pos[1]*self.sy, 4)

    def evidence(self, original: Evidence, width: float | None, depth: float | None) -> Evidence:
        coverage = original.coverage
        if coverage:
            coverage = coverage.model_copy(update={
                "unseen": [[self.point(p) for p in ring] for ring in coverage.unseen]
            })
        return original.model_copy(update={
            "coverage": coverage,
            "room_width_m": self.width, "room_depth_m": self.depth,
            "measured_width_m": width, "measured_depth_m": depth,
            "openings": [o.model_copy(update={
                "width_m": round(o.width_m * (self.sx if o.side == "rear" else self.sy), 4),
            }) for o in original.openings],
        })

    def _styled_mount(self, fp: RectFootprint, wall: LineString, curtain: bool) -> RectFootprint:
        # Scale the attachment point along the wall. Reapply the original
        # perpendicular inset (including any shared partition) in metres.
        x, y = fp.center
        inset = wall.distance(Point(x, y))
        angle = math.radians(fp.rotation_deg)
        dx, dy = math.cos(angle), math.sin(angle)
        tx, ty = self.sx*dx, self.sy*dy
        length = math.hypot(tx, ty)
        cx = (x - dy*inset)*self.sx + ty/length*inset
        cy = (y + dx*inset)*self.sy - tx/length*inset
        w, d = fp.size
        if curtain:
            w = round((w-.2)*length+.2, 4)
        return fp.model_copy(update={
            "center": (round(cx, 4), round(cy, 4)), "size": (w, d),
            "rotation_deg": round(math.degrees(math.atan2(ty, tx)), 8) % 360,
        })

    def item(self, item: LayoutObject, walls: dict[str, LineString] | None = None) -> LayoutObject:
        fp = item.footprint
        if fp.shape == "polygon":
            raise HTTPException(422, "다각형 가구가 있는 초안은 치수를 보정할 수 없습니다.")
        x, y = self.point(fp.center)
        if isinstance(fp, RectFootprint):
            w, d = fp.size
            if (walls and item.id.startswith("style_") and
                    item.model_preset in ("cove_light", "framed_art", "wall_sconce", "linen_curtain")):
                wall = walls.get(item.id.split("_", 2)[1])
                if wall is not None:
                    mounted = self._styled_mount(fp, wall, item.model_preset == "linen_curtain")
                    return item.model_copy(update={"footprint": mounted})
            if item.model_preset == "woven_rug":
                fp = fp.model_copy(update={"size": self.point((w, d))})
            elif item.model_preset == "linen_curtain":
                # Curtain rods overhang the matching pane by 10 cm per side.
                inset = d/2 + .015
                side = fp.rotation_deg % 360
                if side in (90, 270):
                    x = inset if side == 90 else self.width-inset
                else:
                    y = self.depth-inset
                scale = self.sy if side in (90, 270) else self.sx
                fp = fp.model_copy(update={"size": (round((w-.2)*scale+.2, 4), d)})
            elif item.model_preset in ("framed_art", "wall_sconce"):
                # Retain the distance to the wall rather than floating off it.
                y = self.depth - (self.depth/self.sy - fp.center[1])
        return item.model_copy(update={"footprint": fp.model_copy(update={"center": (x, y)})})

    def resize(self, snapshot: Snapshot) -> tuple[VenueGeometry, LayoutDoc]:
        geometry, doc = snapshot.geometry, snapshot.doc
        if self.sx == self.sy == 1:
            return geometry, doc
        floor = geometry.floors[0]
        boundaries = {room.id: room.boundary for room in floor.spaces}
        walls = {str(i): Polygon(room.boundary).exterior for i, room in enumerate(floor.spaces)}
        rooms = [room.model_copy(update={"boundary": [self.point(p) for p in room.boundary]})
                 for room in floor.spaces]
        boundary = rooms[0].boundary
        openings = []
        for opening in floor.openings:
            ring = boundaries[opening.space_id]
            a, b = ring[opening.edge_index], ring[(opening.edge_index+1) % len(ring)]
            scale = math.dist(self.point(a), self.point(b))/math.dist(a, b)
            # The generated entrance has a fixed walkable width. Estimated
            # panes and closed doors follow their relative extents on the wall.
            internal = opening.connects_to in boundaries
            span = round(opening.width_m*scale, 4) if opening.photo_candidate or internal else opening.width_m
            if internal and span < .8:
                raise HTTPException(422, "보정 후 연결 통로 폭이 80cm보다 좁아집니다. 길이를 확인하세요.")
            offset = (opening.offset_m + opening.width_m/2)*scale - span/2
            openings.append(opening.model_copy(update={"offset_m": round(offset, 4), "width_m": span}))
        def resized(item):
            fp = item.footprint
            return item.model_copy(update={"footprint": fp.model_copy(update={
                "center": self.point(fp.center), "size": self.point(fp.size),
            })})

        floor = floor.model_copy(update={"spaces": rooms, "openings": openings,
            "columns": [resized(item) for item in floor.columns],
            "fixed_objects": [resized(item) for item in floor.fixed_objects],
        })
        obstacles = [footprint_polygon(obj.footprint) for obj in [*floor.columns, *floor.fixed_objects]]
        new_rings = {r.id: r.boundary for r in rooms}
        for opening in openings:
            frame = door_frame(new_rings[opening.space_id], opening)
            if not frame:
                raise HTTPException(422, "보정 후 출입구나 창이 벽을 벗어납니다. 길이를 확인하세요.")
        geometry = geometry.model_copy(update={"floors": [floor],
                                              "origin_note": "남서쪽 모서리 · 입력 치수로 보정한 사진 기반 추정안"})
        # Preserve the 1 m camera setback from the entry threshold.
        start = (self.width/2, 1.)
        tour = [stop.model_copy(update={"pos": start if i == 0 else self.point(stop.pos)})
                for i, stop in enumerate(doc.tour)]
        fit_aisle = snapshot.evidence.floor_contacts > 0 and len(rooms) == 1
        paths = [] if fit_aisle else [path.model_copy(update={"points": [
            start if doc.tour and pos == doc.tour[0].pos else self.point(pos) for pos in path.points
        ]}) for path in doc.aisle_paths]
        objects = [self.item(item, walls) for item in doc.objects]
        if min(self.sx, self.sy) < 1:
            free = furniture_area(floor)
            for obstacle in obstacles:
                free = free.difference(obstacle.buffer(.02))
            for path in paths:
                free = free.difference(LineString(path.points).buffer(doc.min_aisle_m/2))
            free = free.difference(LineString([(start[0], 0), start]).buffer(.75))
            _separate(objects, free)
        if fit_aisle:
            paths = photo_aisle(doc, Polygon(boundary), obstacles + [
                footprint_polygon(obj.footprint) for obj in objects if obj.blocks_walking
            ])
        return geometry, doc.model_copy(update={"objects": objects, "tour": tour, "aisle_paths": paths})


def _separate(objects, free):
    """Keep all full-size furniture. Only allow small, deterministic nudges."""
    occupied = []
    for index, obj in enumerate(objects):
        if not obj.blocks_walking:
            continue
        x, y = obj.footprint.center
        for dx, dy in _offsets():
            center = (round(x+dx, 4), round(y+dy, 4))
            fp = obj.footprint.model_copy(update={"center": center})
            shape = footprint_polygon(fp)
            if free.covers(shape) and all(shape.distance(other) >= .01 for other in occupied):
                occupied.append(shape)
                objects[index] = obj.model_copy(update={"footprint": fp})
                break
        else:
            raise HTTPException(422, f"입력한 크기에서는 {obj.label}의 자리가 부족합니다. 가로와 세로를 확인하세요.")


def _offsets():
    yield 0., 0.
    for radius in (.04, .08, .14, .22, .28, .35):
        for n in range(8):
            yield radius*math.cos(n*math.pi/4), radius*math.sin(n*math.pi/4)


def room_scale(snapshot: Snapshot | None, width: float | None, depth: float | None) -> RoomScale:
    if (not snapshot or snapshot.evidence.status != "applied" or not snapshot.evidence.sources
            or any(s.kind == "plan" for s in snapshot.evidence.sources) or snapshot.evidence.scaled
            or "공개 실사용 규격" in snapshot.place.source_label or snapshot.place.category == "outdoor"):
        raise HTTPException(422, "사진이나 영상으로 추정한 실내 초안에서만 가로와 세로를 보정할 수 있습니다.")
    floor = snapshot.geometry.floors[0]
    w, d = snapshot.place.width_m, snapshot.place.depth_m
    if (len(snapshot.geometry.floors) != 1 or not floor.spaces
            or any(item.footprint.shape != "rect" or item.footprint.rotation_deg
                   for item in [*floor.columns, *floor.fixed_objects])):
        raise HTTPException(422, "사진에서 추출한 단층 실내 공간의 치수만 보정할 수 있습니다.")
    if width is None:
        width = round(w*depth/d, 4)
    elif depth is None:
        depth = round(d*width/w, 4)
    if not (4 <= width <= 80 and 4 <= depth <= 80):
        raise HTTPException(422, "보정 후 가로와 세로가 모두 4~80m 범위여야 합니다. 두 치수를 직접 입력하세요.")
    return RoomScale(width, depth, width/w, depth/d)
