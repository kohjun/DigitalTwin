"""Read the largest connected interior of a supplied plan. Positions are in metres."""

from __future__ import annotations

import io
import math
import re
from dataclasses import dataclass, field, replace
from itertools import pairwise
from pathlib import Path
from tempfile import TemporaryDirectory

from shapely.affinity import rotate
from shapely.geometry import LineString, Point, Polygon, box
from shapely.geometry.polygon import orient
from shapely.ops import polygonize, unary_union

from . import floorplan, place_plan_rooms

XY = tuple[float, float]
_MAX_FILE = 12 * 1024 * 1024
_PIXELS = 24_000_000
_LONG_SIDE = 1280
_MAX_MARKS = 256


@dataclass(frozen=True)
class PlanItem:
    kind: str
    x: float
    y: float
    angle: float
    size_m: XY | None = None
    round_table: bool = False


@dataclass(frozen=True)
class Plan:
    boundary: list[XY]
    edge_index: int
    offset_m: float
    door_width_m: float
    scaled: bool
    door_detected: bool
    items: list[PlanItem]
    columns: list[tuple[float, float, float, float]] = field(default_factory=list)
    rooms: list[list[XY]] = field(default_factory=list)
    connections: list[tuple[int, int, int, float, float]] = field(default_factory=list)
    partitions: list[tuple[float, float, float, float, float]] = field(default_factory=list)
    windows: list[tuple[int, int, float, float]] = field(default_factory=list)
    ceiling_m: float | None = None
    wall_thickness_m: float | None = None
    stairs: list[tuple[float, float, float, float, float]] = field(default_factory=list)
    column_shapes: dict[int, tuple[str, float]] = field(default_factory=dict)


@dataclass(frozen=True)
class _Symbol:
    center: XY
    width: float
    height: float
    angle: float
    kind: str = ""
    profile: str = ""


def _dimensions(labels, drawing_unit, widths) -> tuple[float | None, float | None]:
    """Accept only consistent, labelled lengths. Storey height is not ceiling height."""
    heights = set()
    for label in labels:
        for match in re.finditer(
            r"(?<!\w)(?:(천[장정]고|CEILING\s+HEIGHT|C\.?H\.?)|외벽\s*두께|EXTERIOR\s+WALL\s+THICKNESS)\s*[:=]?\s*"
            r"(\d{1,5}(?:\.\d{1,4})?)\s*(MM|CM|M)?(?![\w.~-])", label.upper()
        ):
            unit = {"MM": .001, "CM": .01, "M": 1}.get(match[3], drawing_unit)
            (heights if match[1] else widths).add(round(float(match[2])*(unit or 0), 3))
    height = heights.pop() if len(heights) == 1 else 0
    width = widths.pop() if len(widths) == 1 else 0
    return height if 2.3 <= height <= 15 else None, width if .05 <= width <= .6 else None


def _exterior_bands(shell, bands, scale):
    """Require two differently oriented exterior wall faces along the chosen outline."""
    if not scale or len(bands) < 2:
        return set()
    trace = shell.exterior.buffer(.005/scale)
    widths, axes = set(), []
    for points in bands[:128]:
        mark = _rectangle(points)
        if not mark or not .05 <= mark.height*scale <= .6 or mark.width*scale < 1.2:
            continue
        if not any(math.dist(a, b) >= .99*mark.width and trace.covers(LineString([a, b]))
                   for a, b in pairwise(points)):
            continue
        if Polygon(points).intersection(shell).area > .01*mark.width*mark.height:
            continue
        widths.add(round(mark.height*scale, 3))
        axes.append(mark.angle)
    if any(abs(math.remainder(a-axes[0], 180)) > 15 for a in axes):
        return widths
    return set()


def _rectangle(points, exported=False) -> _Symbol | None:
    """Recognise actual rectangular footprints, not arbitrary symbols' bounding boxes."""
    if len(points) != 5 or points[0] != points[-1]:
        return None
    shape = Polygon(points)
    if not shape.is_valid or not shape.area:
        return None
    if exported:
        # installation_dxf writes the local south-east corner first, then north-east.
        a, b = points[1], points[2]
    else:
        a, b = max(pairwise(points), key=lambda edge: math.dist(*edge))
    length = math.dist(a, b)
    if not length:
        return None
    for p, q, r in zip(points, points[1:], points[2:], strict=False):
        dot = (q[0]-p[0])*(r[0]-q[0]) + (q[1]-p[1])*(r[1]-q[1])
        if abs(dot) > .001*shape.area:
            return None
    angle = math.degrees(math.atan2(b[1]-a[1], b[0]-a[0])) + (180 if exported else 0)
    center = tuple(round(value, 6) for value in shape.centroid.coords[0])
    return _Symbol(center, length, shape.area/length, angle % (360 if exported else 180), profile="rect")


def _kind(label: str) -> str:
    for kind, pattern in (
        ("chair", "CHAIR|SEAT|의자|체어"), ("sofa", "SOFA|COUCH|소파|쇼파"), ("bench", "BENCH|벤치"),
        ("table", "TABLE|DESK|식탁|원탁|테이블|책상"), ("plant", "PLANT|화분"),
        ("tv", "TV|TELEVISION|텔레비전"), ("bed", "BED(?!ROOM)|침대"), ("bookcase", "BOOKCASE|서가|책장"),
    ):
        if re.search(pattern, label, flags=re.IGNORECASE):
            return kind
    return ""


def _guess_symbol(width: float, height: float) -> str:
    small, large = sorted((width, height))
    if .32 <= small <= large <= .69:
        return "chair"
    if .55 <= small <= 1.9 and .7 <= large <= 2.6 and large < small * 3.2:
        return "table"
    return ""


def _finish(shape: Polygon, doors: list[tuple[XY, XY]], symbols: list[_Symbol],
            width: float, depth: float, scale: float | None, estimate_size: bool = False,
            *, network=None, dividers=(), windows=(), closed_leaves=(), annotations=(), bands=()) -> Plan | None:
    if not shape.is_valid or shape.is_empty or not shape.area:
        return None
    x0, y0, x1, y1 = shape.bounds
    sx, sy = scale or width / (x1-x0), scale or depth / (y1-y0)
    if scale is None and estimate_size:
        # A category suggests a size, never an aspect ratio. Preserve the drawing's
        # proportions with one scale factor, including doors and furniture symbols.
        minimum, maximum = 4 / min(x1-x0, y1-y0), 80 / max(x1-x0, y1-y0)
        if minimum > maximum:
            return None
        sx = sy = min(maximum, max(minimum, math.sqrt(sx * sy)))
    if not (1 <= (x1-x0)*sx <= 80.001 and 1 <= (y1-y0)*sy <= 80.001):
        return None

    def local(p):
        return round((p[0]-x0)*sx, 3), round((p[1]-y0)*sy, 3)

    room = Polygon([local(p) for p in shape.exterior.coords]).simplify(.005)
    if not room.is_valid or room.area < 2 or len(room.exterior.coords) > 129:
        return None
    ring = list(orient(room, 1).exterior.coords[:-1])
    first = min(range(len(ring)), key=lambda i: (ring[i][1], ring[i][0]))
    ring = ring[first:] + ring[:first]
    edges = [LineString([a, b]) for a, b in pairwise([*ring, ring[0]])]
    if any(e.length < .03 for e in edges) or max(e.length for e in edges) < 1:
        return None
    found = []
    for start, end in doors[:64]:
        a, b = Point(local(start)), Point(local(end))
        if not .45 <= a.distance(b) <= 5:
            continue
        for i, edge in enumerate(edges):
            if max(edge.distance(a), edge.distance(b)) > .065:
                continue
            low, high = sorted((edge.project(a), edge.project(b)))
            if high - low >= .45:
                found.append((high-low, i, low))
    if found:
        span, index, offset = max(found)
    else:
        index = 0 if edges[0].length >= 2 else max(range(len(edges)), key=lambda i: edges[i].length)
        span = min(1.5, edges[index].length * .8)
        offset = (edges[index].length - span) / 2
    # Keep a 2.4 m opening on a 2.3999999999999986 m numerical edge.
    length = math.floor((edges[index].length + 1e-9) * 1000) / 1000
    span = min(round(span, 3), length)
    offset = min(round(offset, 3), round(length - span, 3))

    rooms, connections = [], []
    detected = bool(found)
    if network:
        addresses = place_plan_rooms.addresses(room, network[1], network[2], doors, local)
        if not addresses:
            return None
        rooms, connections, index, offset, span, detected = addresses

    glazing = []
    if windows or closed_leaves:
        located = place_plan_rooms.window_addresses(room, rooms or [ring], windows, closed_leaves,
                                                     local, (index, offset, span), detected)
        if located is None:
            return None
        glazing, (index, offset, span) = located
    items, columns, partitions, stairs = [], [], [], []
    profiles = {}
    spaces = [Polygon(r) for r in rooms] or [room]
    for start, end, thickness in dividers:
        if len(partitions) >= 64:
            break
        a, b = local(start), local(end)
        line = LineString([a, b])
        if line.length < .65 or not any(p.covers(line) and p.exterior.distance(line.centroid) > .15 for p in spaces):
            continue
        w = round(line.length, 3)
        d = round(thickness*math.sqrt(sx*sy), 3) if thickness else .12
        if not .03 <= d <= min(.45, .25*w):
            continue
        angle = round(math.degrees(math.atan2(b[1]-a[1], b[0]-a[0])) % 180, 3)
        part = (round((a[0]+b[0])/2, 3), round((a[1]+b[1])/2, 3), w, d, angle)
        if part not in partitions:
            partitions.append(part)
    for mark in symbols:
        if len(items) + len(columns) + len(stairs) >= _MAX_MARKS:
            break
        x, y = local(mark.center)
        w, d = round(mark.width*sx, 3), round(mark.height*sy, 3)
        angle = round(mark.angle % 360, 2)
        if mark.kind in ("stairs", "column"):
            if not (.05 <= min(w, d) and max(w, d) <= 15):
                continue
            outline = box(x-w/2, y-d/2, x+w/2, y+d/2)
            if mark.profile and sx == sy:
                outline = (Point(x, y).buffer(w/2) if mark.profile == "circle"
                           else rotate(outline, angle, origin=(x, y)))
            if mark.kind == "stairs":
                stair = (x, y, w, d, angle % 180)
                if (scale and .5 <= d <= w and len(stairs) < 16 and stair not in stairs
                        and any(space.buffer(.005).covers(outline) for space in spaces)):
                    stairs.append(stair)
            elif max(w, d) <= 4 and room.buffer(.005).covers(outline):
                if mark.profile and sx == sy:
                    profiles[len(columns)] = (mark.profile, angle)
                columns.append((x, y, w, d))
            continue
        label = mark.kind or _guess_symbol(mark.width*sx, mark.height*sy)
        if label and room.contains(Point(x, y)) and math.isfinite(mark.angle):
            size = (w, d) if scale and mark.profile and .05 <= min(w, d) and max(w, d) <= 8 else None
            item = PlanItem(label, x, y, angle, size, label == "table" and mark.profile == "circle")
            if item not in items:
                items.append(item)
    height, thickness = _dimensions(annotations, scale, _exterior_bands(shape, bands, scale))
    return Plan(ring, index, offset, span, scale is not None, detected, items, columns,
                rooms, connections, partitions, windows=glazing, ceiling_m=height,
                wall_thickness_m=thickness, stairs=stairs, column_shapes=profiles)


def _dxf(payload: bytes, width: float, depth: float, estimate_size: bool = False, multi=True) -> Plan | None:
    import ezdxf

    if payload.count(b"\n") > 300_000:
        return None
    with TemporaryDirectory() as directory:
        source = Path(directory) / "drawing.dxf"
        source.write_bytes(payload)
        doc = ezdxf.readfile(source)
    if len(doc.entitydb) > 15_000:
        return None
    scale = floorplan.UNIT_TO_M.get(doc.header.get("$INSUNITS"))
    installation = "GROUNDPLAN" in doc.styles
    rooms, walls, doors, symbols = [], [], [], []
    dividers, fixed, windows, annotations, bands, closed_leaves = [], [], [], [], [], []
    closed_doors = False
    labels = {}
    vertices = 0

    def xy(point):
        p = float(point[0]), float(point[1])
        if not all(abs(value) < 1e12 for value in p):
            raise ValueError("invalid drawing coordinate")
        return round(p[0], 6), round(p[1], 6)

    for entity in doc.modelspace():
        t, attr = entity.dxftype(), entity.dxf
        layer = attr.layer.upper()
        if len(layer) > 256 or attr.hasattr("extrusion") and tuple(attr.extrusion) != (0, 0, 1):
            continue
        if t in ("TEXT", "MTEXT"):
            content = attr.text[:256].upper()
            annotations.append(content)
            if "기둥" in content or "COLUMN" in content:
                labels[xy(attr.insert)] = "column"
            elif "PARTITION" in content or "칸막이" in content:
                labels[xy(attr.insert)] = "partition"
            elif label := _kind(content):
                labels[xy(attr.insert)] = label
            continue
        tag = layer + (" " + attr.name.upper() if t == "INSERT" else "")
        window = re.search(r"WINDOW|\bWIND\b|창문|창호|유리창|\b창\b", tag)
        door = (not window and "SWING" not in tag and not re.search(r"(?:^|[-_ ])(?:IN|OUT)DOOR", tag)
                and re.search(r"DOOR|도어|출입구|출입문|유리문|자동문|미닫이문|(?:^|[-_ ])문(?:$|[-_ ])", tag))
        if door and ("CLOSED" in tag or "폐쇄" in tag):
            closed_doors = True
            if t == "LINE":
                # The closed leaf still occupies a break in an internal wall.
                ends = (xy(attr.start), xy(attr.end))
                dividers.append((*ends, 0))
                closed_leaves.append(ends)
            continue
        kind = _kind(tag)
        furniture = kind or "FURN" in layer or "가구" in layer or "집기" in layer
        if t == "INSERT":
            a, angle = xy(attr.insert), attr.rotation
            if door:
                block = doc.blocks.get(attr.name)
                if not block or len(block) > 128:
                    continue
                # A single leaf symbol has its hinge at the insertion point.
                radii = [e.dxf.radius for e in block if e.dxftype() == "ARC"]
                if radii:
                    span = sum(radii[:2]) * attr.xscale
                    rad = math.radians(angle)
                    doors.append((a, (a[0]+math.cos(rad)*span, a[1]+math.sin(rad)*span)))
            elif kind:
                symbols.append(_Symbol(a, 0, 0, angle, kind))
            continue
        column = "COLUMN" in layer or "기둥" in layer or layer == "COL"
        if installation and t == "CIRCLE" and layer == "FIXED":
            fixed.append(_Symbol(xy(attr.center), attr.radius*2, attr.radius*2, 0, profile="circle"))
            continue
        if t == "CIRCLE" and column:
            symbols.append(_Symbol(xy(attr.center), attr.radius*2, attr.radius*2, 0, "column", "circle"))
            continue
        if t == "CIRCLE" and furniture:
            symbols.append(_Symbol(xy(attr.center), attr.radius*2, attr.radius*2, 0, kind, "circle"))
            continue
        if t == "LINE":
            points = [xy(attr.start), xy(attr.end)]
        elif t == "LWPOLYLINE" and not entity.has_arc:
            points = [xy(p) for p in entity.get_points("xy")]
            if points and entity.closed:
                points.append(points[0])
        elif t == "POLYLINE" and entity.is_2d_polyline:
            points = [xy(v.dxf.location) for v in entity.vertices]
            if points and entity.is_closed:
                points.append(points[0])
        else:
            continue
        vertices += len(points)
        if vertices > 20_000 or len(points) > 4096:
            return None
        if window:
            if len(points) == 2:
                windows.append(tuple(points))
            continue
        if "STAIR" in layer or "계단" in layer:
            if mark := _rectangle(points):
                symbols.append(replace(mark, kind="stairs"))
            continue
        if door and len(points) == 2:
            doors.append(tuple(points))
            continue
        closed = len(points) > 3 and points[0] == points[-1]
        if closed and (column or (installation and layer == "FIXED")):
            mark = _rectangle(points)
            if not mark:
                left, bottom, right, top = Polygon(points).bounds
                mark = _Symbol(xy(((left+right)/2, (bottom+top)/2)), right-left, top-bottom, 0)
            if column:
                symbols.append(replace(mark, kind="column"))
            else:
                fixed.append(mark)
            continue
        if furniture:
            if closed:
                if rect := _rectangle(points, installation and layer == "FURNITURE"):
                    symbols.append(replace(rect, kind=kind))
                    continue
                mark = Polygon(points)
                a, b = max(pairwise(points), key=lambda edge: math.dist(*edge))
                length = math.dist(a, b)
                if mark.is_valid and length:
                    angle = math.degrees(math.atan2(b[1]-a[1], b[0]-a[0])) % 180
                    symbols.append(_Symbol(xy(mark.centroid.coords[0]), length, mark.area/length, angle, kind))
            continue
        if any(s in layer for s in ("DIM", "GRID", "COL", "WINDOW", "FIXED", "기둥", "치수")):
            continue
        outline = layer in ("INDOOR", "OUTDOOR", "ROOM", "ROOMS") or "BOUNDARY" in layer or "외곽" in layer
        divider = "PARTITION" in layer or "칸막이" in layer or "가벽" in layer
        wall = "WALL" in layer or "벽" in layer or divider
        if closed:
            room = Polygon(points)
            if room.is_valid and room.area:
                if wall and len(points) == 5:
                    a, b = max(pairwise(points), key=lambda edge: math.dist(*edge))
                    length = math.dist(a, b)
                    if divider or (scale and room.area/length*scale <= .6 and length**2 > 4*room.area):
                        if not divider and not installation:
                            bands.append(points)
                        x, y = room.centroid.coords[0]
                        dx, dy = (b[0]-a[0])/2, (b[1]-a[1])/2
                        dividers.append(((x-dx, y-dy), (x+dx, y+dy), room.area/length))
                        continue
                rooms.append((2 if outline else int(wall), room))
        elif wall or layer == "0":
            walls.extend(pairwise(points))
            if wall:
                dividers.extend((a, b, 0) for a, b in pairwise(points))

    for mark in fixed:
        if labels.get(mark.center) == "column":
            symbols.append(replace(mark, kind="column"))
        elif labels.get(mark.center) == "partition" and mark.profile == "rect":
            x, y = mark.center
            rad = math.radians(mark.angle)
            dx, dy = mark.width/2*math.cos(rad), mark.width/2*math.sin(rad)
            dividers.append(((x-dx, y-dy), (x+dx, y+dy), mark.height))

    if not rooms and 2 <= len(walls) <= 1000 and len(doors) <= 64:
        segments = [LineString(edge) for edge in walls]
        for a, b in [*doors, *windows[:64], *closed_leaves[:64]]:
            segments.append(LineString([a, b]))
        rooms = [(0, p) for p in polygonize(unary_union(segments))]
    if not rooms:
        return None
    priority, shape = max(rooms, key=lambda entry: (entry[0], entry[1].area))
    network = None
    if multi:
        candidates = [r for rank, r in rooms if rank == priority]
        unit = scale or math.sqrt(width*depth / shape.area)
        if len(candidates) == 1 and priority and 0 < len(walls) <= 512 and len(doors) <= 64:
            if not closed_doors:
                for gap in place_plan_rooms.wall_gaps(shape, dividers, unit):
                    if any(LineString(gap).distance(LineString(w))*unit < .065 for w in windows[:64]):
                        continue
                    if len(doors) < 64 and gap not in doors and gap[::-1] not in doors:
                        doors.append(gap)
            segments = [shape.exterior, *(LineString(edge) for edge in [*walls, *doors, *windows[:64]])]
            candidates = [p for p in polygonize(unary_union(segments)) if shape.covers(p)]
        network = place_plan_rooms.connected(candidates, doors, unit)
    # The large connecting door to a second room may be wider than the main entrance.
    if not network and priority == 2 and scale and 1 < len(doors) <= 64:
        adjacent = [r for priority, r in rooms if priority == 2 and r is not shape]
        exterior = [door for door in doors if all(LineString(door).distance(r)*scale > .3 for r in adjacent)]
        doors = exterior or doors
    # Our installation drawings place text at each footprint centre.
    if labels:
        symbols = [m if m.kind in ("stairs", "column") else replace(m, kind=labels.get(m.center, m.kind))
                   for m in symbols]
    details = {"windows": windows, "closed_leaves": closed_leaves, "annotations": annotations, "bands": bands}
    if network:
        plan = _finish(network[0], doors, symbols, width, depth, scale, estimate_size,
                       network=network, dividers=dividers, **details)
        if plan:
            return plan
    return _finish(shape, doors, symbols, width, depth, scale, estimate_size,
                   dividers=dividers if multi else (), **details)


def _outline(mask):
    """Join horizontal/vertical runs around the filled room, keeping concave corners."""
    import numpy as np

    lines = []
    padded = np.pad(mask, 1)
    for swap, data in enumerate((padded, padded.T)):
        edges = np.diff(data, axis=0)
        for row in np.flatnonzero(edges.any(axis=1)):
            ends = np.flatnonzero(np.diff(edges[row]))
            for a, b in ends.reshape(-1, 2):
                lines.append([(row, -a), (row, -b)] if swap else [(a, -row), (b, -row)])
            if len(lines) > 6000:
                return None
    ring = max(polygonize(lines), key=lambda p: p.area, default=None)
    return ring.simplify(max(3, max(mask.shape) / 180)) if ring else None


def _raster(image, width: float, depth: float, scale: float | None = None, estimate_size: bool = False) -> Plan | None:
    import numpy as np
    from scipy import ndimage as ndi

    ink = np.asarray(image.convert("L")) < 155
    if ink.mean() > .5:
        ink = ~ink
    if not .0008 < ink.mean() < .32:
        return None
    ink = np.pad(ink, 2)
    barrier = ink.copy()
    doors = []
    # Only bridge gaps between long collinear strokes. Keeping the axes separate
    # prevents a nearby table from sealing an open wall around an entire room.
    for axis, metres in ((1, width), (0, depth)):
        pixels = ink.shape[axis]
        length = max(7, pixels // 35) | 1
        gap = max(7, int(min(.24*pixels, 2.5/(scale or metres/pixels)))) | 1
        spans = ndi.maximum_filter1d(ndi.minimum_filter1d(ink, length, axis=axis), length, axis=axis)
        joined = ndi.minimum_filter1d(ndi.maximum_filter1d(spans, gap, axis=axis), gap, axis=axis)
        # Reflections at the image border must not close the outside of the drawing.
        joined &= np.logical_or.accumulate(spans, axis=axis)
        joined &= np.flip(np.logical_or.accumulate(np.flip(spans, axis), axis=axis), axis)
        barrier |= joined
        bridges, count = ndi.label(joined & ~ink)
        if count > 2000:
            return None
        for ys, xs in ndi.find_objects(bridges):
            if axis == 1 and xs.stop-xs.start >= 3*(ys.stop-ys.start):
                doors.extend(((xs.start, -y), (xs.stop, -y)) for y in (ys.start, ys.stop))
            if axis == 0 and ys.stop-ys.start >= 3*(xs.stop-xs.start):
                doors.extend(((x, -ys.start), (x, -ys.stop)) for x in (xs.start, xs.stop))

    regions, count = ndi.label(~barrier)
    if count > 10_000:
        return None
    areas = np.bincount(regions.ravel())
    areas[[0, regions[0, 0]]] = 0
    if areas.max() < max(500, ink.size * .02):
        return None
    candidates = []
    filled = np.zeros_like(ink)
    for index in np.argsort(-areas)[:16]:
        if areas[index] < max(500, ink.size * .02):
            break
        # Enclosed furniture drawings are holes within an existing room, not extra rooms.
        cells = regions == index
        if np.any(cells & filled):
            continue
        region = ndi.binary_fill_holes(cells)
        outline = _outline(region)
        if outline and outline.is_valid and len(outline.exterior.coords) <= 129:
            candidates.append(outline)
            filled |= region
    if not candidates:
        return None
    shape = candidates[0]
    unit = scale or math.sqrt(width*depth / sum(p.area for p in candidates))
    network = place_plan_rooms.connected(candidates, doors, unit)

    # Disconnected closed symbols inside the room are tentative tables or seats.
    pieces, count = ndi.label(filled & ink)
    symbols, dividers = [], []
    if count <= 2000:
        for i, (ys, xs) in enumerate(ndi.find_objects(pieces), 1):
            w, h = xs.stop-xs.start, ys.stop-ys.start
            if min(w, h) < 3 or max(w, h) > .65*max(ink.shape):
                continue
            mark = pieces[ys, xs] == i
            x, y = xs.start+w/2, -ys.start-h/2
            if mark.mean() > .95 and min(w, h)*unit >= .06:
                if max(w, h) >= 6*min(w, h) and max(w, h)*unit >= 1.2:
                    dx, dy = (w/2, 0) if w > h else (0, h/2)
                    dividers.append(((x-dx, y-dy), (x+dx, y+dy), min(w, h)))
                elif .16 <= min(w, h)*unit and max(w, h)*unit <= .95 and max(w, h) <= 1.4*min(w, h):
                    symbols.append(_Symbol((x, y), w, h, 0, "column"))
            elif min(w, h) >= 6 and .75 <= ndi.binary_fill_holes(mark).mean() and mark.mean() < .8:
                symbols.append(_Symbol((x, y), w, h, 90 if h > w else 0))
    if network:
        plan = _finish(network[0], doors, symbols, width, depth, scale, estimate_size,
                       network=network, dividers=dividers)
        if plan:
            return plan
    return _finish(shape, doors, symbols, width, depth, scale, estimate_size, dividers=dividers)


def _pdf(payload: bytes, width: float, depth: float, estimate_size: bool = False) -> Plan | None:
    import pypdfium2 as pdfium
    from pypdfium2 import raw

    with pdfium.PdfDocument(payload) as pdf:
        if not 1 <= len(pdf) <= 100:
            return None
        page = pdf[0]
        w, h = page.get_size()
        if not 20 <= min(w, h) <= max(w, h) <= 20_000:
            return None
        paths, segments, image_pixels = [], 0, 0
        for i, obj in enumerate(page.get_objects(max_depth=3)):
            if i >= 8000:
                return None
            if obj.type == raw.FPDF_PAGEOBJ_IMAGE:
                image_pixels += math.prod(obj.get_px_size())
                if image_pixels > _PIXELS:
                    return None
            if obj.type == raw.FPDF_PAGEOBJ_PATH:
                segments += raw.FPDFPath_CountSegments(obj.raw)
                if segments > 30_000:
                    return None
                if obj.level == 0 and not page.get_rotation():
                    paths.append(obj)
        text = page.get_textpage()
        if text.count_chars() > 80_000:
            return None
        label = re.sub(r"(?<=\d)1\s*[:/]", "", text.get_text_range())
        denominator = floorplan._scale_denominator(label)
        text.close()
        # A scale printed on a scanned photograph may no longer match its paper size.
        scale = denominator * .0254 / 72 if denominator and segments and not image_pixels else None
        candidates = []
        for obj in paths:
            for ring in floorplan._path_rings(obj, raw):
                poly = Polygon(ring)
                if poly.is_valid and w*h*.00001 < poly.area < w*h*.95:
                    candidates.append(poly)
        if candidates and max(p.area for p in candidates) >= w*h*.01:
            shape = max(candidates, key=lambda p: p.area)
            marks = []
            for p in candidates:
                if p != shape and shape.contains(p):
                    x0, y0, x1, y1 = p.bounds
                    marks.append(_Symbol(((x0+x1)/2, (y0+y1)/2), x1-x0, y1-y0, 90 if y1-y0>x1-x0 else 0))
            vector = _finish(shape, [], marks, width, depth, scale, estimate_size, annotations=[label])
            if vector:
                return vector
        zoom = _LONG_SIDE / max(w, h)
        bitmap = page.render(scale=zoom)
        return _raster(bitmap.to_pil(), width, depth, scale/zoom if scale else None, estimate_size)


def _read(payload: bytes, kind: str, width: float, depth: float, estimate_size: bool = False,
          multi=False) -> Plan | None:
    """The direct DXF reader's legacy single-room mode is retained for installation exports."""
    if kind == "dxf":
        return _dxf(payload, width, depth, estimate_size, multi)
    if kind == "pdf":
        return _pdf(payload, width, depth, estimate_size)
    from PIL import Image, ImageOps

    with Image.open(io.BytesIO(payload), formats=["JPEG", "PNG", "WEBP"]) as image:
        if image.width*image.height > _PIXELS or max(image.size) > 16_384 or min(image.size) < 32:
            return None
        image.thumbnail((_LONG_SIDE, _LONG_SIDE))
        upright = ImageOps.exif_transpose(image)
        if "A" in upright.getbands() or "transparency" in upright.info:
            rgba = upright.convert("RGBA")
            upright = Image.new("RGB", rgba.size, "white")
            upright.paste(rgba, mask=rgba.getchannel("A"))
        return _raster(upright, width, depth, estimate_size=estimate_size)


def analyze_plan(payload: bytes, suffix: str, width_m: float, depth_m: float, estimate_size: bool = False) -> Plan | None:
    """Isolate untrusted files and PDFium calls just like the existing drawing import."""
    kind = suffix.lower().lstrip(".")
    if not 0 < len(payload) <= _MAX_FILE or not (1 <= width_m <= 80 and 1 <= depth_m <= 80):
        return None
    if kind not in {"dxf", "pdf", "jpg", "jpeg", "png", "webp"}:
        return None
    if kind == "dxf" and b"SECTION" not in payload[:4096] or kind == "pdf" and not payload.startswith(b"%PDF"):
        return None
    try:
        return floorplan.run_limited(_read, payload, kind, width_m, depth_m, estimate_size, True, timeout=15)
    except floorplan.ParseFailed:
        return None
