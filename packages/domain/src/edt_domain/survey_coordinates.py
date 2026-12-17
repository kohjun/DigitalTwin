"""Fit surveyed stations to a local plan using a known point and a grid bearing."""

from functools import lru_cache
from math import cos, hypot, radians, sin
from typing import Literal

from pyproj import CRS, Transformer
from pyproj.exceptions import ProjError
from scipy.spatial import cKDTree
from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon

from .schema import SiteSurveyDraft, SiteSurveyPreview, SurveyCRS, SurveyDraft, SurveyPreview, SurveyReference, TerrainSurvey
from .terrain import triangulate_survey

GPS = "EPSG:4326"
UNIFIED = "EPSG:5179"
CORNER_TOLERANCE_M = 0.02
# GPS exports carry ten decimal places. Limit edge corrections to rounding scale.
EDGE_ROUNDOFF_M = 0.00002


@lru_cache(maxsize=9)
def transformer(source, target):
    return Transformer.from_crs(source, target, always_xy=True, allow_ballpark=False)


@lru_cache(maxsize=3)
def extent(crs):
    return CRS(crs).area_of_use.bounds


def convert(point, source, target):
    try:
        return transformer(source, target).transform(*point, errcheck=True)
    except ProjError as error:
        raise ValueError("좌표 변환 범위를 벗어났습니다. 좌표계와 열 순서를 확인하세요.") from error


def check_extent(point, source, grid):
    lon, lat = convert(point, source, GPS)
    for crs in {grid, source}:
        west, south, east, north = extent(crs)
        if not (west <= lon <= east and south <= lat <= north):
            raise ValueError(f"{crs} 적용 지역을 벗어났습니다. 동·북 좌표 또는 경도·위도 순서를 확인하세요.")


class SiteGrid:
    def __init__(self, ref: SurveyReference):
        self.crs = UNIFIED if ref.crs == GPS else ref.crs
        check_extent(ref.anchor, ref.crs, self.crs)
        self.east, self.north = convert(ref.anchor, ref.crs, self.crs)
        self.x, self.y = ref.local_m
        angle = radians(ref.rotation_deg)
        self.c, self.s = cos(angle), sin(angle)

    def to_local(self, point, source):
        check_extent(point, source, self.crs)
        e, n = convert(point, source, self.crs)
        de, dn = e - self.east, n - self.north
        return self.x + de*self.c + dn*self.s, self.y - de*self.s + dn*self.c

    def from_local(self, point, target):
        dx, dy = point[0] - self.x, point[1] - self.y
        en = (self.east + dx*self.c - dy*self.s, self.north + dx*self.s + dy*self.c)
        result = convert(en, self.crs, target)
        check_extent(result, target, self.crs)
        return result


def fit_edge_stations(boundary, points, corners):
    polygon = Polygon(boundary)
    if not polygon.is_valid or polygon.area == 0:
        raise ValueError("측량 경계는 면적이 있는 단순 다각형이어야 합니다")
    edges = [LineString((a, b)) for a, b in zip(boundary, boundary[1:] + boundary[:1]) if a != b]
    tree = STRtree(edges)
    maximum = 0.0
    for index, (x, y, z) in enumerate(points):
        if index in corners:
            continue
        p = Point(x, y)
        edge = edges[tree.nearest(p)]
        distance = edge.distance(p)
        if distance > EDGE_ROUNDOFF_M or edge.covers(p):
            continue
        foot = edge.interpolate(edge.project(p))
        rounded = Point(round(foot.x, 5), round(foot.y, 5))
        if edge.covers(rounded) and rounded.distance(p) <= EDGE_ROUNDOFF_M:
            foot = rounded
        elif not edge.covers(foot):
            # A diagonal between binary floats may have no exactly representable nearby edge point.
            (ax, ay), (bx, by) = edge.coords
            inset = (1 if polygon.exterior.is_ccw else -1) * EDGE_ROUNDOFF_M / edge.length
            foot = Point(foot.x - (by-ay)*inset, foot.y + (bx-ax)*inset)
        if not polygon.covers(foot):
            raise ValueError("경계선 위 측량점의 위치를 확인하세요.")
        maximum = max(maximum, foot.distance(p))
        points[index] = (foot.x, foot.y, z)
    return maximum


def preview_survey(draft: SurveyDraft) -> SurveyPreview:
    points = draft.points
    adjustment = None
    edge_adjustment = None
    if draft.frame:
        grid = SiteGrid(draft.frame.reference)
        points = [(*grid.to_local((x, y), draft.frame.crs), z) for x, y, z in points]
        tree = cKDTree([(x, y) for x, y, _ in points])
        used = set()
        adjustment = 0.0
        for number, (x, y) in enumerate(draft.boundary, 1):
            matches = tree.query_ball_point((x, y), CORNER_TOLERANCE_M)
            if len(matches) != 1 or matches[0] in used:
                raise ValueError(f"도면 모서리 {number}의 2cm 이내에 대응하는 측량점 하나가 필요합니다. 기준점과 회전각을 확인하세요.")
            index = matches[0]
            used.add(index)
            px, py, z = points[index]
            adjustment = max(adjustment, hypot(px-x, py-y))
            points[index] = (x, y, z)
        edge_adjustment = fit_edge_stations(draft.boundary, points, used)
    return SurveyPreview(points=points, faces=triangulate_survey(draft.boundary, points),
                         max_corner_adjustment_m=adjustment, max_edge_adjustment_m=edge_adjustment)


def preview_site(draft: SiteSurveyDraft) -> SiteSurveyPreview:
    """The input perimeter supplies the footprint, including inward corners, in field order."""
    indices = draft.boundary_indices
    if max(indices) >= len(draft.points) or len(indices) != len(set(indices)):
        raise ValueError("경계점 번호는 측량점 목록 안에서 한 번씩만 지정하세요.")
    points = draft.points
    if draft.frame:
        grid = SiteGrid(draft.frame.reference)
        points = [(*grid.to_local((x, y), draft.frame.crs), z) for x, y, z in points]
    boundary = [points[i][:2] for i in indices]
    if any(abs(v) > (2**53 - 1) / 1000 for xy in boundary for v in xy):
        raise ValueError("도면 원점과 좌표계를 확인하세요. 경계 좌표를 밀리미터 단위로 표현할 수 없습니다.")
    area = Polygon(boundary)
    if not area.is_valid or not area.exterior.is_simple or area.area <= 1e-8:
        raise ValueError("부지 둘레를 따라 경계점을 순서대로 입력하세요. 경계가 교차하거나 면적이 없습니다.")
    if not area.exterior.is_ccw:
        boundary = [boundary[0], *reversed(boundary[1:])]
    if draft.frame:
        fit_edge_stations(boundary, points, set(indices))
    survey = TerrainSurvey(points=points, faces=triangulate_survey(boundary, points))
    return SiteSurveyPreview(boundary=boundary, survey=survey, area_m2=area.area)


def survey_csv(points, reference: SurveyReference | None, target: SurveyCRS | Literal["local"], elevation_m: float, boundary=None) -> str:
    grid = None
    if target != "local":
        if reference is None:
            raise ValueError("층 도면의 측량 기준점을 먼저 적용하세요.")
        grid = SiteGrid(reference)
    digits = 10 if target == GPS else 6
    lines = ["x,y,z" if target == "local" else "lon,lat,z" if target == GPS else "e,n,z"]
    stations = [("", p) for p in points]
    if boundary is not None:
        by_xy = {p[:2]: p for p in points}
        corners = set(boundary)
        stations = [("boundary,", by_xy[xy]) for xy in boundary]
        stations.extend(("interior,", p) for p in points if p[:2] not in corners)
        lines[0] = "role," + lines[0]
    for role, (x, y, z) in stations:
        first, second = grid.from_local((x, y), target) if grid else (x, y)
        lines.append(f"{role}{first:.{digits}f},{second:.{digits}f},{z + elevation_m:.9f}")
    return "\r\n".join(lines) + "\r\n"
