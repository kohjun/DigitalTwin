"""현장 측정값 (docs/01-project-plan.md 6절, docs/03-data-model.md `actual_observation`).

집계값만 받습니다. 개인을 알아볼 수 있는 정보(이름, 얼굴, 기기 식별자)는 형식에 들어갈 자리가 없습니다.
"""

from __future__ import annotations

import statistics
from typing import Literal

from pydantic import Field, model_validator

from .results import percentile
from .schema import Bin, Clock, Doc, FixedDist, TriangularDist, clock_to_s

ObservationKind = Literal[
    "checkin_count",
    "queue_count",
    "service_time",
    "wait_time",
    "visitor_count",
    "zone_count",
    "booth_exposed",
    "booth_stopped",
    "session_count",
    "stay_time",
    "group_size",
]
Method = Literal["checkin_log", "manual_count", "video_count", "stopwatch", "synthetic"]

# 서비스 시간 표본이 이보다 적으면 분포 모양을 믿기 어렵다고 표시합니다.
MIN_SERVICE_SAMPLES = 20
MIN_FIT_SAMPLES = 5

KIND_LABELS = {
    "checkin_count": "입장 인원",
    "queue_count": "대기 인원",
    "service_time": "서비스 시간",
    "wait_time": "대기 시간",
    "visitor_count": "이용 인원",
    "zone_count": "구역 인원",
    "booth_exposed": "부스 앞을 지나며 본 인원",
    "booth_stopped": "부스 앞에 멈춘 인원",
    "session_count": "세션장 인원",
    "stay_time": "체류 시간",
    "group_size": "일행 크기",
}


class Observation(Doc):
    """측정 한 건입니다.

    - checkin_count: t_start부터 t_end까지 입장한 인원
    - queue_count: t_start 시각에 시설 앞에 줄 선 인원 (이용 중인 사람 제외, 개방형은 머무는 인원)
    - service_time, wait_time: 한 사람의 소요 시간(초) 표본
    - visitor_count: 행사 동안 시설을 이용한 인원
    - zone_count: t_start 시각에 구역 안에 있던 인원 (target_ref는 구역 ID)
    - booth_exposed, booth_stopped: 행사 동안 부스 앞을 지나며 본 인원, 멈춰 본 인원(B3 깔때기)
    - session_count: t_start 시각에 세션장(target_ref는 세션 시설 ID)에 있던 인원
    - stay_time: 한 사람의 체류 시간(분) 표본. target_ref에 참가자 유형 ID를 넣으면 유형별로 봅니다
    - group_size: 일행 한 팀의 인원 표본. target_ref에 유형 ID를 넣을 수 있습니다
    """

    kind: ObservationKind
    target_ref: str | None = None
    t_start: Clock | None = None
    t_end: Clock | None = None
    value: float = Field(ge=0)
    method: Method = "manual_count"

    @model_validator(mode="after")
    def _shape(self) -> Observation:
        if self.kind not in ("checkin_count", "stay_time", "group_size") and not self.target_ref:
            raise ValueError(f"{KIND_LABELS[self.kind]}에는 시설을 지정해야 합니다")
        if self.kind == "checkin_count":
            if self.t_start is None or self.t_end is None:
                raise ValueError("입장 인원에는 시작과 끝 시각이 필요합니다")
            if clock_to_s(self.t_end) <= clock_to_s(self.t_start):
                raise ValueError("입장 인원의 끝 시각은 시작보다 늦어야 합니다")
        if self.kind in ("queue_count", "zone_count", "session_count") and self.t_start is None:
            raise ValueError(f"{KIND_LABELS[self.kind]}에는 측정 시각이 필요합니다")
        if self.kind in ("checkin_count", "queue_count", "visitor_count", "zone_count", "booth_exposed", "booth_stopped", "session_count", "group_size") and self.value != int(self.value):
            raise ValueError(f"{KIND_LABELS[self.kind]}은 정수여야 합니다")
        return self


class ObservationSet(Doc):
    observations: list[Observation] = Field(default_factory=list, max_length=20000)

    @property
    def synthetic(self) -> bool:
        return any(o.method == "synthetic" for o in self.observations)

    def of(self, kind: ObservationKind, target: str | None = None) -> list[Observation]:
        return [o for o in self.observations if o.kind == kind and (target is None or o.target_ref == target)]


def checkin_bins(observations: ObservationSet) -> list[Bin]:
    rows = sorted(observations.of("checkin_count"), key=lambda o: clock_to_s(o.t_start))
    return [Bin(start=o.t_start, end=o.t_end, count=int(o.value)) for o in rows]


def checkin_total(observations: ObservationSet) -> int:
    return sum(int(o.value) for o in observations.of("checkin_count"))


def checkin_complete_s(observations: ObservationSet, share: float = 0.95) -> float | None:
    """누적 입장이 전체의 share에 닿는 시각(자정 기준 초). 구간 안에서는 고르게 들어왔다고 봅니다."""
    bins = checkin_bins(observations)
    total = sum(b.count for b in bins)
    if total == 0:
        return None
    goal = share * total
    reached = 0.0
    for b in bins:
        if reached + b.count >= goal:
            start, end = clock_to_s(b.start), clock_to_s(b.end)
            return start + (goal - reached) / b.count * (end - start)
        reached += b.count
    return float(clock_to_s(bins[-1].end))


def fit_duration(samples: list[float]) -> TriangularDist | FixedDist | None:
    """표본에서 삼각 분포를 만듭니다. 양 끝은 5%와 95% 백분위로 잘라 측정 실수에 덜 흔들리게 합니다."""
    if not samples:
        return None
    if len(samples) < MIN_FIT_SAMPLES:
        return FixedDist(dist="fixed", value=round(statistics.fmean(samples), 1))
    low = percentile(samples, 0.05)
    high = percentile(samples, 0.95)
    if high - low < 1e-6:
        return FixedDist(dist="fixed", value=round(low, 1))
    # 삼각 분포의 평균 (min + mode + max) / 3이 표본 평균과 같도록 최빈값을 정합니다.
    mean = statistics.fmean([min(max(s, low), high) for s in samples])
    mode = min(max(3 * mean - low - high, low), high)
    return TriangularDist(dist="triangular", min=round(low, 1), mode=round(mode, 1), max=round(high, 1))
