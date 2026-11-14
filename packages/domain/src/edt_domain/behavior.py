"""행사 유형별 행동 모델 보정 (docs/04-simulation-design.md 6절 행사 유형 템플릿).

v1은 현장에서 직접 셀 수 있는 값만 보정합니다: 시설 유형별 방문율과 서비스(체류) 시간.
보행 속도, 목적지 선택 계수(β), 인내 시간은 집계 측정만으로는 분리할 수 없어 템플릿 값을 유지합니다.
"""

from __future__ import annotations

import statistics

from pydantic import Field

from .observations import ObservationSet, checkin_total, fit_duration
from .schema import Doc, FixedDist, LayoutDoc, TriangularDist

MIN_VISIT_FACILITIES = 1
MIN_FUNNEL_BOOTHS = 2
MIN_GROUP_SAMPLES = 30


class TypeCalibration(Doc):
    visit_probability: float | None = None
    duration_s: TriangularDist | FixedDist | None = None
    facilities: int = 0
    samples: int = 0


class DiscoveryCalibration(Doc):
    """부스 깔때기 실측으로 정한 값(B3). 방문율은 '본 사람 중 들어간 비율'입니다."""

    stop_rate: float | None = None
    visit_given_exposure: float | None = None
    booths: int = 0


class ProfileCalibration(Doc):
    stay_min: TriangularDist | FixedDist | None = None
    samples: int = 0


class BehaviorParams(Doc):
    types: dict[str, TypeCalibration]
    discovery: DiscoveryCalibration | None = None
    # 참가자 유형 ID별 체류 시간(분)
    profiles: dict[str, ProfileCalibration] = Field(default_factory=dict)
    # 일행 크기 분포(모든 유형 공통, 표본이 MIN_GROUP_SAMPLES 이상일 때)
    group_size: dict[str, float] | None = None


def calibrate(observations: ObservationSet, layout: LayoutDoc) -> tuple[BehaviorParams, list[str]]:
    """실측으로 유형별 값을 정합니다. 무엇을 보정하지 못했는지 함께 돌려줍니다."""
    notes: list[str] = []
    total = checkin_total(observations)
    if total == 0:
        notes.append("입장 기록이 없어 방문율을 계산하지 못했습니다")
    by_type: dict[str, list] = {}
    for item in layout.objects:
        if item.service is not None:
            by_type.setdefault(item.type, []).append(item)

    types: dict[str, TypeCalibration] = {}
    for kind, items in sorted(by_type.items()):
        rates = []
        samples: list[float] = []
        for item in items:
            visitors = observations.of("visitor_count", item.id)
            if visitors and total > 0 and kind != "reception":
                rates.append(min(1.0, sum(o.value for o in visitors) / total))
            samples += [o.value for o in observations.of("service_time", item.id)]
        visit = round(statistics.fmean(rates), 3) if len(rates) >= MIN_VISIT_FACILITIES else None
        duration = fit_duration(samples)
        if visit is None and duration is None:
            continue
        types[kind] = TypeCalibration(visit_probability=visit, duration_s=duration, facilities=len(items), samples=len(samples))
    if any(t.visit_probability is not None for t in types.values()):
        notes.append("방문율은 이용 인원을 입장 인원으로 나눈 값이라 재방문이 섞여 있으면 높게 나옵니다")
    discovery = _calibrate_discovery(observations, notes)
    profiles = {}
    for profile_id in sorted({o.target_ref for o in observations.of("stay_time") if o.target_ref}):
        stays = [o.value for o in observations.of("stay_time", profile_id)]
        fitted = fit_duration(stays)
        if fitted is not None:
            profiles[profile_id] = ProfileCalibration(stay_min=fitted, samples=len(stays))
    groups = [int(o.value) for o in observations.observations if o.kind == "group_size" and o.value >= 1]
    group_size = None
    if len(groups) >= MIN_GROUP_SAMPLES:
        group_size = {str(size): round(groups.count(size) / len(groups), 3) for size in sorted(set(groups))}
    elif groups:
        notes.append(f"일행 크기 표본이 {len(groups)}팀이라 {MIN_GROUP_SAMPLES}팀 이상일 때 반영합니다")
    if not types and discovery is None and not profiles and group_size is None:
        notes.append("보정할 측정값이 없습니다. 시설별 이용 인원이나 서비스 시간을 입력하세요")
    return BehaviorParams(types=types, discovery=discovery, profiles=profiles, group_size=group_size), notes


def _calibrate_discovery(observations: ObservationSet, notes: list[str]) -> DiscoveryCalibration | None:
    """본 인원·멈춘 인원·이용 인원을 모두 잰 부스로 멈춤률과 '본 사람 중 들어간 비율'을 정합니다."""
    exposed = stopped = visited = 0.0
    booths = 0
    for object_id in sorted({o.target_ref for o in observations.of("booth_exposed")}):
        seen = sum(o.value for o in observations.of("booth_exposed", object_id))
        stops = sum(o.value for o in observations.of("booth_stopped", object_id))
        visits = sum(o.value for o in observations.of("visitor_count", object_id))
        if seen <= 0 or not observations.of("booth_stopped", object_id):
            continue
        exposed += seen
        stopped += stops
        visited += visits
        booths += 1
    if booths == 0:
        return None
    if booths < MIN_FUNNEL_BOOTHS:
        notes.append(f"깔때기를 잰 부스가 {booths}곳이라 {MIN_FUNNEL_BOOTHS}곳 이상이면 더 믿을 만합니다")
    return DiscoveryCalibration(stop_rate=round(min(1.0, stopped / exposed), 3), visit_given_exposure=round(min(1.0, visited / exposed), 3), booths=booths)
