"""T5 대기행렬, T6 단조성, 병목, 행동 확장. 정의는 docs/04-simulation-design.md 11절입니다."""

import math
from pathlib import Path

import numpy as np
import pytest
from edt_domain.schema import ExponentialDist, LayoutObject, Program
from edt_sim.bottleneck import find_bottlenecks
from edt_sim.density import DensityGrid
from edt_sim.model import Agent, State
from edt_sim.runner import Case, RunOptions, simulate
from edt_sim.stations import QueuedStation
from shapely.geometry import box

CASE_DIR = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"
NULL = -32768


def erlang_c_wait(arrival_rate: float, service_rate: float, servers: int) -> float:
    a = arrival_rate / service_rate
    rho = a / servers
    last = a**servers / math.factorial(servers) / (1 - rho)
    probability = last / (sum(a**k / math.factorial(k) for k in range(servers)) + last)
    return probability / (servers * service_rate - arrival_rate)


class FakeContext:
    """보행 없이 시설 논리만 시험합니다. 참가자는 지정된 위치에 즉시 도달합니다."""

    def __init__(self, seed):
        self.rng = np.random.default_rng(seed)
        self.done = []

    def position(self, agent):
        return agent.target

    def send(self, agent, point):
        agent.target = point

    def finished(self, agent, t):
        agent.state = State.DECIDING
        self.done.append(agent)


def station_for(servers, mean_service):
    obj = LayoutObject.model_validate(
        {
            "id": "s",
            "type": "booth",
            "label": "s",
            "footprint": {"shape": "rect", "center": [5, 5], "size": [3, 2], "rotation_deg": 0},
            "height_m": 2,
            "service": {
                "mode": "servers",
                "units": servers,
                "service_time_s": {"dist": "exponential", "mean": mean_service},
                "hours": [{"start": "00:00", "end": "23:59"}],
                "access_point": [5, 3.7],
                # 이론과 맞추려면 대기열이 넘치지 않을 만큼 길어야 합니다.
                "queue": {"path": [[5, 3], [5, -400]], "spacing_m": 0.6},
                "source": "default",
            },
        }
    )
    return obj


def simulate_queue(servers, mean_service, arrival_rate, customers, seed):
    ctx = FakeContext(seed)
    station = QueuedStation(station_for(servers, mean_service), box(3.5, 4, 6.5, 6), ctx, 0)
    # 이론과 비교하려면 며칠치 고객이 필요하므로 운영 시간을 하루로 제한하지 않습니다.
    station.hours = [(0.0, float("inf"))]
    t = 0.0
    next_arrival = float(ctx.rng.exponential(1 / arrival_rate))
    arrived = 0
    while len(station.stats.waits) < customers:
        t += 1.0
        while next_arrival <= t and arrived < customers:
            agent = Agent(index=arrived, arrival_s=next_arrival, departure_s=1e12, speed=1, patience_s=1e12, route=[], wishes=[])
            agent.engine_id = arrived
            agent.target = station.slots[min(len(station.line), len(station.slots) - 1)]
            station.reserve(agent, t)
            arrived += 1
            next_arrival += float(ctx.rng.exponential(1 / arrival_rate))
        station.tick(t)
    return float(np.mean(station.stats.waits))


@pytest.mark.slow
@pytest.mark.parametrize(("servers", "mean_service", "arrival_per_s"), [(1, 60.0, 0.7 / 60), (2, 90.0, 1.5 / 90), (3, 45.0, 2.4 / 45)])
def test_t5_mean_wait_matches_erlang_c(servers, mean_service, arrival_per_s):
    """이용률이 높으면 시드별 변동이 12% 안팎이라 ±10%를 판정하려면 표본이 많아야 합니다."""
    expected = erlang_c_wait(arrival_per_s, 1 / mean_service, servers)
    measured = np.mean([simulate_queue(servers, mean_service, arrival_per_s, 8000, seed) for seed in range(100, 112)])
    assert measured == pytest.approx(expected, rel=0.10), (measured, expected)


def test_exponential_distribution_is_available():
    assert ExponentialDist(dist="exponential", mean=5).mean == 5


@pytest.fixture(scope="module")
def case() -> Case:
    return Case.load(CASE_DIR)


def with_service_units(case, object_id, units):
    objects = []
    for item in case.layout.objects:
        if item.id == object_id:
            item = item.model_copy(update={"service": item.service.model_copy(update={"units": units})})
        objects.append(item)
    return Case(case.venue, case.layout.model_copy(update={"objects": objects}), case.demand)


def mean_wait(case, object_id, seeds=(1, 2)):
    return float(np.mean([simulate(case, RunOptions(seed=s)).summary["stations"][object_id]["wait_mean_s"] for s in seeds]))


@pytest.mark.slow
def test_t6_more_servers_do_not_increase_waiting(case):
    assert mean_wait(with_service_units(case, "booth_b", 2), "booth_b") >= mean_wait(with_service_units(case, "booth_b", 4), "booth_b")


@pytest.mark.slow
def test_summary_reports_operational_metrics(case):
    summary = simulate(case, RunOptions(seed=1)).summary
    station = summary["stations"]["booth_a"]
    assert 0 < station["utilization"] <= 1
    assert station["wait_p90_s"] >= station["wait_mean_s"]
    assert summary["entry_complete_95_s"] <= summary["entry_complete_s"]
    assert summary["wait_mean_s"] > 0
    assert summary["queue_peak_max"] >= 1


@pytest.mark.slow
def test_program_draws_attendees_to_the_stage(case):
    program = Program(object_id="stage_1", start="15:00", end="15:30", attendance=1.0, source="default")
    demand = case.demand.model_copy(update={"programs": [program]})
    without = simulate(case, RunOptions(seed=1)).summary["stations"]["stage_1"]["joined"]
    with_program = simulate(Case(case.venue, case.layout, demand), RunOptions(seed=1)).summary["stations"]["stage_1"]["joined"]
    assert with_program >= without


@pytest.mark.slow
def test_session_gathers_before_start_and_holds_people_until_the_end(case):
    keynote = Program(object_id="stage_1", start="14:30", end="15:00", attendance=1.0, source="default", kind="keynote", gather_min=15)
    run = simulate(Case(case.venue, case.layout, case.demand.model_copy(update={"programs": [keynote]})), RunOptions(seed=1))
    (session,) = run.summary["sessions"]
    assert session["invited"] > 0
    # 15분 전부터 모이므로 시작 시각에 이미 사람이 있고, 세션 중에도 그 수가 유지·증가합니다.
    assert session["at_start"] > 0
    assert session["peak_present"] >= session["at_start"]
    # 세션 참석자는 보통 체류 시간(수 분)이 아니라 끝날 때까지 머물러, 무대 가동률이 크게 오릅니다.
    plain = simulate(case, RunOptions(seed=1)).summary["stations"]["stage_1"]["utilization"]
    assert run.summary["stations"]["stage_1"]["utilization"] > plain


@pytest.mark.slow
def test_second_session_on_the_same_stage_invites_people_again(case):
    first = Program(object_id="stage_1", start="14:30", end="14:50", attendance=1.0, source="default")
    second = Program(object_id="stage_1", start="15:20", end="15:40", attendance=1.0, source="default")
    run = simulate(Case(case.venue, case.layout, case.demand.model_copy(update={"programs": [first, second]})), RunOptions(seed=1))
    early, late = run.summary["sessions"]
    assert early["invited"] > 0 and late["invited"] > 0


@pytest.mark.slow
def test_overflow_watchers_stand_outside_instead_of_taking_seats(case):
    small = Program(object_id="stage_1", start="14:30", end="15:00", attendance=1.0, source="default", capacity=5, overflow="stand")
    run = simulate(Case(case.venue, case.layout, case.demand.model_copy(update={"programs": [small]})), RunOptions(seed=1))
    (session,) = run.summary["sessions"]
    assert session["overflow"] > 0
    assert session["peak_present"] <= 5


@pytest.mark.slow
def test_full_session_turns_people_away_when_asked(case):
    small = Program(object_id="stage_1", start="14:30", end="15:00", attendance=1.0, source="default", capacity=5, overflow="leave")
    run = simulate(Case(case.venue, case.layout, case.demand.model_copy(update={"programs": [small]})), RunOptions(seed=1))
    (session,) = run.summary["sessions"]
    assert session["turned_away"] > 0
    assert session["peak_present"] <= 5


@pytest.mark.slow
def test_break_sends_people_to_rest_and_food(case):
    rest = LayoutObject.model_validate(
        {
            "id": "rest_1",
            "type": "rest_area",
            "label": "휴게",
            "footprint": {"shape": "rect", "center": [8.0, 8.5], "size": [3, 2], "rotation_deg": 0},
            "height_m": 0.02,
            "blocks_walking": False,
        }
    )
    layout = case.layout.model_copy(update={"objects": [*case.layout.objects, rest]})
    from edt_domain.schema import BreakWindow
    from edt_domain.simulation_input import prepare_for_simulation

    demand = case.demand.model_copy(update={"breaks": [BreakWindow(label="휴식", start="14:40", end="15:10", share=0.8)]})
    layout, demand, _ = prepare_for_simulation(layout, demand)
    run = simulate(Case(case.venue, layout, demand), RunOptions(seed=1))
    (window,) = run.summary["breaks"]
    assert window["sent"] > 0
    assert window["food_peak"] > 0


def test_bottleneck_found_where_a_dense_crowd_crawls():
    frames = 60
    # 4x4m 안의 40명이 거의 움직이지 않습니다.
    positions = np.zeros((frames, 40, 2), dtype=np.int16)
    for i in range(40):
        positions[:, i, 0] = 300 + (i % 8) * 25 + np.arange(frames)
        positions[:, i, 1] = 300 + (i // 8) * 25
    states = np.full((frames, 40), int(State.WALKING), dtype=np.uint8)
    values = np.zeros((2, 20, 20), dtype=np.float32)
    values[:, 6:10, 6:12] = 3.0
    grid = DensityGrid(origin=(0.0, 0.0), cell_m=0.5, frame_s=30.0, values=values)
    found = find_bottlenecks(positions, states, np.full(40, 1.2), (int(State.WALKING),), 1.0, grid, None, NULL)
    assert len(found) == 1
    assert found[0]["delay_person_s"] > 0
    x0, y0, x1, y1 = found[0]["bbox"]
    assert 3 <= x0 < x1 <= 6 and 3 <= y0 < y1 <= 5


def test_no_bottleneck_when_people_flow_freely():
    frames = 60
    positions = np.zeros((frames, 40, 2), dtype=np.int16)
    for i in range(40):
        positions[:, i, 0] = 300 + (i % 8) * 25 + np.arange(frames) * 120
        positions[:, i, 1] = 300 + (i // 8) * 25
    states = np.full((frames, 40), int(State.WALKING), dtype=np.uint8)
    values = np.full((2, 20, 20), 3.0, dtype=np.float32)
    grid = DensityGrid(origin=(0.0, 0.0), cell_m=0.5, frame_s=30.0, values=values)
    assert find_bottlenecks(positions, states, np.full(40, 1.2), (int(State.WALKING),), 1.0, grid, None, NULL) == []


def test_waiting_zones_are_excluded_from_bottlenecks():
    frames = 60
    positions = np.zeros((frames, 40, 2), dtype=np.int16)
    for i in range(40):
        positions[:, i, 0] = 300 + (i % 8) * 25
        positions[:, i, 1] = 300 + (i // 8) * 25
    states = np.full((frames, 40), int(State.WALKING), dtype=np.uint8)
    values = np.full((2, 20, 20), 3.0, dtype=np.float32)
    grid = DensityGrid(origin=(0.0, 0.0), cell_m=0.5, frame_s=30.0, values=values)
    found = find_bottlenecks(positions, states, np.full(40, 1.2), (int(State.WALKING),), 1.0, grid, box(0, 0, 10, 10), NULL)
    assert found == []
