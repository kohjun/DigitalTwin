"""수요 계획을 참가자 목록으로 바꿉니다.

프로그램, 휴식, 재방문의 시점별 처리는 runner.py의 행동 레이어가 담당합니다.
"""

from __future__ import annotations

import numpy as np
from edt_domain.schema import Arrival, Bin, DemandPlan, clock_to_s

from .model import Agent, sample


def _bin_window(b: Bin, t0: int) -> tuple[float, float]:
    return clock_to_s(b.start) - t0, clock_to_s(b.end) - t0


def _arrival_times(arrival: Arrival, rng: np.random.Generator, t0: int) -> list[float]:
    """동반 입장 묶음은 같은 도착 시각을 공유합니다."""
    sizes = sorted(arrival.group_size, key=int)
    weights = [arrival.group_size[s] for s in sizes]
    times: list[float] = []
    for b in arrival.bins:
        start, end = _bin_window(b, t0)
        remaining = b.count
        while remaining > 0:
            size = min(int(rng.choice(sizes, p=weights)), remaining)
            times.extend([float(rng.uniform(start, end))] * size)
            remaining -= size
    return sorted(times)


def build_agents(demand: DemandPlan, rng: np.random.Generator, t0: int, discoverable: frozenset[str] = frozenset()) -> list[Agent]:
    """discoverable에 든 시설은 미리 행선지로 정하지 않고, 보였을 때 들를 확률(interest)로만 들고 다닙니다."""
    arrivals = _arrival_times(demand.arrival, rng, t0)
    departures = [
        float(rng.uniform(*_bin_window(b, t0))) for b in demand.departure.bins for _ in range(b.count)
    ]
    rng.shuffle(departures)
    shares = [p.share for p in demand.profiles]

    agents: list[Agent] = []
    for index, (arrival, departure) in enumerate(zip(arrivals, departures, strict=True)):
        profile = demand.profiles[int(rng.choice(len(demand.profiles), p=shares))]
        wishes = (
            [sid for sid, p in sorted(profile.visit_probability.items()) if sid not in discoverable and rng.random() < p]
            if demand.itinerary.free_visit
            else []
        )
        interest = {sid: p for sid, p in profile.visit_probability.items() if sid in discoverable} if demand.itinerary.free_visit else {}
        agents.append(
            Agent(
                index=index,
                arrival_s=arrival,
                # 입장보다 먼저 퇴장 시각이 오면 입장 직후 나가는 왜곡이 생기므로 뒤로 미룹니다.
                departure_s=max(departure, arrival + 600.0),
                speed=sample(profile.speed_mps, rng),
                patience_s=sample(profile.patience_s, rng),
                route=list(demand.itinerary.prefix),
                wishes=wishes,
                revisit_probability=profile.revisit_probability,
                rest_probability=profile.rest_probability,
                free_visits=frozenset(wishes),
                interest=interest,
            )
        )
    return agents
