"""Choose a reproducible interior route and measure it on the actual walking surface."""

import math
import re

from edt_domain.aisle_paths import measure_paths
from edt_domain.compiler import compile_space
from edt_domain.geometry import door_frame, footprint_polygon
from edt_domain.layout_report import LayoutReport
from edt_domain.schema import AislePath
from edt_domain.walkthrough import walkthrough_region
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import nearest_points

from .place_event_models import EventBrief, EventRoute
from .place_reconstruction import Snapshot

_DESTINATIONS = {"stage": "무대", "counter": "카운터", "front": "앞쪽"}


def _targets(snapshot, kind, room):
    """Use actual model identities. '카운터 옆 화분' does not establish a counter."""
    floor = snapshot.geometry.floors[0]
    name = _DESTINATIONS[kind]
    key = re.compile(rf"(?:^|[_ -]){kind}(?:$|[_ -])", re.IGNORECASE)
    targets = []
    for item in snapshot.doc.objects:
        if (key.search(item.type) or key.search(item.model_preset or "")
                or re.search(rf"{name}(?:\s*\d+)?(?:\s*·\s*추정)?$", item.label)):
            targets.append(footprint_polygon(item.footprint))
    for fixture in floor.fixed_objects:
        if key.search(fixture.kind) or fixture.kind.endswith(name):
            targets.append(footprint_polygon(fixture.footprint))
    for zone in floor.floor_zones:
        if key.search(zone.kind) or zone.kind.endswith(name):
            targets.append(Polygon(zone.boundary))
    return [target for target in targets if room is None or room.covers(target.representative_point())]


def _entrance(snapshot, room_id):
    """Use a unique active entry. Do not treat unverified photo detections as doors."""
    floor = snapshot.geometry.floors[0]
    states = {d.opening_id: d for d in snapshot.doc.door_states}
    spaces = {s.id: s.boundary for s in floor.spaces}
    entries = []
    for opening in floor.openings:
        state = states.get(opening.id)
        if opening.kind != "door" or not opening.allows_passage(state):
            continue
        if room_id and room_id not in (opening.space_id, opening.connects_to):
            continue
        outside = opening.connects_to == "outside"
        if not (outside and opening.entry_exit(state)[0] or room_id and opening.connects_to in spaces):
            continue
        frame = door_frame(spaces.get(opening.space_id, []), opening)
        if frame:
            rank = 0 if outside and "main_entrance" in opening.roles else 1 if outside else 2
            sign = 1 if room_id == opening.connects_to else -1
            direction = tuple(sign * v for v in frame.normal)
            entries.append((rank, frame.midpoint, direction, room_id or opening.space_id))
    best = min((row[0] for row in entries), default=None)
    matches = [row for row in entries if row[0] == best]
    if len(matches) != 1:
        return None
    _, (x, y), (dx, dy), space_id = matches[0]
    room = Polygon(spaces[space_id])
    start = Point(x + dx, y + dy)
    return (start, (dx, dy), room) if room.contains(start) else None


def _paths(snapshot: Snapshot, brief: EventBrief) -> tuple[list[AislePath], str]:
    floor = snapshot.geometry.floors[0]
    room_id, room = None, None
    if brief.room_id:
        rooms = [s for s in floor.spaces if brief.room_id in (s.id, s.name)]
        if len(rooms) != 1:
            return [], "통로를 확인할 방을 하나 지정해 주세요."
        room_id, room = rooms[0].id, Polygon(rooms[0].boundary)

    paths = [p for p in snapshot.doc.aisle_paths if room is None or room.covers(Point(p.points[-1]))]
    target = brief.route_to
    entry = _entrance(snapshot, room_id)
    if not target and paths:
        if entry is None and any(p.id == "main_aisle" for p in paths):
            return [], "주 통로의 입구를 확인해 주세요."
        return paths, "지정한 경로 중 가장 좁은 구간입니다." if len(paths) > 1 else ""

    if not entry:
        return [], "사용할 입구를 하나 확인해야 합니다."
    start, (dx, dy), entry_room = entry
    if target in ("stage", "counter"):
        destinations = _targets(snapshot, target, room)
        name = _DESTINATIONS[target]
        if len(destinations) != 1:
            return [], (name + " 위치를 확인할 수 없습니다." if not destinations
                        else name + " 위치가 여러 곳입니다. 방을 지정해 주세요.")
        # End on the approach side, 60 cm before the physical footprint.
        approach = LineString([start, nearest_points(start, destinations[0])[1]])
        if approach.length <= .6:
            return [], name + " 앞과 입구 사이에 측정할 경로가 없습니다."
        end = approach.interpolate(-.6)
    else:
        central = next((p for p in paths if p.id == "main_aisle"), None)
        if central:
            return [central], ""
        # Without a marked aisle use a straight line to the first wall, even for L/U-shaped rooms.
        x0, y0, x1, y1 = entry_room.bounds
        reach = math.hypot(x1 - x0, y1 - y0) + 1
        ray = LineString([start, (start.x + dx * reach, start.y + dy * reach)])
        wall = ray.intersection(entry_room.boundary)
        if wall.is_empty or start.distance(wall) <= 1:
            return [], "입구 앞의 주 통로를 직접 지정해 주세요."
        end = ray.interpolate(start.distance(wall) - 1)

    points = [(start.x, start.y), (end.x, end.y)]
    label = ("방 입구" if room_id else "입구") + " 안쪽 → " + _DESTINATIONS[target or "front"]
    return [AislePath(id="event_" + (target or "front"), points=points, label=label)], "문 폭을 제외한 실내 직선 구간입니다."


def with_event_route(snapshot: Snapshot, brief: EventBrief) -> Snapshot:
    """Reserve the measured route in the generator's copy without discarding drawn aisles."""
    paths, _ = _paths(snapshot, brief)
    existing = snapshot.doc.aisle_paths
    if not paths:
        return snapshot
    path = paths[0]
    matching = next((p for p in existing if p.points == path.points), None)
    if matching:
        if matching == existing[0]:
            return snapshot
        ordered = [matching, *(p for p in existing if p != matching)]
    elif len(existing) < 32:
        ids = {p.id for p in existing}
        if path.id in ids:
            new_id = next(f"{path.id}_{n}" for n in range(1, 33) if f"{path.id}_{n}" not in ids)
            path = path.model_copy(update={"id": new_id})
        ordered = [path, *existing]
    else:
        return snapshot
    doc = snapshot.doc.model_copy(update={"aisle_paths": ordered})
    return snapshot.model_copy(update={"doc": doc})


def measure_aisle(snapshot: Snapshot, brief: EventBrief, report: LayoutReport | None = None) -> EventRoute:
    paths, note = _paths(snapshot, brief)
    if not paths:
        return EventRoute(label=_DESTINATIONS.get(brief.route_to, "주 통로"), note=note)
    # Reuse exactly the same cross-section computation as the editor. A requested route may
    # not yet appear on the original plan, so evaluate that one without changing the plan.
    cached = {m.id: m for m in report.aisle_paths} if report else {}
    measured = {tuple(p.points): cached[p.id] for p in snapshot.doc.aisle_paths if p.id in cached}
    if all(tuple(p.points) in measured for p in paths):
        readings = [measured[tuple(p.points)] for p in paths]
    else:
        geometry, doc = snapshot.geometry, snapshot.doc
        region = walkthrough_region(geometry, compile_space(geometry, doc))
        readings = measure_paths(paths, region, brief.aisle_m or doc.min_aisle_m)
    path, result = min(zip(paths, readings, strict=True), key=lambda pair: pair[1].width_m or 0)
    width = result.width_m
    if result.status == "blocked":
        width, note = 0, "기준 경로가 막혀 있습니다. 처음 막힌 지점을 표시합니다."
    elif result.status == "unavailable":
        note = "이 배치의 보행 영역을 확인할 수 없습니다."
    elif path.id == "main_aisle":
        note = "문 폭을 제외한 실내 주 통로 기준입니다." if len(paths) == 1 else note
    return EventRoute(label=path.label, width_m=width, bottleneck=result.at, path=path.points, note=note)
