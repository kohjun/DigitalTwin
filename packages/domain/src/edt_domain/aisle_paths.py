"""Measure perpendicular clearance along a drawn polyline on the compiled walking surface."""

from __future__ import annotations

from typing import Literal

import numpy as np
from shapely import get_coordinates
from shapely.geometry import LineString, Point
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .geometry import polygon_parts
from .schema import AislePath, Doc, Point as Coord

EPS = 1e-9


class AisleMeasurement(Doc):
    id: str
    status: Literal["measured", "blocked", "unavailable"]
    width_m: float | None = None
    meets_minimum: bool | None = None
    along_m: float | None = None
    at: Coord | None = None
    left: Coord | None = None
    right: Coord | None = None


def _boundary_edges(region: BaseGeometry) -> np.ndarray:
    edges = []
    for polygon in polygon_parts(region):
        for ring in (polygon.exterior, *polygon.interiors):
            coords = np.asarray(ring.coords)
            edges.append(np.stack((coords[:-1], coords[1:]), axis=1))
    return np.concatenate(edges)


def _section(edges, start, end):
    origin = np.asarray(start)
    delta = np.asarray(end) - origin
    length = np.linalg.norm(delta)
    forward = delta / length
    normal = np.array([-forward[1], forward[0]])
    relative = edges - origin
    u, v = relative @ forward, relative @ normal
    # Between projected vertices the two nearest boundary edges cannot switch,
    # and their gap varies linearly. Vertices include isolated narrow corners.
    events = np.unique(np.concatenate(([0, length], u[(u > 0) & (u < length)])))
    stations = np.empty(2 * len(events) - 1)
    stations[::2], stations[1::2] = events, (events[:-1] + events[1:]) / 2
    lower = np.full(stations.size, -np.inf)
    upper = np.full(stations.size, np.inf)
    starts = stations.searchsorted(u.min(axis=1) - EPS)
    stops = stations.searchsorted(u.max(axis=1) + EPS, side="right")
    for i in np.flatnonzero(stops > starts):
        section = slice(starts[i], stops[i])
        ua, ub = u[i]
        va, vb = v[i]
        if abs(ub - ua) <= EPS:
            # A face parallel to the section can coincide with the measuring line.
            if max(va, vb) < 0:
                lower[section] = np.maximum(lower[section], max(va, vb))
            if min(va, vb) > 0:
                upper[section] = np.minimum(upper[section], min(va, vb))
        else:
            values = va + (vb - va) * np.clip((stations[section] - ua) / (ub - ua), 0, 1)
            np.maximum(lower[section], values, out=lower[section], where=values < 0)
            np.minimum(upper[section], values, out=upper[section], where=values > 0)
    widths = upper - lower
    best = widths.min()
    indices = np.flatnonzero(np.isclose(widths, best, rtol=0, atol=EPS))
    # On a constant-width stretch show a section inside the opening, clear of jambs.
    i = next((n for n in indices if n % 2 == 1), indices[0])
    center = origin + forward * stations[i]
    return widths[i], stations[i], center, center + normal * upper[i], center + normal * lower[i]


def _measure(path: AislePath, region, boundary, edges, minimum) -> AisleMeasurement:
    travelled = 0.0
    best = None
    for start, end in zip(path.points, path.points[1:]):
        line = LineString([start, end])
        if not region.contains(Point(start)):
            return AisleMeasurement(id=path.id, status="blocked", at=start, along_m=round(travelled, 6))
        if line.intersects(boundary):
            hits = get_coordinates(line.intersection(boundary))
            distance = min(line.project(Point(point)) for point in hits)
            at = line.interpolate(distance)
            return AisleMeasurement(id=path.id, status="blocked", at=(at.x, at.y), along_m=round(travelled + distance, 6))
        width, distance, center, left, right = _section(edges, start, end)
        if best is None or width < best[0] - EPS:
            best = (width, travelled + distance, center, left, right)
        travelled += line.length
    width, along, center, left, right = best
    return AisleMeasurement(id=path.id, status="measured", width_m=round(width, 6),
                           meets_minimum=bool(width + EPS >= minimum), along_m=round(along, 6),
                           at=center.tolist(), left=left.tolist(), right=right.tolist())


def measure_paths(paths: list[AislePath], region: BaseGeometry | None, minimum: float) -> list[AisleMeasurement]:
    if not paths:
        return []
    # Clipping can leave touching line segments or points alongside usable floor.
    if region is not None and region.geom_type not in ("Polygon", "MultiPolygon"):
        region = unary_union(polygon_parts(region))
    if region is None or region.is_empty:
        return [AisleMeasurement(id=p.id, status="unavailable") for p in paths]
    edges = _boundary_edges(region)
    boundary = region.boundary
    return [_measure(path, region, boundary, edges, minimum) for path in paths]
