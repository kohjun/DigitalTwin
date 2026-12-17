"""Triangulate local XYZ survey stations without interpolating outside the site's boundary."""

from collections import Counter
from functools import lru_cache
from math import hypot, isfinite, sqrt

import numpy as np
from scipy.spatial import Delaunay, QhullError
from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union
from trimesh.creation import triangulate_polygon


def survey_area(boundary, points):
    if not all(isfinite(v) for p in boundary for v in p):
        raise ValueError("측량 경계의 좌표는 유한한 수여야 합니다")
    area = Polygon(boundary)
    xy = [p[:2] for p in points]
    if not area.is_valid or not isfinite(area.area) or area.area <= 1e-8:
        raise ValueError("측량 경계는 면적이 있는 단순 다각형이어야 합니다")
    if len(set(xy)) != len(points):
        raise ValueError("같은 X·Y 좌표의 측량점이 중복됩니다")
    if not set(boundary).issubset(xy):
        raise ValueError("바닥면의 모든 모서리에 해당하는 X·Y·Z 측량점을 포함하세요")
    if any(not area.covers(Point(p)) for p in xy):
        raise ValueError("바닥면 경계 밖의 측량점이 있습니다")
    return area


def orient_face(points, ids):
    i, j, k = map(int, ids)
    a, b, c = (points[n] for n in (i, j, k))
    cross = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
    return (i, j, k) if cross > 0 else (i, k, j)


def triangulate_survey(boundary, points):
    area = survey_area(boundary, points)
    xy = np.asarray([p[:2] for p in points])

    def delaunay(indices):
        if len(indices) == 3:
            return [orient_face(points, indices)]
        try:
            simplices = Delaunay(xy[indices]).simplices
        except QhullError as exc:
            raise ValueError("측량점 간격과 좌표 정밀도를 확인하세요") from exc
        return [orient_face(points, row) for row in np.asarray(indices)[simplices]]

    faces = delaunay(list(range(len(points))))
    if any(not area.covers(Polygon(xy[list(f)])) for f in faces):
        # Preserve concave boundary edges. Adjacent patches include the same stations on their seam.
        base, base_faces = triangulate_polygon(area, engine="earcut")
        faces = []
        stations = STRtree([Point(p) for p in xy])
        for row in base_faces:
            patch = Polygon(base[row])
            ids = sorted(stations.query(patch, predicate="covers"))
            faces.extend(delaunay(ids))
    validate_mesh(tuple(boundary), tuple(points), tuple(faces))
    return faces


@lru_cache(maxsize=32)
def validate_mesh(boundary, points, faces):
    area = survey_area(boundary, points)
    edges = Counter()
    polygons = []
    used = set()
    for face in faces:
        if min(face) < 0 or max(face) >= len(points) or len(set(face)) != 3:
            raise ValueError("측량 삼각망의 점 번호를 확인하세요")
        poly = Polygon([points[i][:2] for i in face])
        if not poly.exterior.is_ccw or poly.area <= 1e-10:
            raise ValueError("측량 삼각형의 방향이나 면적을 확인하세요")
        polygons.append(poly)
        used.update(face)
        edges.update(zip(face, face[1:] + face[:1]))
    if len(used) != len(points):
        raise ValueError("삼각망에 연결되지 않은 측량점이 있습니다")
    for (a, b), count in edges.items():
        if count != 1 or (
            (b, a) not in edges and not area.boundary.covers(LineString([points[a][:2], points[b][:2]]))
        ):
            raise ValueError("측량 삼각망의 경계가 이어지지 않습니다")
    if not unary_union(polygons).equals(area):
        raise ValueError("측량 삼각망이 바닥면 경계를 채우지 않습니다")


def plane(vertices):
    (x, y, z), (x1, y1, z1), (x2, y2, z2) = vertices
    dx, dy, dz = x1 - x, y1 - y, z1 - z
    ex, ey, ez = x2 - x, y2 - y, z2 - z
    det = dx * ey - dy * ex
    a, b = (dz * ey - dy * ez) / det, (dx * ez - dz * ex) / det
    return a, b, z - a * x - b * y


@lru_cache(maxsize=32)
def survey_patches(points, faces):
    patches = []
    for face in faces:
        vertices = [points[i] for i in face]
        patches.append((Polygon([p[:2] for p in vertices]), plane(vertices)))
    return patches, STRtree([poly for poly, _ in patches])


def circle_contacts(center, radius, vertices, poly, a, b):
    """Extrema on a triangle intersected with a true disk, including tangencies."""
    x, y = center
    grade = hypot(a, b)
    peak = (x + radius * a / grade, y + radius * b / grade) if grade else center
    if poly.covers(Point(peak)):
        yield peak
    for start, end in zip(vertices, vertices[1:] + vertices[:1]):
        sx, sy = start[0] - x, start[1] - y
        if hypot(sx, sy) <= radius:
            yield start[:2]
        dx, dy = end[0] - start[0], end[1] - start[1]
        length2 = dx * dx + dy * dy
        mid = -(sx * dx + sy * dy) / length2
        dist2 = (sx + mid * dx) ** 2 + (sy + mid * dy) ** 2
        if dist2 <= radius**2 + 1e-12:
            half = sqrt(max(0, radius**2 - dist2) / length2)
            for t in (mid - half, mid + half):
                if 0 <= t <= 1:
                    yield start[0] + t * dx, start[1] + t * dy
