"""행사 유형별 행동 모델 보정 (docs/04-simulation-design.md 6절 행사 유형 템플릿).

v1은 현장에서 직접 셀 수 있는 값만 보정합니다: 시설 유형별 방문율과 서비스(체류) 시간.
보행 속도, 목적지 선택 계수(β), 인내 시간은 집계 측정만으로는 분리할 수 없어 템플릿 값을 유지합니다.
"""

from __future__ import annotations

import statistics

from .observations import ObservationSet, checkin_total, fit_duration
from .schema import Doc, FixedDist, LayoutDoc, TriangularDist

MIN_VISIT_FACILITIES = 1


class TypeCalibration(Doc):
    visit_probability: float | None = None
    duration_s: TriangularDist | FixedDist | None = None
    facilities: int = 0
    samples: int = 0


class BehaviorParams(Doc):
    types: dict[str, TypeCalibration]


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
    if not types:
        notes.append("보정할 측정값이 없습니다. 시설별 이용 인원이나 서비스 시간을 입력하세요")
    return BehaviorParams(types=types), notes
