"""참가자 상태와 분포 표본 추출."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import IntEnum
from typing import TYPE_CHECKING

import numpy as np
from edt_domain.schema import Distribution, ExponentialDist, FixedDist, NormalDist, Point, TriangularDist

if TYPE_CHECKING:
    from .stations import Station


class State(IntEnum):
    """재생 파일에 그대로 저장되는 값입니다. 순서를 바꾸면 웹 색상표도 바꿔야 합니다."""

    OUTSIDE = 0
    WALKING = 1
    QUEUED = 2
    TO_SERVICE = 3
    IN_SERVICE = 4
    LINGERING = 5
    EXITING = 6
    DECIDING = 7
    GONE = 8
    SEATED = 9
    CIRCULATING = 10
    TALKING = 11
    STANDING = 12
    TO_SEAT = 13


@dataclass(eq=False)
class Agent:
    index: int
    arrival_s: float
    departure_s: float
    speed: float
    patience_s: float
    route: list[str]
    wishes: list[str]
    state: State = State.OUTSIDE
    engine_id: int | None = None
    station: Station | None = None
    target: Point | None = None
    exit_index: int | None = None
    squeezes: int = 0
    revisit_probability: float = 0.0
    rest_probability: float = 0.0
    free_visits: frozenset[str] = frozenset()
    revisited: set[str] = field(default_factory=set)
    last_station: str | None = None
    program_until: dict[str, float] = field(default_factory=dict)
    # 입장할 때 세션마다 참석 여부를 정합니다(개인 일정). seen은 정한 세션, planned는 가기로 한 세션.
    programs_seen: set[str] = field(default_factory=set)
    planned: set[str] = field(default_factory=set)
    # 시야 기반 발견: 부스별 "보이면 들를" 확률, 이미 본 부스, 남은 둘러보기 횟수, 이동 방향
    interest: dict[str, float] = field(default_factory=dict)
    exposed: set[str] = field(default_factory=set)
    explore_left: int | None = None
    heading: tuple[float, float] | None = None
    exploring: bool = False
    # 참가자 유형과 개인 일정(B2): 유형, 머무는 시간으로 퇴장이 정해졌는지, 세는 값들
    profile_id: str = ""
    budgeted: bool = False
    pending_programs: set[str] = field(default_factory=set)
    visits: int = 0
    sessions_attended: int = 0
    # B4: 일행(같은 번호), 둘러볼 때 속도 배수, 지금 둘러보는 속도인지
    group_id: int = -1
    browse_factor: float = 1.0
    dwell_factor: float = 1.0
    browsing: bool = False
    # 이미 이용을 마친 시설(일행이 같은 곳에 다시 줄 서지 않도록)
    done: set[str] = field(default_factory=set)
    entered_s: float | None = None
    exited_s: float | None = None
    joined_s: float | None = None
    ready_at: float = 0.0
    waiting_since: float | None = None
    anchor: Point | None = None
    anchor_t: float = 0.0
    was_stuck: bool = False
    abandoned: bool = False
    balked: set[str] = field(default_factory=set)


def sample(distribution: Distribution, rng: np.random.Generator) -> float:
    match distribution:
        case FixedDist(value=value):
            return value
        case TriangularDist(min=low, mode=mode, max=high):
            return float(rng.triangular(low, mode, high))
        case NormalDist(mean=mean, sd=sd, min=low, max=high):
            value = float(rng.normal(mean, sd))
            if low is not None:
                value = max(low, value)
            if high is not None:
                value = min(high, value)
            return value
        case ExponentialDist(mean=mean):
            return float(rng.exponential(mean))
    raise TypeError(f"알 수 없는 분포: {distribution!r}")


def mean_of(distribution: Distribution) -> float:
    match distribution:
        case FixedDist(value=value):
            return value
        case TriangularDist(min=low, mode=mode, max=high):
            return (low + mode + high) / 3
        case NormalDist(mean=mean) | ExponentialDist(mean=mean):
            return mean
    raise TypeError(f"알 수 없는 분포: {distribution!r}")
