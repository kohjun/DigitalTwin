"""Build editable, traversable rooms from supported plan and floor features."""
from __future__ import annotations

from dataclasses import replace
from itertools import combinations, pairwise

from edt_domain.geometry import door_frame, footprint_polygon
from edt_domain.schema import CircleFootprint, Column, FixedObject, Opening, RectFootprint
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

from .place_plan import Plan


def _through_gap(visible, distance, lo, hi, width, depth):
    """Require observed ground across the threshold and on both sides."""
    if visible is None or not .8 <= hi-lo <= 2.4:
        return False
    rows, cols = visible.shape
    x = int((lo+hi)/2/width*cols)
    y = int(distance/depth*rows)
    dx, dy = max(1, int(.22/width*cols)), max(1, int(.35/depth*rows))
    return (x >= dx and y >= dy and x+dx < cols and y+dy < rows
            and bool(visible[y-dy:y+dy+1, x-dx:x+dx+1].all()))


def _divide(plan, shape, visible, width, depth):
    """Opposed, observed wall runs with a visible through-gap can bound two rooms."""
    if abs(shape.area-width*depth) > .001 or len(plan.partitions) < 2:
        return
    for vertical in (False, True):
        w, d = (depth, width) if vertical else (width, depth)
        runs = []
        for i, (x, y, a, b, angle) in enumerate(plan.partitions):
            if vertical:
                x, y, a, b = y, x, b, a
            if angle == 0 and a >= 1 and b <= .32:
                runs.append((x-a/2, x+a/2, y, i))
        for left, right in combinations(sorted(runs), 2):
            mid = round((left[2]+right[2])*.5, 4)
            if (left[0] > .035 or right[1] < w-.035 or abs(left[2]-right[2]) > .08
                    or min(mid, d-mid) < 1.8 or (vertical and abs(mid-width/2) < 1.)):
                continue
            grid = visible.T if vertical and visible is not None else visible
            lo, hi = left[1], right[0]
            if not _through_gap(grid, mid, lo, hi, w, d):
                continue
            if vertical:
                west = [(0., 0.), (mid, 0.), (mid, depth), (0., depth)]
                east = [(mid, 0.), (width, 0.), (width, depth), (mid, depth)]
                rooms = [west, east] if mid > width/2 else [east, west]
                edge, offset = (1, lo) if mid > width/2 else (3, depth-hi)
            else:
                rooms = [[(0., 0.), (width, 0.), (width, mid), (0., mid)],
                         [(0., mid), (width, mid), (width, depth), (0., depth)]]
                edge, offset = 2, width-hi
            plan.rooms.extend(rooms)
            plan.connections.append((0, 1, edge, offset, hi-lo))
            plan.partitions[:] = [p for i, p in enumerate(plan.partitions) if i not in (left[3], right[3])]
            return


def photo_plan(scene, width, depth):
    features = scene.features
    if not features or not (features.boundary or features.partitions or features.columns):
        return None
    ring = [(round(x*width, 4), round(y*depth, 4)) for x, y in features.boundary]
    if not ring:
        ring = [(0., 0.), (width, 0.), (width, depth), (0., depth)]
    shape = Polygon(ring)
    if (not shape.is_valid or not shape.exterior.is_ccw or shape.bounds != (0., 0., width, depth)
            or not shape.covers(Point(width/2, 1.).buffer(.75))):
        return None
    plan = Plan(ring, 0, 0., 1.5, False, False, [])
    for x, y, w, d in features.columns:
        plan.columns.append((x*width, y*depth, w*width, d*depth))
    for x, y, w, d, angle in features.partitions:
        plan.partitions.append((x*width, y*depth, w*width, d*depth, angle))
    _divide(plan, shape, scene.visible, width, depth)
    first = plan.rooms[0] if plan.rooms else ring
    for i, ((x, y), (u, v)) in enumerate(pairwise([*first, first[0]])):
        if y == v == 0 and x <= width/2-.75 and u >= width/2+.75:
            return replace(plan, edge_index=i, offset_m=width/2-.75-x)
    return None


def build_floor(floor, plan):
    template, entry = floor.spaces[0], floor.openings[0]
    source = "drawing" if plan.scaled else "estimated"
    if plan.ceiling_m is not None and not template.is_outdoor:
        template = template.model_copy(update={"ceiling_m": plan.ceiling_m, "clear_height_m": plan.ceiling_m})
    rooms = [template.model_copy(update={
        "boundary": ring, "id": f"room_{index+1}" if index else template.id,
        "name": f"연결 공간 {index+1}" if index else template.name,
        # A scaled outline establishes XY distances only. The enclosing
        # space still contains estimated surfaces and clearances.
        "source": "estimated",
    }) for index, ring in enumerate(plan.rooms or [plan.boundary])]
    shapes = [Polygon(s.boundary) for s in rooms]
    if any(not p.is_valid or not p.exterior.is_ccw or p.area < 1 for p in shapes):
        raise ValueError("방의 경계를 확인하세요.")
    shell = unary_union(shapes)
    if (not isinstance(shell, Polygon) or abs(shell.area-sum(p.area for p in shapes)) > .001
            or shell.symmetric_difference(Polygon(plan.boundary)).area > .01):
        raise ValueError("방 경계와 전체 윤곽이 일치하지 않습니다.")
    openings = [entry.model_copy(update={"edge_index": plan.edge_index, "offset_m": plan.offset_m,
                                         "width_m": plan.door_width_m,
                                         "source": source if plan.door_detected else "estimated"})]
    for i, (a, b, edge, offset, span) in enumerate(plan.connections):
        if not (0 <= a < len(rooms) and 0 <= b < len(rooms) and a != b and span >= .45):
            raise ValueError("연결된 방의 출입구를 확인하세요.")
        opening = Opening(id=f"passage_{i+1}", kind="door", space_id=rooms[a].id, connects_to=rooms[b].id,
                          edge_index=edge, offset_m=offset, width_m=span, height_m=2.1,
                          passable=True, source="estimated")
        frame = door_frame(rooms[a].boundary, opening)
        if not frame or not shapes[b].boundary.buffer(.005).covers(LineString([frame.start, frame.end])):
            raise ValueError("연결문이 두 방의 공통 경계에 있어야 합니다.")
        openings.append(opening)
    reached = {rooms[0].id}
    for _ in rooms:
        for o in openings[1:]:
            if o.space_id in reached or o.connects_to in reached:
                reached.update((o.space_id, o.connects_to))
    if len(reached) != len(rooms):
        raise ValueError("입구에서 연결되지 않은 방이 있습니다.")
    if not template.is_outdoor:
        # Plan strokes establish the horizontal span only. Vertical dimensions
        # are display defaults, and glass never creates a portal.
        for i, (a, edge, offset, span) in enumerate(plan.windows):
            openings.append(Opening(id=f"window_{i+1}", kind="window", space_id=rooms[a].id,
                                    edge_index=edge, offset_m=offset, width_m=span,
                                    sill_m=.9, height_m=min(1.5, template.ceiling_m-1.05),
                                    passable=False, source=source))
    columns = []
    for i, (x, y, w, d) in enumerate(plan.columns):
        profile, angle = plan.column_shapes.get(i, ("rect", 0))
        footprint = (CircleFootprint(shape="circle", center=(x, y), radius_m=w/2) if profile == "circle"
                     else RectFootprint(shape="rect", center=(x, y), size=(w, d), rotation_deg=angle))
        columns.append(Column(id=f"column_{i}", source=source, footprint=footprint))
    dividers = [FixedObject(id=f"partition_{i}", kind="partition", mobility="fixed", source=source,
                            height_m=min(2.4, template.ceiling_m or 2.4),
                            footprint=RectFootprint(shape="rect", center=(x, y), size=(w, d), rotation_deg=angle))
                for i, (x, y, w, d, angle) in enumerate(plan.partitions)]
    if any(not shell.buffer(.005).covers(footprint_polygon(o.footprint)) for o in [*columns, *dividers]):
        raise ValueError("기둥이나 칸막이가 실내 경계를 벗어납니다.")
    return floor.model_copy(update={"spaces": rooms, "columns": columns, "fixed_objects": dividers,
                                    "openings": openings, "wall_thickness_m": plan.wall_thickness_m})


def furniture_area(floor):
    """Erode rooms separately to retain both faces of shared walls."""
    spaces = {s.id: s.boundary for s in floor.spaces}
    margin = .125 if len(spaces) > 1 else .025
    free = unary_union([Polygon(ring).buffer(-margin) for ring in spaces.values()])
    for opening in floor.openings:
        if opening.connects_to in spaces and opening.passable:
            frame = door_frame(spaces[opening.space_id], opening)
            if frame:
                free = free.difference(frame.strip(-1.02, 1.02).buffer(.03))
    return free
