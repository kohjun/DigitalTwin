"""행사 시설의 대기와 서비스. 설계는 docs/04-simulation-design.md 7절을 따릅니다.

대기 위치는 행동 레이어가 직접 배정합니다. 목적지를 정하는 순간 자리를 예약하므로
대기 위치 수보다 많은 참가자가 대기열로 향하는 일이 생기지 않습니다.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Literal, Protocol

import numpy as np
from edt_domain.capacity import assigned_staff, effective_units
from edt_domain.geometry import footprint_polygon, hex_slots, queue_positions, service_spots
from edt_domain.schema import BatchService, LayoutObject, OpenService, Point, ServersService, clock_to_s
from shapely.geometry import Polygon

from .model import Agent, State, mean_of, sample

JOIN_RADIUS_M = 0.8
SPOT_RADIUS_M = 0.4
SLOT_RADIUS_M = 0.6
BLOCKED_SLOT_RADIUS_M = 1.6
BLOCKED_ARRIVAL_AFTER_S = 5.0
BOARD_TIMEOUT_S = 45.0
BATCH_WAIT_TIMEOUT_S = 120.0
MAX_PHASES_PER_TICK = 4


class Context(Protocol):
    rng: np.random.Generator

    def position(self, agent: Agent) -> Point: ...

    def send(self, agent: Agent, point: Point) -> None: ...

    def finished(self, agent: Agent, t: float) -> None: ...


@dataclass
class StationStats:
    label: str
    joined: int = 0
    served: int = 0
    balks: int = 0
    board_timeouts: int = 0
    queue_peak: int = 0
    busy_s: float = 0.0
    # 시야 기반 발견: 처음 본 사람, 멈춰 본 사람, 들르기로 한 사람
    exposed: int = 0
    stopped: int = 0
    interested: int = 0
    waits: list[float] = field(default_factory=list)
    # 한 사람이 서비스를 받은(개방형은 머문) 시간입니다. 합성 실측을 만들 때만 씁니다.
    service_times: list[float] = field(default_factory=list)


class Station:
    def __init__(self, obj: LayoutObject, ctx: Context, t0: int):
        self.id = obj.id
        self.ctx = ctx
        self.stats = StationStats(label=obj.label)
        self.hours = [(clock_to_s(w.start) - t0, clock_to_s(w.end) - t0) for w in obj.service.hours]
        self.anchor: Point = (0.0, 0.0)

    def is_open(self, t: float) -> bool:
        return any(a <= t < b for a, b in self.hours)

    def opens_later(self, t: float) -> bool:
        return any(t < a for a, _ in self.hours)

    def has_room(self) -> bool:
        raise NotImplementedError

    def expected_wait(self) -> float:
        raise NotImplementedError

    def reserve(self, agent: Agent, t: float) -> None:
        raise NotImplementedError

    def leave(self, agent: Agent) -> None:
        raise NotImplementedError

    def tick(self, t: float) -> None:
        raise NotImplementedError

    @property
    def on_full(self) -> str:
        return "balk"

    def capacity_seconds(self, end_s: float) -> float:
        """가동률의 분모입니다. 창구(또는 자리) 수 × 운영 시간."""
        raise NotImplementedError

    @property
    def kind(self) -> str:
        return "queue"

    def observed_count(self) -> int:
        """현장에서 세는 인원입니다. 대기열은 줄 선 사람, 개방형은 머무는 사람입니다."""
        raise NotImplementedError

    def _open_seconds(self, end_s: float) -> float:
        return sum(max(0.0, min(b, end_s) - max(a, 0.0)) for a, b in self.hours)


@dataclass(eq=False)
class _Unit:
    spots: list[Point]
    phase: Literal["idle", "boarding", "running", "turnover"] = "idle"
    riders: list[Agent] = field(default_factory=list)
    until: float = 0.0
    started: float = 0.0
    carry: float = 0.0


class QueuedStation(Station):
    """창구형(servers)과 회차형(batch). 창구형은 회차 정원이 1인 특수한 경우입니다."""

    def __init__(self, obj: LayoutObject, polygon: Polygon, ctx: Context, t0: int, active_units: int | None = None):
        super().__init__(obj, ctx, t0)
        service: ServersService | BatchService = obj.service
        self.service = service
        self.anchor = service.access_point
        self.slots = queue_positions(service.queue)
        self.capacity = 1 if isinstance(service, ServersService) else service.capacity_per_unit
        self.min_start = service.min_start if isinstance(service, BatchService) else 1
        spots = service_spots(service, polygon)
        count = service.units if active_units is None else active_units
        self.units = [_Unit(spots=spots[i * self.capacity : (i + 1) * self.capacity]) for i in range(count)]
        self.line: list[Agent] = []
        self.inbound: list[Agent] = []
        self.mean_cycle = mean_of(service.service_time_s) + mean_of(service.turnover_s)

    @property
    def on_full(self) -> str:
        return self.service.queue.on_full

    def has_room(self) -> bool:
        return len(self.line) + len(self.inbound) < len(self.slots)

    def observed_count(self) -> int:
        return len(self.line)

    def expected_wait(self) -> float:
        ahead = len(self.line) + len(self.inbound)
        return ahead * self.mean_cycle / (len(self.units) * self.capacity)

    def capacity_seconds(self, end_s: float) -> float:
        return len(self.units) * self._open_seconds(end_s)

    def _tail(self) -> Point:
        return self.slots[min(len(self.line), len(self.slots) - 1)]

    def reserve(self, agent: Agent, t: float) -> None:
        agent.state = State.WALKING
        self.inbound.append(agent)
        self.ctx.send(agent, self._tail())

    def leave(self, agent: Agent) -> None:
        if agent in self.inbound:
            self.inbound.remove(agent)
        elif agent in self.line:
            self.line.remove(agent)

    def tick(self, t: float) -> None:
        self._admit(t)
        if not self.is_open(t):
            self._release_waiting(t)
        for unit in self.units:
            # 한 틱에 여러 단계를 진행해야 교체 시간이 0일 때 빈 틱이 생기지 않습니다.
            for _ in range(MAX_PHASES_PER_TICK):
                before = unit.phase
                self._step(unit, t)
                if unit.phase == before:
                    break
        for i, agent in enumerate(self.line):
            self.ctx.send(agent, self.slots[i])
        for agent in self.inbound:
            self.ctx.send(agent, self._tail())
        self.stats.queue_peak = max(self.stats.queue_peak, len(self.line))

    def _admit(self, t: float) -> None:
        def gap(agent: Agent) -> float:
            return math.dist(self.ctx.position(agent), self._tail())

        for agent in sorted(self.inbound, key=lambda a: (gap(a), a.index)):
            if gap(agent) <= JOIN_RADIUS_M:
                self.inbound.remove(agent)
                self.line.append(agent)
                agent.state = State.QUEUED
                agent.joined_s = t
                self.stats.joined += 1

    def _release_waiting(self, t: float) -> None:
        for agent in [*self.line, *self.inbound]:
            self.leave(agent)
            self.ctx.finished(agent, t)

    def _ready(self, t: float) -> bool:
        return len(self.line) >= self.min_start or t - self.line[0].joined_s >= BATCH_WAIT_TIMEOUT_S

    def _step(self, unit: _Unit, t: float) -> None:
        match unit.phase:
            case "idle":
                if not self.line:
                    unit.carry = 0.0
                if self.line and self.is_open(t) and self._ready(t):
                    unit.riders = self.line[: self.capacity]
                    del self.line[: len(unit.riders)]
                    for rider, spot in zip(unit.riders, unit.spots, strict=False):
                        rider.state = State.TO_SERVICE
                        self.ctx.send(rider, spot)
                    unit.phase, unit.until = "boarding", t + BOARD_TIMEOUT_S
            case "boarding":
                arrived = all(
                    math.dist(self.ctx.position(r), r.target) <= SPOT_RADIUS_M for r in unit.riders
                )
                if arrived or t >= unit.until:
                    if not arrived:
                        self.stats.board_timeouts += 1
                    for rider in unit.riders:
                        rider.state = State.IN_SERVICE
                        self.stats.waits.append(t - rider.joined_s)
                    unit.phase, unit.until = "running", t + sample(self.service.service_time_s, self.ctx.rng) - unit.carry
                    unit.started = t - unit.carry
                    unit.carry = 0.0
            case "running":
                if t >= unit.until:
                    self.stats.busy_s += unit.until - unit.started
                    for rider in unit.riders:
                        self.stats.served += 1
                        self.stats.service_times.append(unit.until - unit.started)
                        self.ctx.finished(rider, t)
                    unit.riders = []
                    # 1초 틱에 올림되어 생긴 시간은 다음 단계로 넘겨 처리량이 줄지 않게 합니다.
                    carry = t - unit.until
                    unit.phase, unit.until = "turnover", t + sample(self.service.turnover_s, self.ctx.rng) - carry
            case "turnover":
                if t >= unit.until:
                    unit.carry = t - unit.until
                    unit.phase = "idle"


class OpenStation(Station):
    """대기열 없이 영역 안 위치를 배정받아 체류합니다. 무대 관람, 휴게 공간 등."""

    def __init__(self, obj: LayoutObject, polygon: Polygon, clear: Polygon, ctx: Context, t0: int):
        super().__init__(obj, ctx, t0)
        service: OpenService = obj.service
        self.service = service
        self.slots = hex_slots(service, clear, polygon)
        self.anchor = Polygon(service.area).centroid.coords[0]
        self.free = list(range(len(self.slots)))
        self.taken: dict[Agent, int] = {}
        self.leaving_at: dict[Agent, float] = {}
        self.entered_at: dict[Agent, float] = {}

    def has_room(self) -> bool:
        return bool(self.free)

    @property
    def kind(self) -> str:
        return "open"

    def observed_count(self) -> int:
        return len(self.leaving_at)

    def expected_wait(self) -> float:
        return 0.0

    def capacity_seconds(self, end_s: float) -> float:
        return len(self.slots) * self._open_seconds(end_s)

    def reserve(self, agent: Agent, t: float) -> None:
        slot = self.free.pop(0)
        self.taken[agent] = slot
        agent.state = State.WALKING
        self.ctx.send(agent, self.slots[slot])

    def leave(self, agent: Agent) -> None:
        slot = self.taken.pop(agent, None)
        if slot is not None:
            self.free.append(slot)
            self.free.sort()
        self.leaving_at.pop(agent, None)

    def _arrived(self, agent: Agent, slot: int, t: float) -> bool:
        """자리 근처까지 왔는데 인파에 막혀 멈췄다면 그 자리에 서서 관람합니다."""
        gap = math.dist(self.ctx.position(agent), self.slots[slot])
        return gap <= SLOT_RADIUS_M or (gap <= BLOCKED_SLOT_RADIUS_M and t - agent.anchor_t >= BLOCKED_ARRIVAL_AFTER_S)

    def tick(self, t: float) -> None:
        for agent, slot in list(self.taken.items()):
            if agent in self.leaving_at:
                if t >= self.leaving_at[agent] or not self.is_open(t):
                    self.stats.busy_s += t - self.entered_at.pop(agent, t)
                    self.leave(agent)
                    self.stats.served += 1
                    self.ctx.finished(agent, t)
            elif not self.is_open(t):
                self.leave(agent)
                self.ctx.finished(agent, t)
            elif self._arrived(agent, slot, t):
                agent.state = State.IN_SERVICE
                self.stats.joined += 1
                self.entered_at[agent] = t
                dwell = sample(self.service.dwell_time_s, self.ctx.rng)
                until = agent.program_until.get(self.id)
                if until is not None and until > t:
                    # 세션 참석자는 끝날 때까지 있다가 1분 안에 나섭니다(동시 퇴장).
                    dwell = until - t + float(self.ctx.rng.uniform(0.0, 60.0))
                self.leaving_at[agent] = t + dwell
                self.stats.service_times.append(dwell)
        self.stats.queue_peak = max(self.stats.queue_peak, len(self.leaving_at))


def build_stations(layout, clear: Polygon, ctx: Context, t0: int) -> dict[str, Station]:
    stations: dict[str, Station] = {}
    has_staff = bool(layout.staff)
    for obj in layout.objects:
        if obj.service is None:
            continue
        polygon = footprint_polygon(obj.footprint)
        if isinstance(obj.service, OpenService):
            stations[obj.id] = OpenStation(obj, polygon, clear, ctx, t0)
        else:
            active = effective_units(obj.service, assigned_staff(layout, obj.id), has_staff)
            stations[obj.id] = QueuedStation(obj, polygon, ctx, t0, active)
    return stations
