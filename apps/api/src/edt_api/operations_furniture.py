"""Generate one reversible furniture move to test in an operations study."""

from math import cos, radians, sin

from edt_agent.layout_planner import available_furniture_area, preserves_layout_constraints
from edt_domain.commands import MoveObject, apply_commands
from edt_domain.compiler import compile_space
from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.schema import LayoutDoc, LayoutObject, OpenService, PolygonFootprint, VenueGeometry
from shapely.affinity import translate
from shapely.geometry import LineString, Polygon
from shapely.ops import unary_union


def _translate_furniture(layout: LayoutDoc, item: LayoutObject, dx: float, dy: float) -> LayoutDoc:
    footprint = item.footprint
    if isinstance(footprint, PolygonFootprint):
        # An imported table and its tucked chairs can share one occupied outline.
        # Translate all vertices together to preserve the recorded installation shape.
        outline = footprint.model_copy(update={"points": [(x + dx, y + dy) for x, y in footprint.points]})
        moved = item.model_copy(update={"footprint": outline})
        return layout.model_copy(update={"objects": [moved if o.id == item.id else o for o in layout.objects]})
    x, y = footprint.center
    return apply_commands(layout, [MoveObject(op="move_object", id=item.id, center=(x + dx, y + dy))])


def furniture_alternative(layout: LayoutDoc, venue: VenueGeometry) -> tuple[LayoutDoc | None, str]:
    """Test nearby positions in the same room, keeping staffing, inventory and seating fixed."""
    venue = venue.on_floor(layout.floor_id)
    assigned = {s.assigned_object for s in layout.staff}
    movable = [
        o for o in layout.objects if o.type in {"table", "chair", "chair_row", "sofa", "bench"}
        and o.blocks_walking and not o.service and o.id not in assigned
        and not (o.repeat_position or o.support_zone_id or o.mount_offset_m)
    ]
    if not movable:
        return None, "독립적으로 이동할 수 있는 가구가 없습니다."

    paths = [LineString(path.points) for path in layout.aisle_paths]
    paths.extend(
        LineString([o.service.access_point, *o.service.queue.path])
        for o in layout.objects if o.service and not isinstance(o.service, OpenService)
    )
    source = compile_space(venue, layout)
    if not source.ok:
        return None, "기준 배치의 통행 오류를 먼저 확인하세요."
    reference = unary_union([*paths, *(p.apron for p in source.portals)])
    if reference.is_empty:
        return None, "가구와 비교할 출입구·대기열·지정 동선이 없습니다."

    rooms = [Polygon(room.boundary) for room in venue.floors[0].spaces]
    shapes = {o.id: footprint_polygon(o.footprint) for o in layout.objects}
    by_distance = sorted(movable, key=lambda o: (shapes[o.id].distance(reference), o.id))
    before = validate_layout(venue, layout)
    inspected = 0
    for item in by_distance:
        original = shapes[item.id]
        clearance = original.distance(reference)
        if clearance > layout.min_aisle_m + 1.5:
            break
        # Keep dining chairs with their table. An independent chair row may move as a unit.
        if any(other.id != item.id and (other.type == "table") != (item.type == "table")
               and other.type in {"chair", "chair_row", "table"}
               and original.distance(shapes[other.id]) <= 0.35 for other in layout.objects):
            continue
        room = next((r for r in rooms if r.covers(original)), None)
        if room is None:
            continue
        # Bound full geometry checks per preview, after excluding fixed dining groups.
        if inspected == 4:
            break
        inspected += 1
        remaining = layout.model_copy(update={"objects": [o for o in layout.objects if o.id != item.id]})
        space = compile_space(venue, remaining)
        if space.walkable is None:
            continue
        region = available_furniture_area(venue, remaining, space, relocating=True).intersection(room)
        options = []
        for step in (0.75, 1.5, 3.0):
            for angle in range(0, 360, 15):
                dx, dy = round(step * cos(radians(angle)), 3), round(step * sin(radians(angle)), 3)
                shifted = translate(original, dx, dy)
                distance = shifted.distance(reference)
                if distance >= clearance + 0.25 and region.covers(shifted):
                    options.append((distance, dx, dy))
        # A longer move can fail the door or sightline check while a shorter one fits.
        for distance, dx, dy in sorted(options, reverse=True):
            moved = _translate_furniture(layout, item, dx, dy)
            if preserves_layout_constraints(before, validate_layout(venue, moved), added_seats=0):
                center = original.centroid
                return moved, (
                    f"{item.label} 중심을 ({center.x + dx:.2f}, {center.y + dy:.2f})m로 이동합니다. "
                    f"출입구·대기열·지정 동선까지의 최단 거리 {clearance:.2f} → {distance:.2f}m."
                )
    return None, "주변 가구의 좌석과 통로를 유지하면서 동선과의 거리를 넓힐 자리를 찾지 못했습니다."
