"""실측 대조와 공간 등급 산정. 규칙은 docs/03-data-model.md 6절을 따릅니다."""

from __future__ import annotations

import math
from typing import Literal

from pydantic import Field
from shapely.geometry import LineString, Polygon

from .compiler import Issue
from .schema import Doc, Floor, Point, RectFootprint, Size, SurveyReference, VenueGeometry

SCALE_AXIS_LIMIT = 0.02
# 바깥 치수(span)를 공간 가로·세로 실측으로 인정하는 기준
AXIS_COVER_TOL_M = 0.05
AXIS_WALL_ALLOWANCE_M = 1.0
AXIS_MAX_OFFSET_M = 1.0
Tier = Literal["basic", "standard"]


class Calibration(Doc):
    """도면 이미지 위 두 점(픽셀)과 그 사이의 실제 길이."""

    p1: Point
    p2: Point
    real_m: float = Field(gt=0)


class Underlay(Doc):
    asset_id: str
    image_size: Size
    opacity: float = 0.6


class Confirmations(Doc):
    fixtures_reviewed: bool = False
    no_corridors: bool = False


class EditorState(Doc):
    survey_reference: SurveyReference | None = Field(default=None, exclude_if=lambda value: value is None)
    underlay: Underlay | None = None
    calibrations: list[Calibration] = Field(default_factory=list)
    confirmations: Confirmations = Field(default_factory=Confirmations)


class MeasurementInput(Doc):
    target_ref: str
    measured_m: float = Field(gt=0)
    method: Literal["tape", "laser", "lidar", "drawing"] = "tape"


class Residual(Doc):
    target_ref: str
    measured_m: float
    modelled_m: float | None
    residual_m: float | None
    tolerance_m: float
    ok: bool


class QualityCheck(Doc):
    id: str
    tier: Tier
    label: str
    ok: bool


class QualityReport(Doc):
    tier: Tier | None
    checks: list[QualityCheck]
    residuals: list[Residual]
    max_residual_m: float | None


def tolerance_for(measured_m: float) -> float:
    return max(0.05, 0.01 * measured_m)


def resolve_target(venue: VenueGeometry, ref: str) -> float | None:
    """제어 치수 참조를 현재 모델의 값으로 바꿉니다. 대상이 없으면 None입니다."""
    floor = venue.floors[0]
    match ref.split("/"):
        case ["space", space_id, "edge", index]:
            space = next((s for s in floor.spaces if s.id == space_id), None)
            i = int(index)
            if space is None or not 0 <= i < len(space.boundary):
                return None
            return math.dist(space.boundary[i], space.boundary[(i + 1) % len(space.boundary)])
        case ["space", space_id, "ceiling"]:
            space = next((s for s in floor.spaces if s.id == space_id), None)
            return space.ceiling_m if space else None
        case ["opening", opening_id, "width"]:
            opening = next((o for o in floor.openings if o.id == opening_id), None)
            return opening.width_m if opening else None
        case ["column", column_id, "size", axis]:
            column = next((c for c in floor.columns if c.id == column_id), None)
            if column is None or not isinstance(column.footprint, RectFootprint):
                return None
            return column.footprint.size[int(axis)]
        case ["span", coords]:
            values = [float(v) for v in coords.split(",")]
            if len(values) != 4:
                return None
            return math.dist(values[:2], values[2:])
    return None


def _span_across(boundary: list[Point], ref: str) -> tuple[float, float] | None:
    """span이 공간 전체 폭을 가로지르는 바깥 치수면 그 방향을 돌려줍니다.

    도면의 전체 치수는 벽 바깥면 사이 길이라 안쪽 변과 길이가 다릅니다. 다음을 모두 만족하면
    그 방향의 전체 실측으로 인정합니다.
    - 공간을 그 방향으로 투영한 범위를 span이 덮는다(양 끝 AXIS_COVER_TOL_M 이내).
    - 덮고 남는 길이가 양쪽 벽 두께 합 정도(AXIS_WALL_ALLOWANCE_M 이하)다. 옆 실까지 덮는 치수는 제외.
    - span 선이 공간 경계에서 AXIS_MAX_OFFSET_M 안에 있다(치수 기준점은 벽 위에 찍힘).
    """
    match ref.split("/"):
        case ["span", coords]:
            try:
                x1, y1, x2, y2 = (float(v) for v in coords.split(","))
            except ValueError:
                return None
        case _:
            return None
    length = math.dist((x1, y1), (x2, y2))
    if length <= 0:
        return None
    u = ((x2 - x1) / length, (y2 - y1) / length)
    along = [p[0] * u[0] + p[1] * u[1] for p in boundary]
    low, high = min(along), max(along)
    start, end = sorted((x1 * u[0] + y1 * u[1], x2 * u[0] + y2 * u[1]))
    covers = start <= low + AXIS_COVER_TOL_M and end >= high - AXIS_COVER_TOL_M
    snug = length - (high - low) <= AXIS_WALL_ALLOWANCE_M
    near = Polygon(boundary).exterior.distance(LineString([(x1, y1), (x2, y2)])) <= AXIS_MAX_OFFSET_M
    return u if covers and snug and near else None


def _measured_both_axes(floor: Floor, refs: set[str]) -> bool:
    """가장 큰 공간에서 서로 평행하지 않은 두 방향이 실측됐는지 확인합니다.

    공간의 변 실측, 또는 공간 전체를 가로지르는 바깥 치수(span)를 인정합니다.
    """
    if not floor.spaces:
        return False
    space = max(floor.spaces, key=lambda s: Polygon(s.boundary).area)
    count = len(space.boundary)
    directions = []
    for i in range(count):
        if f"space/{space.id}/edge/{i}" in refs:
            a, b = space.boundary[i], space.boundary[(i + 1) % count]
            length = math.dist(a, b) or 1.0
            directions.append(((b[0] - a[0]) / length, (b[1] - a[1]) / length))
    directions += [u for ref in refs if (u := _span_across(space.boundary, ref)) is not None]
    return any(abs(u[0] * v[1] - u[1] * v[0]) > 0.5 for u in directions for v in directions)


def assess(
    venue: VenueGeometry, measurements: list[MeasurementInput], editor: EditorState | None = None
) -> tuple[QualityReport, list[Issue]]:
    """실측 잔차와 입력 완성도로 등급을 계산합니다. 호스트가 등급을 고르지 않습니다."""
    editor = editor or EditorState()
    floor = venue.floors[0]
    refs = {m.target_ref for m in measurements}
    issues: list[Issue] = []

    residuals: list[Residual] = []
    for m in measurements:
        modelled = resolve_target(venue, m.target_ref)
        limit = tolerance_for(m.measured_m)
        residual = None if modelled is None else abs(modelled - m.measured_m)
        ok = residual is not None and residual <= limit
        residuals.append(
            Residual(
                target_ref=m.target_ref,
                measured_m=m.measured_m,
                modelled_m=None if modelled is None else round(modelled, 4),
                residual_m=None if residual is None else round(residual, 4),
                tolerance_m=round(limit, 4),
                ok=ok,
            )
        )
        if not ok:
            detail = "대상이 없습니다" if residual is None else f"모델 {modelled:.3f}m, 실측 {m.measured_m:.3f}m"
            issues.append(Issue("G-04", "warning", f"제어 치수 허용 오차 초과: {detail}", m.target_ref))

    doors = [o for o in floor.openings if o.kind == "door" and o.passable]
    roles = {r for o in floor.openings for r in o.roles}
    ok_residuals = bool(residuals) and all(r.ok for r in residuals)
    span_measured = any(r.startswith("span/") for r in refs)
    basic = [
        QualityCheck(id="dims", tier="basic", label="가장 큰 공간의 가로·세로 실측", ok=_measured_both_axes(floor, refs)),
        QualityCheck(id="main_entrance", tier="basic", label="주 출입구 위치", ok="main_entrance" in roles),
    ]
    standard = [
        QualityCheck(
            id="ceiling",
            tier="standard",
            label="실내 공간의 천장 높이 실측",
            ok=bool(floor.spaces) and all(f"space/{s.id}/ceiling" in refs for s in floor.spaces if not s.is_outdoor),
        ),
        QualityCheck(
            id="door_widths",
            tier="standard",
            label="사용하는 모든 문의 폭 실측",
            ok=bool(doors) and all(f"opening/{o.id}/width" in refs for o in doors),
        ),
        QualityCheck(
            id="fixtures", tier="standard", label="기둥·고정 시설 확인", ok=editor.confirmations.fixtures_reviewed
        ),
        QualityCheck(
            id="corridors",
            tier="standard",
            label="주요 통로 폭 실측 (통로가 없으면 확인)",
            ok=span_measured or editor.confirmations.no_corridors,
        ),
        QualityCheck(id="emergency", tier="standard", label="비상구 위치", ok="emergency_exit" in roles),
        QualityCheck(id="residuals", tier="standard", label="제어 치수 대조 통과", ok=ok_residuals),
    ]

    tier: Tier | None = None
    if all(c.ok for c in basic):
        tier = "standard" if all(c.ok for c in standard) else "basic"
    known = [r.residual_m for r in residuals if r.residual_m is not None]
    report = QualityReport(
        tier=tier, checks=[*basic, *standard], residuals=residuals, max_residual_m=max(known) if known else None
    )
    issues += check_scale(editor)
    return report, issues


def calibration_scales(calibrations: list[Calibration]) -> tuple[float | None, float | None]:
    """가로·세로 첫 기준선의 미터/픽셀. 나머지 기준선은 검산용입니다."""
    scale_x = scale_y = None
    for c in calibrations:
        dx, dy = abs(c.p2[0] - c.p1[0]), abs(c.p2[1] - c.p1[1])
        scale = c.real_m / (math.hypot(dx, dy) or 1.0)
        if dx >= dy and scale_x is None:
            scale_x = scale
        elif dy > dx and scale_y is None:
            scale_y = scale
    return scale_x, scale_y


def check_scale(editor: EditorState) -> list[Issue]:
    scale_x, scale_y = calibration_scales(editor.calibrations)
    if scale_x is None or scale_y is None:
        return []
    difference = abs(scale_x - scale_y) / max(scale_x, scale_y)
    if difference <= SCALE_AXIS_LIMIT:
        return []
    return [Issue("G-05", "warning", f"가로·세로 배율이 {difference:.1%} 다릅니다. 도면 사진이 기울어졌을 수 있습니다")]
