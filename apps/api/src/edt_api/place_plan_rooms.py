"""Keep only rooms linked by observed doorway spans. All input coordinates are in drawing units."""
from __future__ import annotations

import math
from itertools import pairwise

from shapely.geometry import LineString, Point, Polygon
from shapely.geometry.polygon import orient
from shapely.ops import unary_union


def _edges(ring):
    return [LineString(pair) for pair in pairwise([*ring, ring[0]])]


def wall_gaps(shell, dividers, unit):
    """Two aligned wall strokes anchored to opposite sides with one passable gap."""
    runs = {}
    for a, b, thickness in dividers:
        if thickness or math.dist(a, b)*unit < .65:
            continue
        for axis in (0, 1):
            if a[axis] == b[axis]:
                runs.setdefault((axis, a[axis]), []).append(sorted((a, b)))
    for parts in runs.values():
        if len(parts) != 2:
            continue
        (a, b), (c, d) = sorted(parts)
        if (.7 <= math.dist(b, c)*unit <= 2.1
                and shell.exterior.distance(Point(a))*unit < .01
                and shell.exterior.distance(Point(d))*unit < .01
                and shell.contains(LineString([b, c]))):
            yield b, c


def _hit(edges, a, b, tolerance):
    for i, e in enumerate(edges):
        if e.distance(a) > tolerance or e.distance(b) > tolerance:
            continue
        low, high = sorted((e.project(a), e.project(b)))
        if high - low >= .98 * a.distance(b):
            return i, low, high


def window_addresses(shape, rings, marks, closed_leaves, local, entry, detected):
    """Project windows onto outer walls only, after room reordering."""
    edges = [_edges(ring) for ring in rings]
    exterior = shape.exterior.buffer(.065)
    result = []
    for start, end in marks[:64]:
        a, b = Point(local(start)), Point(local(end))
        if not exterior.covers(LineString([a, b])):
            continue
        for i, room in enumerate(edges):
            hit = _hit(room, a, b, .065)
            if not hit:
                continue
            edge, low, high = hit
            length = math.floor((room[edge].length+1e-8)*1000)/1000
            span = round(high-low, 3)
            offset = min(round(low, 3), round(length-span, 3))
            if span < .25 or offset < 0:
                continue
            if detected and i == 0 and edge == entry[0] and low < entry[1]+entry[2] and high > entry[1]:
                continue
            if not any((i, edge) == (r, e) and low < x+w and high > x for r, e, x, w in result):
                result.append((i, edge, offset, span))
            break
    # The template requires a spawn point. Never let its estimated doorway
    # overwrite a window or a closed leaf shown on the drawing.
    reserved = list(result)
    for start, end in closed_leaves[:64]:
        a, b = Point(local(start)), Point(local(end))
        if hit := _hit(edges[0], a, b, .065):
            edge, low, high = hit
            reserved.append((0, edge, low, high-low))
    index, offset, span = entry
    if not detected and any((r, e) == (0, index) and x < offset+span and x+w > offset
                            for r, e, x, w in reserved):
        free = []
        for e, edge in enumerate(edges[0]):
            if not exterior.covers(edge):
                continue
            end = 0
            for x, w in sorted((x, w) for r, u, x, w in reserved if (r, u) == (0, e)):
                free.append((x-end, e, end))
                end = max(end, x+w)
            free.append((edge.length-end, e, end))
        gap, index, start = max(free, default=(0, 0, 0))
        if gap < 1.5:
            return None
        span = min(span, round(gap*.8, 3))
        offset = round(start+(gap-span)/2, 3)
    return result, (index, offset, span)


def _joined(shapes, doors, unit):
    """Match opposite faces of a thin wall at an explicit door or a bridged raster gap."""
    rings = [list(orient(p, 1).exterior.coords[:-1]) for p in shapes]
    edges = [_edges(ring) for ring in rings]
    links, moves = [], {}
    for start, end in doors:
        a, b = Point(start), Point(end)
        if not .55 <= a.distance(b)*unit <= 5:
            continue
        hits = [(i, hit[0]) for i, room in enumerate(edges) if (hit := _hit(room, a, b, .3/unit))]
        if len(hits) != 2:
            continue
        (i, u), (j, v) = hits
        p, q = edges[i][u].coords
        r, s = edges[j][v].coords
        if ((q[0]-p[0])*(s[0]-r[0]) + (q[1]-p[1])*(s[1]-r[1])) >= 0:
            continue
        if shapes[i].intersection(shapes[j]).area * unit**2 > .0001:
            continue
        if edges[i][u].distance(edges[j][v]) * unit > .30:
            continue
        # CAD often traces the inside of each wall. Move just the two parallel
        # faces to their common centreline, leaving the outside footprint alone.
        for axis in (0, 1):
            if p[axis] == q[axis] and r[axis] == s[axis]:
                middle = (p[axis] + r[axis]) / 2
                for k, edge in hits:
                    for vertex in (edge, (edge+1) % len(rings[k])):
                        moves[k, vertex, axis] = middle
        links.append((i, j, start, end))
    if not links:
        return
    for (k, vertex, axis), middle in moves.items():
        x, y = rings[k][vertex]
        rings[k][vertex] = (middle, y) if axis == 0 else (x, middle)
    groups = [{i} for i in range(len(rings))]
    for i, j, _, _ in links:
        group = groups[i] | groups[j]
        for k in group:
            groups[k] = group
    chosen = max(groups, key=lambda ids: sum(shapes[i].area for i in ids))
    if not 2 <= len(chosen) <= 16:
        return
    selected = [Polygon(rings[i]) for i in sorted(chosen)]
    if not all(p.is_valid and p.area for p in selected):
        return
    shape = unary_union(selected)
    if (not isinstance(shape, Polygon) or shape.interiors or not shape.is_valid
            or abs(shape.area - sum(p.area for p in selected))*unit**2 > .0001):
        return
    return shape, selected, [(a, b) for i, j, a, b in links if i in chosen]


def connected(shapes, doors, unit):
    if not doors or len(doors) > 64 or not 2 <= len(shapes) <= 64:
        return
    usable = [p.simplify(.005/unit) for p in shapes if p.is_valid and p.area*unit**2 >= 2
              and len(p.exterior.coords) <= 129 and not p.buffer(-.35/unit).is_empty]
    if len(usable) >= 2:
        return _joined(usable, doors, unit)


def addresses(shape, rooms, links, doors, local):
    """Recompute all addresses after unit conversion, rounding and winding normalization."""
    boundary = shape.exterior
    rings = []
    for p in rooms:
        room = Polygon([local(xy) for xy in p.exterior.coords]).simplify(.005)
        if not room.is_valid or room.area < 2:
            return
        ring = list(orient(room, 1).exterior.coords[:-1])
        first = min(range(len(ring)), key=lambda i: (ring[i][1], ring[i][0]))
        rings.append(ring[first:] + ring[:first])
    edges = [_edges(ring) for ring in rings]
    if any(edge.length < .03 for room in edges for edge in room):
        return
    portals = []
    for start, end in links:
        a, b = Point(local(start)), Point(local(end))
        hits = [(i, hit) for i, room in enumerate(edges) if (hit := _hit(room, a, b, .19))]
        if len(hits) != 2:
            return
        (i, (u, low, high)), (j, (v, _, _)) = hits
        if edges[i][u].intersection(edges[j][v]).length < high-low-.005:
            return
        span = round(high-low, 3)
        if not .55 <= span <= 5:
            return
        offset = min(round(low, 3), math.floor((edges[i][u].length-span+1e-8)*1000)/1000)
        if offset < 0:
            return
        if not any((i, j, u) == key[:3] and low < key[3]+key[4] and high > key[3] for key in portals):
            portals.append((i, j, u, offset, span))

    entries = []
    for start, end in doors[:64]:
        a, b = Point(local(start)), Point(local(end))
        if max(boundary.distance(a), boundary.distance(b)) > .065:
            continue
        for i, room in enumerate(edges):
            if hit := _hit(room, a, b, .065):
                u, low, high = hit
                if .45 <= high-low <= 5 and boundary.distance(room[u].interpolate((high+low)/2)) < .065:
                    entries.append((high-low, i, u, low))
    if entries:
        span, entry, edge, offset = max(entries)
    else:
        candidates = [(e.bounds[1], -e.length, i, u) for i, room in enumerate(edges) for u, e in enumerate(room)
                      if e.length >= 1.5 and boundary.covers(e)]
        if not candidates:
            return
        _, length, entry, edge = min(candidates)
        span = min(1.5, -.8*length)
        offset = (-length-span)/2
    order = [entry, *(i for i in range(len(rings)) if i != entry)]
    connections = [(order.index(i), order.index(j), u, low, length) for i, j, u, low, length in portals]
    return [rings[i] for i in order], connections, edge, round(offset, 3), round(span, 3), bool(entries)
