"""Generate editable event options in the reference floor's metre coordinates.

The planner searches whole seating groups around the main path. The caller evaluates
the assembled layouts against the same access, path and cost checks as the original.
"""

import math
from collections import defaultdict
from dataclasses import dataclass
from itertools import pairwise

import shapely
from edt_agent.layout_planner import available_furniture_area
from edt_domain.compiler import compile_space
from edt_domain.geometry import door_frame, footprint_polygon
from edt_domain.schema import CircleFootprint, LayoutObject, RectFootprint
from edt_domain.seat_access import CATALOG_EDGE, WALKER_RADIUS_M
from shapely.affinity import rotate
from shapely.geometry import LineString, Polygon, box
from shapely.ops import unary_union

from .place_actions import _floor_area, object_kind
from .place_event_models import EventBrief
from .place_reconstruction import Snapshot


@dataclass(frozen=True)
class _Pattern:
    title: str
    kind: str
    capacity: int
    priority: str
    sideways: bool = False

    @property
    def dimensions(self):
        # Furniture envelope, transverse and longitudinal pitch, approach allowance.
        reach = 2 * WALKER_RADIUS_M + .03
        if self.kind == "chair":
            return .46, .48, .68 if self.priority == "wide" else .59, 1.72, .14, 0, reach
        if self.kind == "high":
            return .72, .72, 2.15, 2.15, 0, 0, 0
        if self.kind == "round":
            return 2.18, 2.18, 3.0, 3.0, reach, reach, reach
        width = 1.84 if self.capacity == 6 else 1.44
        if self.sideways:
            return 1.92, width, 2.73, width + .82, reach, 0, 0
        return width, 1.92, width + .82, 2.73, 0, reach, reach


_THEATRE = _Pattern("정면 강연형", "chair", 1, "front")
_WIDE = _Pattern("넓은 객석형", "chair", 1, "wide")
_SIDES = _Pattern("양측 객석형", "chair", 1, "sides")
_ISLAND = _Pattern("4인 모둠형", "desk", 4, "center")
_PAIRS = _Pattern("마주 보는 회의형", "desk", 4, "front", True)
_LONG = _Pattern("6인 긴 테이블형", "desk", 6, "center")
_BANQUET = _Pattern("연회 원탁형", "round", 4, "center")
_PERIMETER = _Pattern("가장자리 모임형", "desk", 4, "sides")
_SOCIAL = _Pattern("분산 교류형", "desk", 4, "sides", True)
_PATTERNS = {
    "lecture": (_THEATRE, _WIDE, _SIDES, _ISLAND),
    "workshop": (_ISLAND, _LONG, _PAIRS, _SOCIAL, _PERIMETER),
    "meeting": (_PAIRS, _LONG, _ISLAND, _PERIMETER, _SOCIAL),
    "banquet": (_BANQUET, _LONG, _ISLAND, _PAIRS, _PERIMETER),
    "networking": (_SOCIAL, _PERIMETER, _BANQUET, _ISLAND, _SIDES),
    "general": (_ISLAND, _THEATRE, _PAIRS, _SIDES, _LONG),
}
_STANDING = (_Pattern("가장자리 스탠딩형", "high", 0, "sides"),
             _Pattern("분산 스탠딩형", "high", 0, "center"),
             _Pattern("전면 스탠딩형", "high", 0, "front"))


def _fixed_ids(doc):
    # Never orphan hand-edited measurements, staff assignments or sightlines.
    fixed = {s.assigned_object for s in doc.staff}
    for dim in doc.dimensions:
        fixed.add(dim.object_id)
        if dim.target_kind == "object":
            fixed.add(dim.target_id)
    for line in doc.sightlines:
        fixed.update([line.observer.object_id, line.target.object_id])
    return fixed


def _inventory(source, brief, room):
    fixed = _fixed_ids(source.doc).union(brief.fixed_ids)
    available = defaultdict(list)
    retained = []
    seats = 0
    for item in source.doc.objects:
        kind = object_kind(item)
        inside = room is None or room.covers(footprint_polygon(item.footprint))
        if (inside and item.id not in fixed and kind in ("table", "chair")
                and kind not in brief.keep_kinds and item.model_preset not in brief.keep_kinds):
            if kind != "chair" or item.seat_count == 1:
                available[item.model_preset].append(item)
        else:
            retained.append(item)
            if inside:
                seats += item.seat_count or 0
    return retained, available, seats


def _seat_approaches(objects):
    """Keep the access side of fixed sofas, benches and pinned dining seats free."""
    for item in objects:
        fp = item.footprint
        if not item.seat_count or fp.shape != "rect":
            continue
        edge = item.seat_access_edge if item.seat_access_edge is not None else CATALOG_EDGE.get(item.model_preset)
        if edge is None:
            continue
        x, y = fp.center
        w, d = fp.size if edge % 2 == 0 else reversed(fp.size)
        near = y - d / 2
        strip = box(x - w / 2, near - 2 * WALKER_RADIUS_M - .04, x + w / 2, near)
        yield rotate(strip, fp.rotation_deg + 90 * edge, origin=fp.center)


def _axis(doc, area):
    """Orient local +Y toward the front, using the dominant segment of the main path."""
    if not doc.aisle_paths:
        return 0, area.centroid.x, area.bounds[3]
    start, end = max(pairwise(doc.aisle_paths[0].points), key=lambda pair: math.dist(*pair))
    dx, dy = end[0] - start[0], end[1] - start[1]
    if abs(dy) >= abs(dx):
        return (0, start[0], end[1]) if dy >= 0 else (180, -start[0], -end[1])
    return (-90, -start[1], end[0]) if dx >= 0 else (90, start[1], -end[0])


def _windows(source, angle):
    floor = source.geometry.floors[0]
    bounds = {s.id: s.boundary for s in floor.spaces}
    windows = []
    for opening in floor.openings:
        if opening.kind == "window" and opening.source in ("observed", "measured", "drawing"):
            frame = door_frame(bounds[opening.space_id], opening)
            if frame:
                windows.append(LineString([frame.start, frame.end]))
    return rotate(unary_union(windows), -angle, origin=(0, 0)) if windows else None


def _grid(pattern, free, walking, axis, focus, width, count, windows):
    """Sample an aisle-aligned lattice, reject obstacles and leave space behind chairs."""
    x0, y0, x1, y1 = free.bounds
    w, d, sx, sy, clearance_x, front, back = pattern.dimensions
    half_gap = max(.86, width / 2 + .04)
    if pattern.kind == "chair":
        # All seats face +Y. Do not fill the area behind a speaker or counter.
        y1 = min(y1, focus - .15)
        if pattern.priority == "wide":
            half_gap += .24
    xs = []
    for sign in (-1, 1):
        edge = (axis - x0 if sign < 0 else x1 - axis) - clearance_x - .02
        columns = min(160, math.floor((edge - half_gap - w) / sx) + 1)
        offset = edge - w / 2 if pattern.priority == "sides" else half_gap + w / 2
        step = -sx if pattern.priority == "sides" else sx
        xs.extend(axis + sign * (offset + i * step) for i in range(columns))
    span = y1 - y0 - front - back - d - .04
    if pattern.kind == "chair" and (math.floor(span / sy) + 1) * len(xs) < count:
        # Compact row spacing is allowed only outside the protected main route.
        sy = 1.26
    rows = min(100, math.floor(span / sy) + 1)
    if rows <= 0 or not xs:
        return []
    y_first = y0 + back + d / 2 + .02
    slack = y1 - front - d / 2 - .02 - (y_first + (rows - 1) * sy)
    y_first += slack * {"front": .9, "center": .5, "sides": .2, "wide": .45}[pattern.priority]
    points = [(x, y_first + j * sy) for j in range(rows) for x in xs]
    x, y = zip(*points, strict=True)
    bodies = shapely.box([v - w / 2 for v in x], [v - d / 2 for v in y],
                         [v + w / 2 for v in x], [v + d / 2 for v in y])
    valid = shapely.covers(free, bodies)
    if back or front or clearance_x:
        access = shapely.box([v - w / 2 - clearance_x for v in x], [v - d / 2 - back for v in y],
                             [v + w / 2 + clearance_x for v in x], [v + d / 2 + front for v in y])
        valid &= shapely.covers(walking, access)
    options = [points[i] for i in valid.nonzero()[0]]
    if not options:
        return []
    center_y = y_first + (rows - 1) * sy / 2
    side_width = math.ceil(math.sqrt(count)) * sx

    def rank(point):
        x, y = point
        radial = abs(x - axis)
        if pattern.kind == "chair":
            lateral = radial - half_gap if pattern.priority != "sides" else min(x - x0, x1 - x)
            # Fill pairs of blocks, rather than a single long row with a few
            # attendees sitting separately. Fall back to outer columns if needed.
            row = y1 - y if pattern.priority == "front" else abs(y - center_y)
            return (100 if lateral > side_width and windows is None else 0) + row + .08 * lateral
        if pattern.priority == "sides":
            return -radial + .32 * abs(y - center_y)
        if pattern.priority == "front":
            return .52 * radial - y
        return math.hypot(radial, y - center_y)

    scores = [rank(p) for p in options]
    if windows is not None:
        distances = shapely.distance(windows, shapely.points(options))
        scores = [s + distance for s, distance in zip(scores, distances, strict=True)]
    return [options[i] for i in sorted(range(len(options)), key=scores.__getitem__)[:count]]


def _furniture(pattern, points, seats, available, identifiers, angle):
    inventory = {key: list(reversed(items)) for key, items in available.items()}
    used = set(identifiers)
    c, s = round(math.cos(math.radians(angle))), round(math.sin(math.radians(angle)))
    serial = 0

    def item(preset, label, x, y, size, direction=0):
        nonlocal serial
        center = round(c * x - s * y, 3), round(s * x + c * y, 3)
        chair = preset in ("chair_wood", "banquet_chair")
        fp = (RectFootprint(shape="rect", center=center, size=size, rotation_deg=(angle + direction) % 360)
              if isinstance(size, tuple) else CircleFootprint(shape="circle", center=center, radius_m=size))
        if inventory.get(preset):
            base = inventory[preset].pop()
            return base.model_copy(update={"footprint": fp})
        serial += 1
        while (ident := f"event_{preset}_{serial}") in used:
            serial += 1
        used.add(ident)
        return LayoutObject(id=ident, label=label, type="chair_row" if chair else "table",
                            footprint=fp, model_preset=preset, seat_count=int(chair),
                            height_m=.82 if chair else (1.08 if preset == "table_high_round" else .75))

    base, extra = divmod(seats, len(points))
    for i, (x, y) in enumerate(points):
        n = base + int(i < extra)
        if pattern.kind == "high":
            yield item("table_high_round", "스탠딩 테이블", x, y, .36)
        elif pattern.kind == "chair":
            yield item("chair_wood", "의자", x, y, (.46, .48), 180)
        elif pattern.kind == "round":
            yield item("banquet_round", "연회 원탁", x, y, .53)
            for dx, dy, facing in [(0, .84, 0), (0, -.84, 180), (.84, 0, 270), (-.84, 0, 90)][:n]:
                yield item("banquet_chair", "연회 의자", x + dx, y + dy, (.46, .48), facing)
        else:
            length = 1.84 if pattern.capacity == 6 else 1.44
            yield item("table_party", "테이블", x, y, (length, .74), 90 if pattern.sideways else 0)
            for sign, per_side in ((-1, (n + 1) // 2), (1, n // 2)):
                for j in range(per_side):
                    offset = (j - (per_side - 1) / 2) * .60
                    dx, dy = offset, sign * .70
                    direction = 180 if sign < 0 else 0
                    if pattern.sideways:
                        dx, dy = -dy, dx
                        direction += 90
                    yield item("chair_wood", "의자", x + dx, y + dy, (.46, .48), direction)


def generate_layouts(source: Snapshot, brief: EventBrief):
    """Return distinct prospective snapshots without changing the supplied draft."""
    rooms = {s.id: Polygon(s.boundary) for s in source.geometry.floors[0].spaces}
    room = rooms.get(brief.room_id)
    if brief.room_id is not None and room is None:
        return
    retained, available, fixed_seats = _inventory(source, brief, room)
    needed = max(0, (brief.seats or 0) - fixed_seats)
    if needed > 96:
        return
    width = max(source.doc.min_aisle_m, brief.aisle_m or 0)
    doc = source.doc.model_copy(update={"objects": retained, "min_aisle_m": width})
    compiled = compile_space(source.geometry, doc)
    if compiled.walkable is None:
        return
    # Keep the optimizer's reserved service, door, zone and queue envelopes. Apply
    # the requested width along paths rather than eroding every wall by that width.
    clearance = doc.model_copy(update={"min_aisle_m": .05, "objects": [
        o for o in retained if o.blocks_walking or o.service
    ]})
    walking = available_furniture_area(source.geometry, clearance, compiled, relocating=True)
    if room is not None:
        walking = walking.intersection(room)
    free = _floor_area(source.model_copy(update={"doc": doc})).intersection(walking)
    free = free.difference(unary_union(list(_seat_approaches(retained))))
    if free.is_empty or free.area < needed * .46 * .48:
        return
    angle, axis, focus = _axis(doc, free)
    free = rotate(free, -angle, origin=(0, 0))
    walking = rotate(walking, -angle, origin=(0, 0))
    shapely.prepare(free)
    shapely.prepare(walking)
    windows = _windows(source, angle) if brief.prefer_window else None
    patterns = _PATTERNS[brief.purpose or "general"] if needed else _STANDING
    if needed and _THEATRE not in patterns and any(object_kind(o) == "table" for o in retained):
        # Keep usable options when fixed tables occupy the sites for new table groups.
        patterns += (_THEATRE, _WIDE)
    identifiers = {obj.id for obj in source.doc.objects}
    seen = set()
    for pattern in patterns:
        count = math.ceil(needed / pattern.capacity) if needed else min(16, math.ceil((brief.attendees or 12) / 6))
        points = _grid(pattern, free, walking, axis, focus, width, count, windows)
        if not points or len(points) * pattern.capacity < needed:
            continue
        generated = list(_furniture(pattern, points, needed, available, identifiers, angle))
        signature = tuple(sorted((o.model_preset, o.footprint.model_dump_json()) for o in generated))
        if signature in seen:
            continue
        seen.add(signature)
        layout = doc.model_copy(update={"objects": [*retained, *generated]})
        yield pattern.title, source.model_copy(update={"doc": layout})
