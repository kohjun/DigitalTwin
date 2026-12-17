"""Deterministic building circulation estimates on a versioned walkthrough.

Floor travel uses horizontal, obstacle-aware paths. Flight travel uses the slant
between the two measured landing elevations. Width, speed and entry headway
describe a planning scenario; the estimates have no field capacity calibration.
"""

import heapq
import math
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Annotated, Literal

from pydantic import Field, FiniteFloat, model_validator

from .building import BuildingTour
from .building_routes import BODY_WIDTH_M, BuildingRoutes, FlowLeg
from .schema import Doc

Speed = Annotated[FiniteFloat, Field(ge=.1, le=3)]
Seconds = Annotated[int, Field(strict=True, ge=0, le=86400)]
Position = tuple[FiniteFloat, FiniteFloat]


class BuildingFlowGroup(Doc):
    from_floor: str = Field(min_length=1)
    to_floor: str = Field(min_length=1)
    count: int = Field(strict=True, ge=1, le=1000)
    start_s: Seconds = 0
    end_s: Seconds = 0
    from_pos: Position | None = None
    to_pos: Position | None = None

    @model_validator(mode="after")
    def ordered(self):
        if self.from_floor == self.to_floor:
            raise ValueError("출발층과 도착층은 서로 달라야 합니다.")
        if self.end_s < self.start_s:
            raise ValueError("출발 종료 시간이 시작 시간보다 빠릅니다.")
        return self


class BuildingFlowScenario(Doc):
    groups: list[BuildingFlowGroup] = Field(min_length=1, max_length=16)
    walk_speed_m_s: Speed = 1.2
    stairs_speed_m_s: Speed = .7
    ramp_speed_m_s: Speed = .9
    headway_s: FiniteFloat = Field(default=1.2, ge=.2, le=30)

    @model_validator(mode="after")
    def demand_limit(self):
        if sum(group.count for group in self.groups) > 2000:
            raise ValueError("한 시나리오의 인원은 2,000명까지입니다.")
        return self


class FlowGroupResult(Doc):
    index: int
    from_floor: str
    to_floor: str
    count: int
    completed: int
    route_m: float
    wait_mean_s: float
    finish_s: float | None
    links: list[str]
    legs: list[FlowLeg]
    reason: str | None


class FlowLinkResult(Doc):
    id: str
    kind: Literal["stairs", "ramp"]
    width_m: float
    length_m: float
    lanes: int
    entered: int
    peak_queue: int
    max_wait_s: float


class FlowSample(Doc):
    time_s: float
    pending: int
    walking: int
    waiting: int
    crossing: int
    completed: int
    unreachable: int


class BuildingFlowResult(Doc):
    total: int
    completed: int
    unreachable: int
    finish_s: float | None
    peak_queue: int
    groups: list[FlowGroupResult]
    links: list[FlowLinkResult]
    timeline: list[FlowSample]


@dataclass
class _Lane:
    direction: str | None = None
    entry: float = -math.inf
    exit: float = -math.inf

    def available(self, direction, headway):
        earliest = self.entry + headway
        return earliest if direction == self.direction else max(earliest, self.exit)


@dataclass
class _Traffic:
    lanes: list[_Lane]
    queue_changes: dict = field(default_factory=lambda: defaultdict(int))
    last_admitted: float = 0.
    max_wait: float = 0.
    entered: int = 0

    def cross(self, arrival, direction, duration, headway):
        # All directions share the same lanes. A lane can admit a following walker
        # after a headway; reversal requires the last walker to leave the flight.
        lane = min(self.lanes, key=lambda current: current.available(direction, headway))
        entry = max(arrival, self.last_admitted, lane.available(direction, headway))
        exit_time = entry + duration
        lane.entry, lane.exit, lane.direction = entry, exit_time, direction
        self.last_admitted = entry
        self.entered += 1
        if entry > arrival:
            self.queue_changes[arrival] += 1
            self.queue_changes[entry] -= 1
            self.max_wait = max(self.max_wait, entry-arrival)
        return entry, exit_time

    def peak(self):
        waiting = peak = 0
        for _, delta in sorted(self.queue_changes.items()):
            waiting += delta
            peak = max(peak, waiting)
        return peak


class _Timeline:
    def __init__(self, total):
        self.total = total
        self.changes = defaultdict(lambda: defaultdict(int))

    def move(self, at, old, new):
        self.changes[at][old] -= 1
        self.changes[at][new] += 1

    def samples(self):
        state = {"pending": self.total, "walking": 0, "waiting": 0, "crossing": 0, "completed": 0, "unreachable": 0}
        # Keep exact transitions for small scenarios; cap larger charts while
        # retaining the first true peak and the final census.
        moments = sorted({0., *self.changes})
        stride = max(1, math.ceil(len(moments)/180))
        samples = {}
        peak, peak_sample = 0, None
        for index, moment in enumerate(moments):
            for key, delta in self.changes.get(moment, {}).items():
                state[key] += delta
            if state["waiting"] > peak:
                peak = state["waiting"]
                peak_sample = FlowSample(time_s=moment, **state)
            if index % stride == 0 or index == len(moments)-1:
                samples[moment] = FlowSample(time_s=moment, **state)
        if peak_sample:
            samples[peak_sample.time_s] = peak_sample
        return peak, [samples[t] for t in sorted(samples)]


def simulate_building_flow(tour: BuildingTour, scenario: BuildingFlowScenario) -> BuildingFlowResult:
    speeds = {"walk": scenario.walk_speed_m_s, "stairs": scenario.stairs_speed_m_s, "ramp": scenario.ramp_speed_m_s}
    network = BuildingRoutes(tour, speeds)
    total = sum(group.count for group in scenario.groups)
    timeline = _Timeline(total)
    traffic = {}
    definitions = {}
    for flight in tour.flights:
        link = flight.link
        lanes = math.floor((link.width_m+1e-9)/BODY_WIDTH_M)
        if lanes < 1:
            raise ValueError(f"{link.id}의 통행 폭이 보행자 폭보다 작습니다.")
        traffic[link.id] = _Traffic([_Lane() for _ in range(min(lanes, total))])
        definitions[link.id] = (link, lanes, math.hypot(flight.run_m, flight.rise_to_m-flight.rise_from_m))

    routes, reasons, ahead = [], [], []
    group_waits = [0.] * len(scenario.groups)
    finished = [None] * len(scenario.groups)

    def proceed(time, person, group_index, stage):
        route = routes[group_index]
        while stage < len(route) and route[stage].link_id is None:
            time += route[stage].length_m/speeds["walk"]
            stage += 1
        if stage == len(route):
            timeline.move(time, "walking", "completed")
            finished[group_index] = max(finished[group_index] or 0., time)
        else:
            # For simultaneous arrivals interleave the groups by traveller number.
            heapq.heappush(ahead, (time, person, group_index, stage))

    for index, group in enumerate(scenario.groups):
        route, reason = network.route(group.from_floor, group.to_floor, group.from_pos, group.to_pos)
        routes.append(route)
        reasons.append(reason)
        for person in range(group.count):
            release = group.start_s + person * (group.end_s-group.start_s) / max(1, group.count-1)
            timeline.move(release, "pending", "unreachable" if reason else "walking")
            if not reason:
                proceed(release, person, index, 0)

    while ahead:
        arrival, person, index, stage = heapq.heappop(ahead)
        leg = routes[index][stage]
        link = definitions[leg.link_id][0]
        entry, exit_time = traffic[link.id].cross(arrival, leg.from_floor, leg.length_m/speeds[link.kind], scenario.headway_s)
        group_waits[index] += entry-arrival
        timeline.move(arrival, "walking", "waiting")
        timeline.move(entry, "waiting", "crossing")
        timeline.move(exit_time, "crossing", "walking")
        proceed(exit_time, person, index, stage+1)

    groups = []
    for index, group in enumerate(scenario.groups):
        legs = routes[index]
        groups.append(FlowGroupResult(index=index, from_floor=group.from_floor, to_floor=group.to_floor, count=group.count,
                                      completed=0 if reasons[index] else group.count, reason=reasons[index], legs=legs,
                                      route_m=sum(leg.length_m for leg in legs), links=[leg.link_id for leg in legs if leg.link_id],
                                      wait_mean_s=group_waits[index]/group.count, finish_s=finished[index]))
    links = []
    for link_id, (link, lanes, length) in definitions.items():
        use = traffic[link_id]
        links.append(FlowLinkResult(id=link_id, kind=link.kind, width_m=link.width_m, length_m=length, lanes=lanes,
                                    entered=use.entered, peak_queue=use.peak(), max_wait_s=use.max_wait))
    completed = sum(group.completed for group in groups)
    peak, samples = timeline.samples()
    return BuildingFlowResult(total=total, completed=completed, unreachable=total-completed, peak_queue=peak,
                              finish_s=max((time for time in finished if time is not None), default=None),
                              groups=groups, links=links, timeline=samples)
