"""수요 계획을 참가자 목록으로 바꿉니다(개인 일정, docs/05 B2).

일행 단위로 참가자 유형을 정하고, 유형의 머무는 시간으로 퇴장 시각을, 세션 관심으로 갈 세션을 미리 정합니다.
갈 세션이 있는 일행 일부는 그 세션 집결 시각에 맞춰 도착합니다. 그래서 도착 분포는 입장 구간을 기준으로 하되
세션이 도착을 끌어당긴 결과가 됩니다. 시점별 처리(세션 집결, 휴식, 재방문)는 runner.py의 행동 층이 맡습니다.
"""

from __future__ import annotations

import numpy as np
from edt_domain.schema import GATHER_DEFAULT_MIN, Bin, DemandPlan, Profile, clock_to_s

from .model import Agent, sample

# 세션에 맞춰 오는 사람은 집결 시각 이 범위 전에 도착합니다.
SESSION_ARRIVAL_LEAD_S = (0.0, 600.0)
# 게이트가 열리자마자 오는 사람(arrive_at_gate)은 열린 뒤 이 시간 안에 도착합니다.
GATE_RUSH_S = 1800.0
# 세션이 끝난 뒤 이 범위만큼 더 머물다 나갑니다(머무는 시간보다 세션이 늦게 끝날 때). 유형에 after_session_min이 있으면 그 값을 씁니다.
AFTER_SESSION_STAY_S = (300.0, 1200.0)
MIN_STAY_S = 600.0


def _bin_window(b: Bin, t0: int) -> tuple[float, float]:
    return clock_to_s(b.start) - t0, clock_to_s(b.end) - t0


def _mean_size(sizes: dict[str, float]) -> float:
    total = sum(sizes.values()) or 1.0
    return sum(int(k) * w for k, w in sizes.items()) / total


def _group_size(profile: Profile, fallback: dict[str, float], rng: np.random.Generator) -> int:
    sizes = profile.group_size or fallback
    keys = sorted(sizes, key=int)
    weights = np.array([sizes[k] for k in keys], dtype=float)
    return int(rng.choice(keys, p=weights / weights.sum()))


def build_agents(demand: DemandPlan, rng: np.random.Generator, t0: int, discoverable: frozenset[str] = frozenset()) -> list[Agent]:
    """discoverable에 든 시설은 미리 행선지로 정하지 않고, 보였을 때 들를 확률(interest)로만 들고 다닙니다."""
    profiles = demand.profiles
    # 유형은 일행 단위로 뽑으므로, 비율이 사람 수 기준이 되도록 평균 일행 크기로 나눠 일행 비율로 바꿉니다.
    mean_sizes = [_mean_size(p.group_size or demand.arrival.group_size) for p in profiles]
    shares = np.array([p.share / size for p, size in zip(profiles, mean_sizes, strict=True)], dtype=float)
    shares = shares / shares.sum()
    gate = clock_to_s(demand.arrival.gate_open) - t0
    close = max(_bin_window(b, t0)[1] for b in demand.departure.bins)
    departures = [float(rng.uniform(*_bin_window(b, t0))) for b in demand.departure.bins for _ in range(b.count)]
    rng.shuffle(departures)
    sessions = [
        {
            "key": f"{p.object_id}@{p.start}",
            "kind": p.kind,
            "attendance": p.attendance,
            "gather": clock_to_s(p.start) - t0 - (p.gather_min if p.gather_min is not None else GATHER_DEFAULT_MIN[p.kind]) * 60,
            "end": clock_to_s(p.end) - t0,
        }
        for p in demand.programs
    ]

    agents: list[Agent] = []
    for b in demand.arrival.bins:
        start, end = _bin_window(b, t0)
        remaining = b.count
        while remaining > 0:
            profile = profiles[int(rng.choice(len(profiles), p=shares))]
            size = min(_group_size(profile, demand.arrival.group_size, rng), remaining)
            remaining -= size
            arrival = float(rng.uniform(start, end))
            # 일행은 같은 세션 계획을 공유합니다.
            planned = {s["key"] for s in sessions if rng.random() < min(1.0, s["attendance"] * profile.session_interest.get(s["kind"], 1.0))}
            if profile.max_sessions is not None and len(planned) > profile.max_sessions:
                planned = {str(k) for k in rng.choice(sorted(planned), size=profile.max_sessions, replace=False)}
            chosen = [s for s in sessions if s["key"] in planned and s["end"] > gate]
            # 비율이 0인 유형은 난수를 뽑지 않아 기존 유형의 결과가 그대로입니다.
            if profile.arrive_at_gate > 0 and rng.random() < profile.arrive_at_gate:
                arrival = gate + float(rng.uniform(0.0, GATE_RUSH_S))
            elif chosen and rng.random() < profile.arrive_for_sessions:
                first = min(s["gather"] for s in chosen)
                arrival = max(gate, first - float(rng.uniform(*SESSION_ARRIVAL_LEAD_S)))
            stay = sample(profile.stay_min, rng) * 60 if profile.stay_min is not None else None
            group_id = len(agents)
            leader: Agent | None = None
            for _ in range(size):
                departure = arrival + stay if stay is not None else departures.pop() if departures else close
                later = [s["end"] for s in chosen if s["end"] > arrival]
                if later:
                    linger = sample(profile.after_session_min, rng) * 60 if profile.after_session_min is not None else float(rng.uniform(*AFTER_SESSION_STAY_S))
                    departure = max(departure, max(later) + linger)
                member = _agent(demand, profile, rng, arrival, min(max(departure, arrival + MIN_STAY_S), close + 600.0), discoverable, sessions, planned, stay is not None)
                member.group_id = group_id
                if leader is None:
                    leader = member
                else:
                    # 일행은 같은 곳을 보러 갑니다(행선지·관심을 리더와 같게).
                    member.wishes = list(leader.wishes)
                    member.free_visits = leader.free_visits
                    member.interest = dict(leader.interest)
                    member.departure_s = leader.departure_s
                agents.append(member)

    agents.sort(key=lambda a: a.arrival_s)
    for index, agent in enumerate(agents):
        agent.index = index
    return agents


def _agent(demand, profile, rng, arrival, departure, discoverable, sessions, planned, budgeted) -> Agent:
    free = demand.itinerary.free_visit
    wishes = [sid for sid, p in sorted(profile.visit_probability.items()) if sid not in discoverable and rng.random() < p] if free else []
    interest = {sid: p for sid, p in profile.visit_probability.items() if sid in discoverable} if free else {}
    return Agent(
        index=0,
        arrival_s=arrival,
        departure_s=departure,
        speed=sample(profile.speed_mps, rng),
        patience_s=sample(profile.patience_s, rng),
        route=list(demand.itinerary.prefix),
        wishes=wishes,
        revisit_probability=profile.revisit_probability,
        rest_probability=profile.rest_probability,
        free_visits=frozenset(wishes),
        interest=interest,
        profile_id=profile.id,
        dwell_factor=profile.dwell_factor,
        browse_factor=profile.browse_speed_factor,
        budgeted=budgeted,
        programs_seen={s["key"] for s in sessions},
        planned=set(planned),
    )
