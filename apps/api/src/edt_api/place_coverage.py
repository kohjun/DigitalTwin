"""Project independently labelled floor pixels into a common floor plan.

No lens metadata, landmarks or label images are needed to reopen a draft.
The coverage layer only contains unverified ground in project coordinates.
"""
from __future__ import annotations

from itertools import pairwise

import numpy as np
from edt_domain.geometry import footprint_polygon
from shapely.geometry import Polygon, box
from shapely.geometry.polygon import orient
from shapely.ops import unary_union


def _occlusions(features):
    if not features:
        return
    ring = features.boundary
    if ring:
        yield from pairwise([*ring, ring[0]])
    for x, y, w, d, *_ in [*features.columns, *features.partitions]:
        # The photo fitter emits axis-aligned footprints in the recovered floor frame.
        yield from pairwise(box(x-w/2, y-d/2, x+w/2, y+d/2).exterior.coords)


def _clear(uv, camera, edges):
    # Intersections before a floor sample can hide an entire arm of a U.
    delta = uv-camera
    clear = np.ones(len(uv), bool)
    for (x, y), (u, v) in edges:
        dx, dy = u-x, v-y
        det = delta[:, 0]*dy-delta[:, 1]*dx
        a = (x-camera[0])*dy-(y-camera[1])*dx
        b = (x-camera[0])*delta[:, 1]-(y-camera[1])*delta[:, 0]
        with np.errstate(invalid="ignore", divide="ignore"):
            t, s = a/det, b/det
        clear &= ~((t > .0001) & (t < 1) & (s >= 0) & (s <= 1))
    return clear


def project_visible(floor, reference, pairs, features):
    """Only mark a cell observed if its centre and four corners agree in one view."""
    from .place_segmentation import FLOOR

    n = 48
    rows, cols = np.indices((n, n))
    centres = np.column_stack((cols.ravel(), rows.ravel())) + .5
    taps = np.array([[0., 0.], [-.5, -.5], [.5, -.5], [.5, .5], [-.5, .5]])
    uv = ((centres[:, None, :] + taps) / n).reshape(-1, 2)
    width = floor.right-floor.left
    points = (uv * (width, floor.rear) + (floor.left, 0)) @ floor.axes + floor.normal
    edges = list(_occlusions(features))
    visible = np.zeros(n*n, bool)
    views = [(reference, floor.k, np.zeros(3), np.eye(3))]
    for view, pair in pairs:
        if pair.floor and floor.normal @ pair.floor.normal >= .996:
            views.append((view, pair.source_k, pair.pose.translation/pair.floor.height, pair.rotation))
    for view, k, camera, rotation in views:
        labels = view.structure.labels
        if labels is None:
            continue
        h, w = labels.shape
        xyz = (points-camera) @ rotation @ k.T
        pixels = xyz[:, :2]/np.maximum(xyz[:, 2:], 1e-6)
        inside = (xyz[:, 2] > .05) & (pixels >= 0).all(1) & (pixels < 1).all(1)
        x, y = (pixels[inside] * (w, h)).astype(int).T
        inside[inside] = labels[y, x] == FLOOR
        if edges:
            origin = (floor.axes @ camera - (floor.left, 0))/(width, floor.rear)
            inside &= _clear(uv, origin, edges)
        visible |= inside.reshape(-1, len(taps)).all(1)
    return visible.reshape(n, n)


def _runs(grid, width, depth):
    """Coalesce adjacent cells so the saved overlay stays small."""
    h, w = grid.shape
    active = {}
    for row, line in enumerate([*grid, np.zeros(w, bool)]):
        ends = np.flatnonzero(np.diff(np.r_[False, line, False])).tolist()
        runs = set(zip(ends[::2], ends[1::2], strict=True))
        for left, right in sorted(set(active)-runs):
            start = active.pop((left, right))
            yield box(width*left/w, depth*start/h, width*right/w, depth*row/h)
        for key in runs:
            active.setdefault(key, row)


def _parts(geom):
    if geom.is_empty or geom.area < 1e-8:
        return
    if not isinstance(geom, Polygon):
        for part in geom.geoms:
            yield from _parts(part)
        return
    if geom.interiors:
        # Split through the middle of a hole rather than filling it with hatching.
        x, y, u, v = geom.bounds
        holes = sorted((p.bounds[0]+p.bounds[2])/2 for p in geom.interiors)
        mid = holes[len(holes)//2]
        for slab in (box(x, y, mid, v), box(mid, y, u, v)):
            yield from _parts(geom.intersection(slab))
        return
    yield list(orient(geom, 1).exterior.coords[:-1])


def outline_kind(shell):
    if not isinstance(shell, Polygon) or shell.interiors:
        return "other"
    ring = shell.simplify(.01).exterior.coords
    if any(min(abs(a-c), abs(b-d)) > .01 for (a, b), (c, d) in pairwise(ring)):
        return "other"
    if len(ring) == 5:
        return "rectangle"
    if len(ring) == 7:
        return "l"
    if len(ring) == 9 and isinstance(box(*shell.bounds).difference(shell), Polygon):
        return "u"
    return "other"


def coverage(floor, scene, has_plan: bool):
    shell = unary_union([Polygon(room.boundary) for room in floor.spaces])
    solids = [footprint_polygon(f.footprint) for f in [*floor.columns, *floor.fixed_objects]]
    surface = shell.difference(unary_union(solids)) if solids else shell
    visible = scene.visible if scene and not has_plan else None
    if visible is None:
        unseen = list(_parts(surface))
    else:
        _, _, width, depth = shell.bounds
        unseen = [part for region in _runs(~visible, width, depth)
                  for part in _parts(surface.intersection(region))]
    missing = sum(Polygon(ring).area for ring in unseen)
    fraction = max(0., 1-missing/surface.area) if surface.area else 0.
    return {
        "method": "plan" if has_plan else "floor" if visible is not None else "unregistered",
        "visible_percent": min(99.9, round(100*fraction, 1)) if unseen else 100.,
        "unseen": unseen, "shape": outline_kind(shell), "rooms": len(floor.spaces),
        "columns": len(floor.columns), "connections": sum(o.connects_to not in (None, "outside")
                                                      and o.passable for o in floor.openings),
        "partitions": sum(o.kind == "partition" for o in floor.fixed_objects),
    }
