"""Fit measured outlines and visual hypotheses into an editable layout."""
import math
from statistics import median
from typing import TYPE_CHECKING

from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.schema import (
    AislePath,
    CircleFootprint,
    LayoutAppearance,
    LayoutDoc,
    LayoutObject,
    RectFootprint,
    TourStop,
    VenueGeometry,
)
from edt_domain.seat_access import EDGE_OFFSET_M, WALKER_RADIUS_M
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

from .place_drafts import PlaceDraft
from .place_shell import build_floor, furniture_area, photo_plan

if TYPE_CHECKING:
    from .place_plan import Plan
    from .place_vision import Scene


# Footprints are in metres. Image pixels are never treated as measured dimensions.
_PROPS = {
    "bookcase": ("bookcase", "서가", "prop", 1.82, .4, 2.65, 0),
    "chair": ("chair_wood", "의자", "chair_row", .46, .48, .82, 1),
    "table": ("table_party", "테이블", "table", 1.6, .8, .75, 0),
    "sofa": ("sofa_3seat", "소파", "chair_row", 2.1, .88, .78, 3),
    "plant": ("plant_tall", "화분", "prop", .55, .55, 1.55, 0),
    "bench": ("terrace_bench", "벤치", "chair_row", 1.65, .57, .8, 3),
    "bed": ("platform_bed", "침대", "prop", 1.65, 2.12, .9, 0),
    "tv": ("screen", "화면", "screen", 2.2, .45, 1.8, 0),
}


def _dining_size(table, chairs):
    """Compare a table to seats at similar depth. Perspective is too uncertain for metric sizing."""
    if table.bounds is None:
        return None
    widths = [c.bounds[2] - c.bounds[0] for c in chairs
              if c.bounds and abs(c.y-table.y) < .18 and abs(c.x-table.x) < .25
              and .03 < c.bounds[2] - c.bounds[0] < .32]
    if not widths:
        return None
    ratio = (table.bounds[2] - table.bounds[0]) / median(widths)
    if ratio >= 3.2 and len(widths) >= 3:
        return (min(2.8, round(.52 * ratio, 2)), .65)
    if ratio <= 2.1:
        return (.8, .75)
    return (1.25, .8)


def _table_bearing(seats):
    """Recover the long edge only when two parallel rows straddle the table."""
    if len(seats) < 4:
        return None
    candidates = []
    for i, (x, y) in enumerate(seats):
        for u, v in seats[:i]:
            gap = math.hypot(u-x, v-y)
            if not .38 <= gap <= 1.8:
                continue
            dx, dy = (u-x)/gap, (v-y)/gap
            along = [px*dx+py*dy for px, py in seats]
            across = [px*dy-py*dx for px, py in seats]
            if min(along) > -.15 or max(along) < .15 or max(map(abs, along)) > 1.35:
                continue
            if any(not .45 <= abs(t) <= 1.25 for t in across):
                continue
            a, b = [t for t in across if t < 0], [t for t in across if t > 0]
            if min(len(a), len(b)) < 2 or max(max(a)-min(a), max(b)-min(b)) > .21:
                continue
            score = abs(median(a)+median(b)) + sum(abs(abs(t)-.81) for t in across)/len(across)
            candidates.append((score, math.degrees(math.atan2(dy, dx)) % 180))
    if not candidates:
        return None
    best, angle = min(candidates)
    if any(score < best+.07 and abs(math.remainder(angle-other, 180)) > 22 for score, other in candidates):
        return None
    return round(angle, 1) % 180


def _targets(plan: "Plan | None", scene: "Scene | None", w: float, d: float, reading: bool):
    if plan and plan.items:
        for obj in plan.items[:80]:
            yield obj.kind, obj.x, obj.y, obj.angle, None, obj.size_m, obj.round_table
    elif scene:
        items = sorted(scene.items, key=lambda obj: (obj.kind == "chair", -obj.confidence))
        tables = [t for t in items if t.kind == "table"]
        chairs = sorted((obj for obj in items if obj.kind == "chair"), key=lambda obj: obj.x)
        # A long reading desk seen obliquely projects to a diagonal row of chair contacts.
        # Preserve order and open a central gap, without pretending we know the full room.
        row = (reading and not plan and not tables and not any(c.floor_uv for c in chairs)
               and 4 <= len(chairs) <= (w - 1.6) / .73
               and d >= 5 and chairs[-1].x - chairs[0].x > .5
               and max(c.y for c in chairs) - min(c.y for c in chairs) < .42)
        def position(obj):
            if obj.floor_uv and not plan:
                return obj.floor_uv[0]*w, obj.floor_uv[1]*d
            return .5 + (w-1)*obj.x, 1.35 + (d-2.55)*obj.y

        # Only registered floor contacts carry a meaningful direction in plan
        # coordinates. Do not fit rows to a perspective-distorted photograph.
        calibrated = [t for t in tables if t.floor_uv and not plan]
        rows = {t: [] for t in calibrated}
        assigned = {}
        for chair in chairs:
            if not (calibrated and chair.floor_uv):
                continue
            cx, cy = position(chair)
            table = min(calibrated, key=lambda t: math.dist(position(t), (cx, cy)))
            tx, ty = position(table)
            if .42 <= math.hypot(cx-tx, cy-ty) <= 1.55:
                rows[table].append((cx-tx, cy-ty))
                assigned[chair] = table
        bearings = {t: _table_bearing(seats) for t, seats in rows.items()}
        for obj in items[:48]:
            x, y = position(obj)
            angle = bearings.get(obj) or 0
            if obj.kind == "bookcase":
                y = d - .45
            elif obj.kind == "chair":
                angle = 180 if reading else 0
                if row:
                    i, half = chairs.index(obj), (len(chairs)+1)//2
                    j, count = (i, half) if i < half else (len(chairs)-1-i, len(chairs)-half)
                    left = .15 + (w/2 - 1.05) * (j+.5)/count
                    x = left if i < half else w-left
                    y = 1.45 + (d-3) * sum(c.y for c in chairs)/len(chairs)
                if obj in assigned:
                    table = assigned[obj]
                    tx, ty = position(table)
                    direction = math.degrees(math.atan2(tx-x, y-ty))
                    bearing = bearings[table]
                    angle = (round(direction, 1) if bearing is None else
                             bearing+round((direction-bearing)/180)*180)
                elif tables:
                    tx, ty = min(map(position, tables), key=lambda p: math.dist(p, (x, y)))
                    angle = round(math.degrees(math.atan2(tx-x, y-ty)) / 90) * 90
            size = _dining_size(obj, chairs) if obj.kind == "table" else None
            yield obj.kind, x, y, angle, obj.color, size, False


def _offsets():
    yield 0, 0
    for radius in (.2, .4, .6, .85, 1.1):
        for n in range(8):
            yield radius * math.cos(n*math.pi/4), radius * math.sin(n*math.pi/4)


def _poses(angle: float, orient_chair: bool):
    if orient_chair:
        for ox, oy in _offsets():
            for turn in (0, 90, -90, 180):
                yield ox, oy, math.remainder(angle + turn, 360), True
    # Keep the observed item when the original scene really is crowded.
    for ox, oy in _offsets():
        yield ox, oy, angle, False


def _dining_gaps(placed: list[LayoutObject]):
    """Look for pairs around a potential occluded two-top, excluding served chairs."""
    tables = [footprint_polygon(o.footprint) for o in placed if o.type == "table"]
    chairs = [o.footprint.center for o in placed if o.model_preset == "chair_wood"]
    if not tables or len(chairs) <= 3 * len(tables):
        return
    seats = [p for p in chairs if all(table.distance(Point(p)) > .85 for table in tables)]
    candidates = []
    for i, (x, y) in enumerate(seats):
        for u, v in seats[:i]:
            gap = math.hypot(u-x, v-y)
            if 1.36 <= gap <= 2.1 and min(abs(u-x), abs(v-y)) < .6:
                candidates.append(((x+u)/2, (y+v)/2))
            elif .52 <= gap <= 1.12:
                # Two chairs next to one another sharing the same side of a table.
                for sign in (1, -1):
                    candidates.append(((x+u)/2 + sign*.76*(y-v)/gap, (y+v)/2 + sign*.76*(u-x)/gap))
    for center in candidates:
        neighbors = {p for p in seats if .64 <= math.dist(p, center) <= 1.13}
        if len(neighbors) >= 2:
            yield tuple(round(c, 3) for c in center), neighbors


def photo_aisle(doc: LayoutDoc, room: Polygon, occupied: list[Polygon]) -> list[AislePath]:
    """Find a clear route from the entrance without pushing observed objects aside."""
    _, _, width, depth = room.bounds
    start = (width/2, 1.)
    radius = doc.min_aisle_m/2 + .02
    # Prefer a direct route. Try a bend near the entry before shortening
    # the path. A guessed aisle must never be drawn through a measured seat.
    for fraction in (1., .75, .5, .35):
        y = start[1] + fraction*(depth-2)
        limit = min(start[0]-radius, abs(y-start[1]), 6.)
        for step in range(int(limit/.2)+1):
            for dx in ((0.,) if not step else (.2*step, -.2*step)):
                x = round(start[0]+dx, 4)
                points = [start, (x, start[1]), (x, y)] if dx else [start, (x, y)]
                path = LineString(points)
                if path.length < 1 or any(path.distance(p) < radius for p in occupied):
                    continue
                if room.covers(path.buffer(radius)):
                    return [AislePath(id="main_aisle", points=points, label="입구에서 실내로 · 추정")]
    return []


def compose(place: PlaceDraft, plan: "Plan | None", scene: "Scene | None"
            ) -> tuple[PlaceDraft, VenueGeometry, LayoutDoc, int]:
    if plan:
        shape = Polygon(plan.boundary)
        if not shape.is_valid or not shape.exterior.is_ccw or shape.bounds[:2] != (0., 0.):
            raise ValueError("단일 공간의 외곽선을 확인하세요.")
        w, d = shape.bounds[2:]
        if not (4 <= w <= 80 and 4 <= d <= 80):
            raise ValueError("도면 치수가 지원 범위를 벗어났습니다.")
        place = place.model_copy(update={"width_m": w, "depth_m": d})
    elif scene and scene.aspect and .4 <= scene.aspect <= 2.5 and "공개 실사용 규격" not in place.source_label:
        area = place.width_m * place.depth_m
        w, d = round(math.sqrt(area*scene.aspect), 2), round(math.sqrt(area/scene.aspect), 2)
        if 4 <= w <= 80 and 4 <= d <= 80:
            place = place.model_copy(update={"width_m": w, "depth_m": d})
    geometry, doc = place.generate()
    floor = geometry.floors[0]
    layout = plan or (photo_plan(scene, place.width_m, place.depth_m) if scene else None)
    if layout:
        floor = build_floor(floor, layout)
        note = "도면에서 추출한 외곽선 기준" if plan else "여러 촬영 지점에서 추정한 벽과 바닥 기준"
        geometry = geometry.model_copy(update={"floors": [floor], "origin_note": note+" · 현장 미검증"})
        doc = doc.model_copy(update={"aisle_paths": []})
    room, door = floor.spaces[0], floor.openings[0]
    if scene:
        appearance = LayoutAppearance(wall_color=scene.wall_color, floor_color=scene.floor_color,
                                      floor_finish="grass" if room.is_outdoor else "stone",
                                      light="day", exposure=1., saturation=1., contrast=1.)
        doc = doc.model_copy(update={"appearance": appearance})
    outline = unary_union([Polygon(s.boundary) for s in floor.spaces])
    a, b = room.boundary[door.edge_index], room.boundary[(door.edge_index + 1) % len(room.boundary)]
    length = math.dist(a, b)
    if length <= 0 or door.offset_m < 0 or door.offset_m + door.width_m > length + 1e-5:
        raise ValueError("출입구 위치를 확인하세요.")
    dx, dy = (b[0]-a[0])/length, (b[1]-a[1])/length
    middle = door.offset_m + door.width_m / 2
    ex, ey = a[0]+dx*middle, a[1]+dy*middle
    spawn = ex-dy, ey+dx
    if not Polygon(room.boundary).covers(Point(spawn).buffer(.32)):
        raise ValueError("출입구 앞 공간을 확인하세요.")
    tour = TourStop(label="입구에서 보기", pos=spawn, heading_deg=math.degrees(math.atan2(dx, -dy)),
                    pitch_deg=-10)
    entry = LineString([(ex, ey), spawn])
    protected = entry.buffer(max(.72, door.width_m/2))
    free = furniture_area(floor).difference(protected)
    if not layout and place.category == "reading" and scene and any(o.kind == "bookcase" for o in scene.items):
        aisle = doc.aisle_paths[0]
        doc = doc.model_copy(update={"aisle_paths": [aisle.model_copy(update={
            "points": [aisle.points[0], (place.width_m/2, place.depth_m - 1.55)]})]})
    fit_aisle = not plan and scene and len(floor.spaces) == 1 and any(item.floor_uv for item in scene.items)
    if not fit_aisle:
        for aisle in doc.aisle_paths:
            free = free.difference(LineString(aisle.points).buffer(.61))
    occupied = [footprint_polygon(c.footprint) for c in [*floor.columns, *floor.fixed_objects]]
    if any(poly.distance(entry) < .35 for poly in occupied):
        raise ValueError("도면의 기둥과 입구가 겹칩니다.")

    approaches = []

    def fits(item: LayoutObject, reserve_access: bool = False) -> bool:
        poly = footprint_polygon(item.footprint)
        if not free.covers(poly) or any(other.distance(poly) < .045 for other in occupied):
            return False
        if reserve_access:
            # The photograph does not establish the chair's facing. Prefer a free
            # approach behind it and leave that point clear for earlier chairs.
            fp = item.footprint
            angle = math.radians(fp.rotation_deg)
            back = fp.size[1] / 2 + EDGE_OFFSET_M
            seat = Point(fp.center[0] - back * math.sin(angle), fp.center[1] + back * math.cos(angle))
            if (not outline.covers(seat) or outline.exterior.distance(seat) < WALKER_RADIUS_M
                    or any(other.distance(seat) < WALKER_RADIUS_M for other in occupied)
                    or any(poly.distance(point) < WALKER_RADIUS_M for point in approaches)):
                return False
            approaches.append(seat)
        occupied.append(poly)
        return True

    placed = []
    reading_room = place.category == "reading"
    targets = _targets(plan, scene, place.width_m, place.depth_m, reading_room)
    drawn = bool(plan and plan.items)
    for index, (kind, x, y, angle, color, size, round_table) in enumerate(targets):
        if kind not in _PROPS or (kind == "bookcase" and not (reading_room or drawn)):
            continue
        preset, label, group, w, d, height, seats = _PROPS[kind]
        if kind == "plant" and scene and not plan and not room.is_outdoor:
            # Keep the recovered footprint and collision envelope.
            preset, label = "plant_indoor", "실내 관엽 화분"
        if size and (drawn or place.category in ("cafe", "restaurant")):
            w, d = size
        if round_table:
            preset, label = "table_round", "원형 테이블"
        orient_chair = kind == "chair" and not reading_room and not drawn
        for ox, oy, facing, reserve in _poses(angle, orient_chair):
            center = (round(x+ox, 3), round(y+oy, 3))
            fp = (CircleFootprint(shape="circle", center=center, radius_m=w/2) if round_table
                  else RectFootprint(shape="rect", center=center, size=(w, d), rotation_deg=facing))
            furniture = LayoutObject(id=f"observed_{kind}_{index}", label=f"{label} · 자료 기반",
                                     type=group, model_preset=preset, footprint=fp, height_m=height,
                                     seat_count=seats, color=color)
            if fits(furniture, reserve):
                placed.append(furniture)
                break
    observed = len(placed)
    if fit_aisle:
        paths = photo_aisle(doc, outline, occupied)
        doc = doc.model_copy(update={"aisle_paths": paths})
        for aisle in paths:
            free = free.difference(LineString(aisle.points).buffer(doc.min_aisle_m/2 + .02))
    if scene and not plan and place.category in ("restaurant", "cafe") and observed:
        # Counter candidates inferred from long ledges are secondary to measured
        # or detected items. Do not occupy any reserved chair approach.
        for hint in (o for o in scene.items if o.kind == "counter_hint"):
            cx = max(1.4, min(place.width_m - 1.4, .5 + (place.width_m - 1) * hint.x))
            cy = 1.35 + (place.depth_m - 2.55) * hint.y
            for shift in (0, -.5, .5, -.9, .9):
                fp = RectFootprint(shape="rect", center=(round(cx, 3), round(cy + shift, 3)),
                                   size=(.78, 2.6), rotation_deg=90)
                counter = LayoutObject(id="inferred_counter", label="카운터 · 추정", type="prop",
                                       model_preset="bar_counter_oak", height_m=1.05, color=hint.color, footprint=fp)
                shape = footprint_polygon(fp)
                if all(shape.distance(pt) >= WALKER_RADIUS_M for pt in approaches) and fits(counter):
                    placed.append(counter)
                    break
            if len(placed) > observed:
                break
        served = set()
        for center, neighbors in _dining_gaps(placed):
            if len(neighbors - served) < 2:
                continue
            fp = RectFootprint(shape="rect", center=center, size=(.72, .72))
            table = LayoutObject(id=f"inferred_table_{len(placed)}", label="2인 테이블 · 추정", type="table",
                                 model_preset="table_party", height_m=.75, footprint=fp)
            poly = footprint_polygon(fp)
            if all(poly.distance(pt) >= WALKER_RADIUS_M for pt in approaches) and fits(table):
                placed.append(table)
                served.update(neighbors)
                if len(placed) - observed >= 6:
                    break
    if reading_room and not plan and not any(obj.type == "table" for obj in placed):
        # A desk behind a row of readers is often occluded. Mark inferred additions separately.
        row = sorted(obj.footprint.center for obj in placed if obj.model_preset == "chair_wood")
        for side in (0, 1):
            seats = [(x,y) for x,y in row if int(x >= place.width_m/2) == side]
            for i in range(0, len(seats), 2):
                ax, ay = seats[i]
                bx, by = seats[min(i+1, len(seats)-1)]
                if math.dist((ax, ay), (bx, by)) > 2:
                    continue
                desk = LayoutObject(id=f"inferred_desk_{side}_{i}", label="열람 테이블 · 추정", type="table",
                                    model_preset="table_party", height_m=.75,
                                    footprint=RectFootprint(shape="rect", center=((ax+bx)/2, max(ay, by)+.78),
                                                            size=(bx-ax+.68, .72)))
                if fits(desk):
                    placed.append(desk)
    # Avoid inventing another complete set of tables when the source already shows seating.
    if any(tag in place.name.lower() for tag in ("church", "성당", "교회")) and not (plan and plan.items):
        # Arrange tentative rows on either side of the long axis, keeping the nave open.
        horizontal = place.width_m >= place.depth_m
        length, width = sorted((place.width_m, place.depth_m), reverse=True)
        for n in range(min(12, int((length - 2)/1.85))):
            for sign in (-1, 1):
                center = (1.8 + n*1.85, width/2 + sign*1.85)
                bench = LayoutObject(id=f"inferred_bench_{n}_{sign}", label="벤치 · 추정", type="chair_row",
                                     model_preset="terrace_bench", height_m=.8, seat_count=3,
                                     footprint=RectFootprint(shape="rect", center=center if horizontal else center[::-1],
                                                             rotation_deg=90 if horizontal else 180, size=(1.65,.57)))
                if fits(bench):
                    placed.append(bench)
    if not any(obj.type in {"table", "chair_row"} or obj.model_preset == "platform_bed" for obj in placed):
        for item in doc.objects:
            if fits(item):
                placed.append(item)
    if not placed:
        raise ValueError("자료에 맞는 가구를 놓을 자리가 부족합니다.")
    doc = doc.model_copy(update={"objects": placed, "tour": [tour]})
    report = validate_layout(geometry, doc)
    if any(o.id.startswith(("inferred_table_", "inferred_counter")) for o in placed):
        original = doc.model_copy(update={"objects": placed[:observed]})
        before = validate_layout(geometry, original)
        if report.blocked or (report.seat_access and before.seat_access
                              and report.seat_access.blocked > before.seat_access.blocked):
            doc, report = original, before
    if report.seat_access and report.seat_access.blocked:
        # Do not silently remove observed seats. Only prune our own speculative rows.
        omit = {row.object_id for row in report.seat_access.rows
                if row.object_id.startswith("inferred_bench_") and row.reachable is not None
                and row.reachable < row.seats}
        if omit and len(omit) < len(placed):
            doc = doc.model_copy(update={"objects": [obj for obj in placed if obj.id not in omit]})
            report = validate_layout(geometry, doc)
    if report.blocked:
        raise ValueError("도면과 가구가 겹칩니다.")
    return place, geometry, doc, observed
