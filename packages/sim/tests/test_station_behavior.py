"""대기 중 이탈, 일행의 무대 위치, 방문 시간의 경계 조건."""

import math
from itertools import combinations
from pathlib import Path

import numpy as np
import pytest
from edt_domain.compiler import BODY_RADIUS_M, compile_space
from edt_domain.geometry import footprint_polygon, hex_slots
from edt_domain.schema import DemandPlan, FixedDist, clock_to_s
from edt_sim.model import Agent, State
from edt_sim.runner import Case, Run
from edt_sim.stations import OpenStation, QueuedStation, build_stations
from shapely.geometry import Point, Polygon

HALL = Path(__file__).resolve().parents[3] / "fixtures" / "venues" / "sample_hall"


class Context:
    """줄과 체류 시각을 정밀하게 확인하기 위해 보행 시간만 생략한다."""

    def __init__(self):
        self.rng = np.random.default_rng(22)
        self.served = []

    def position(self, agent):
        return agent.target

    def send(self, agent, point):
        agent.target = point

    def finished(self, agent, t):
        self.served.append(agent.index)
        agent.station = None
        agent.state = State.DECIDING


def reserve(station, index, t=0, patience=1000, group=-1):
    agent = Agent(index, 0, 10000, 1, patience, [], [], group_id=group)
    agent.station = station
    station.reserve(agent, t)
    return agent


@pytest.fixture(scope="module")
def case():
    return Case.load(HALL)


@pytest.fixture(scope="module")
def clear(case):
    return compile_space(case.venue, case.layout).clear


def queue(case, kind="booth_b", mandatory=False):
    obj = next(o for o in case.layout.objects if o.id == kind)
    svc = obj.service.model_copy(update={
        "service_time_s": FixedDist(dist="fixed", value=30),
        "turnover_s": FixedDist(dist="fixed", value=0),
    })
    obj = obj.model_copy(update={"service": svc})
    return QueuedStation(
        obj, footprint_polygon(obj.footprint), Context(), clock_to_s(svc.hours[0].start), 1,
        mandatory=mandatory,
    )


def test_leave_after_join_does_not_count_as_service_or_balk_and_closes_the_gap(case):
    booth = queue(case)
    first = reserve(booth, 0)
    booth.tick(0)
    assert first.state == State.IN_SERVICE
    before = reserve(booth, 1)
    booth.tick(1)
    impatient = reserve(booth, 2, t=2, patience=5)
    impatient.wishes = [booth.id, "another"]
    booth.tick(3)
    last = reserve(booth, 3, t=4)
    booth.tick(7)
    assert booth.line == [before, impatient, last]
    assert booth.stats.reneged == 0
    booth.tick(8)
    assert booth.line == [before, last]
    assert last.target == booth.slots[1]
    assert impatient.station is None and impatient.state is State.DECIDING
    assert impatient.joined_s is None and impatient.balked == {booth.id}
    assert impatient.wishes == ["another"] and not impatient.done
    assert booth.stats.reneged_waits == [5]
    assert booth.stats.joined == 4 and booth.stats.balks == 0 and booth.stats.waits == [0]
    for t in (30, 60, 90):
        booth.tick(t)
    assert booth.stats.reneged == 1 and booth.ctx.served == [0, 1, 3]


@pytest.mark.parametrize("kind,mandatory", [("reception_1", False), ("booth_b", True)])
def test_mandatory_queue_does_not_renege(case, kind, mandatory):
    station = queue(case, kind, mandatory)
    reserve(station, 0)
    station.tick(0)
    waiter = reserve(station, 1, t=1, patience=2)
    station.tick(1)
    station.tick(5)
    assert station.line == [waiter]
    station.tick(30)
    assert waiter.state == State.IN_SERVICE
    assert station.stats.reneged == 0


def test_boarding_at_deadline_wins_and_closing_is_not_reneging(case):
    booth = queue(case)
    reserve(booth, 0)
    booth.tick(0)
    waiter = reserve(booth, 1, 1, patience=29)
    booth.tick(1)
    booth.tick(30)
    assert waiter.state == State.IN_SERVICE
    late = reserve(booth, 2, 31, patience=1)
    booth.tick(31)
    booth.hours = [(0, 32)]
    booth.tick(32)
    assert not booth.line and late.station is None and late.state is State.DECIDING
    assert booth.stats.reneged == 0 and booth.ctx.served == [0]


def test_batch_patience_expires_before_minimum_group_size(case):
    booth = queue(case, "booth_a")
    reserve(booth, 0, patience=2)
    booth.tick(0)
    booth.tick(2)
    assert booth.stats.reneged == 1 and not booth.line
    reserve(booth, 1, 3)
    reserve(booth, 2, 3)
    booth.tick(3)
    assert len(booth.units[0].riders) == 2


def test_standing_places_keep_capacity_clearance_and_reproducibility(case, clear):
    obj = next(o for o in case.layout.objects if o.id == "stage_1")
    front = footprint_polygon(obj.footprint)
    initial = hex_slots(obj.service, clear, front)
    stage = OpenStation(obj, front, clear, Context(), clock_to_s("14:30"))
    repeat = OpenStation(obj, front, clear, Context(), clock_to_s("14:30"))
    area = Polygon(obj.service.area)
    assert len(initial) == len(stage.slots) and stage.slots != initial
    assert stage.slots == repeat.slots
    assert len({round(y, 2) for x, y in stage.slots}) > len({y for x, y in initial})
    assert all(area.contains(Point(p)) and clear.contains(Point(p)) for p in stage.slots)
    assert min(math.dist(a, b) for a, b in combinations(stage.slots, 2)) >= 2 * BODY_RADIUS_M
    first = reserve(stage, 0, group=7)
    nearby = min(math.dist(first.target, stage.slots[i]) for i in stage.free)
    second = reserve(stage, 1, group=7)
    assert math.dist(first.target, second.target) == pytest.approx(nearby)
    for i in range(2, len(stage.slots)):
        reserve(stage, i)
    assert not stage.has_room() and len(set(stage.taken.values())) == len(initial)
    stage.leave(first)
    assert reserve(stage, len(initial)).target == first.target


def test_personal_dwell_factor_does_not_shorten_a_program(case, clear):
    t0 = clock_to_s("14:30")
    stations = build_stations(case.layout, clear, Context(), t0, mandatory_ids=frozenset({"booth_a"}))
    assert stations["booth_a"].mandatory and not stations["booth_b"].mandatory
    stage = stations["stage_1"]
    stage.service = stage.service.model_copy(update={"dwell_time_s": FixedDist(dist="fixed", value=60)})
    visitor = reserve(stage, 0)
    guest = reserve(stage, 1)
    visitor.dwell_factor = guest.dwell_factor = 0.5
    guest.program_until[stage.id] = 180
    stage.tick(0)
    assert stage.leaving_at[visitor] == 30
    assert 180 <= stage.leaving_at[guest] <= 240
    stage.tick(30)
    assert stage.ctx.served == [0] and visitor not in stage.entered_at


def test_single_guest_walks_away_from_unfilled_batch_and_exits(case):
    data = case.demand.model_dump()
    data["total_participants"] = 1
    data["arrival"].update(
        gate_open="14:00", official_start="14:00", bins=[{"start": "14:00", "end": "14:01", "count": 1}],
        group_size={"1": 1},
    )
    data["departure"]["bins"] = [{"start": "14:10", "end": "14:11", "count": 1}]
    data["profiles"][0].update(visit_probability={"booth_a": 1}, patience_s={"dist": "fixed", "value": 10})
    data["itinerary"]["prefix"] = []
    simulation = Run(Case(case.venue, case.layout, DemandPlan.model_validate(data)))
    result = simulation.run()
    booth = simulation.stations["booth_a"]
    assert booth.stats.reneged_waits == pytest.approx([10], abs=1)
    assert booth.stats.joined == 1 and booth.stats.served == 0
    assert simulation.agents[0].visits == 0
    assert result.summary["entered"] == result.summary["exited"] == 1
    assert result.summary["stuck"] == 0
