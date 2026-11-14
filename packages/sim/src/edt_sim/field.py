"""합성 현장 측정값. 실제 행사 전에 검증 절차 자체를 시험하기 위한 것입니다.

시뮬레이션 1회를 "현실"로 보고, 현장에서 셀 수 있는 값만 같은 형식으로 뽑습니다.
결과에는 method="synthetic"이 붙어 화면과 리포트에 합성 데이터로 표시됩니다.
"""

from __future__ import annotations

import numpy as np
from edt_domain.observations import Observation
from edt_domain.schema import clock_to_s

from .runner import SERIES_STEP_S, Run, RunResult
from .stations import QueuedStation


def _clock(seconds: float) -> str:
    minutes = int(seconds // 60) % (24 * 60)
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def synthetic_observations(run: Run, result: RunResult, samples_per_facility: int = 30, seed: int = 0) -> list[Observation]:
    """5분 간격 입장 인원과 대기 인원, 시설별 서비스·대기 시간 표본, 이용 인원을 만듭니다."""
    rng = np.random.default_rng(seed)
    origin = clock_to_s(run.case.demand.arrival.gate_open)
    observations: list[Observation] = []

    counts: dict[int, int] = {}
    for agent in run.agents:
        if agent.entered_s is not None:
            start = int(agent.entered_s // SERIES_STEP_S) * SERIES_STEP_S
            counts[start] = counts.get(start, 0) + 1
    for start in sorted(counts):
        observations.append(
            Observation(kind="checkin_count", t_start=_clock(origin + start), t_end=_clock(origin + start + SERIES_STEP_S), value=counts[start], method="synthetic")
        )

    series = result.summary["series"]
    last_departure = max(clock_to_s(b.end) for b in run.case.demand.departure.bins)
    for sid, station in run.stations.items():
        for i, count in enumerate(series["queues"][sid]):
            at = origin + i * series["step_s"]
            if 0 < i and at <= last_departure:
                observations.append(Observation(kind="queue_count", target_ref=sid, t_start=_clock(at), value=count, method="synthetic"))
        services = station.stats.service_times
        for value in rng.choice(services, size=min(samples_per_facility, len(services)), replace=False) if services else []:
            observations.append(Observation(kind="service_time", target_ref=sid, value=round(float(value)), method="synthetic"))
        waits = station.stats.waits if isinstance(station, QueuedStation) else []
        for value in rng.choice(waits, size=min(samples_per_facility, len(waits)), replace=False) if waits else []:
            observations.append(Observation(kind="wait_time", target_ref=sid, value=round(float(value)), method="synthetic"))
        observations.append(Observation(kind="visitor_count", target_ref=sid, value=station.stats.served, method="synthetic"))
    for zone_id, counts in series.get("zones", {}).items():
        for i, count in enumerate(counts):
            at = origin + i * series["step_s"]
            if 0 < i and at <= last_departure:
                observations.append(Observation(kind="zone_count", target_ref=zone_id, t_start=_clock(at), value=count, method="synthetic"))
    return observations
