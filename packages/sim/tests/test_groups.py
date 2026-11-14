"""일행 묶음 이동과 상태별 걷기 속도(docs/05 B4)."""

import math
from pathlib import Path

import numpy as np
import pytest
from edt_domain.compiler import compile_space
from edt_domain.schema import clock_to_s
from edt_domain.simulation_input import default_demand, prepare_for_simulation
from edt_sim.demand import build_agents
from edt_sim.engine import Engine, EngineConfig
from edt_sim.runner import Case, RunOptions, simulate

CASE_DIR = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


@pytest.fixture(scope="module")
def case() -> Case:
    return Case.load(CASE_DIR)


def test_slower_desired_speed_covers_less_ground(case):
    space = compile_space(case.venue, case.layout)
    exits = [z for p in space.portals if p.is_exit for z in p.exit_zones]
    travelled = []
    for factor in (1.0, 0.5):
        engine = Engine(space.walkable, exits, EngineConfig(), seed=1)
        agent = engine.spawn((1.5, 7.0), 1.2)
        engine.set_speed(agent, 1.2 * factor)
        engine.send_to(agent, (8.5, 7.0))
        engine.iterate(200)  # 5초
        x, _ = engine.positions()[agent]
        travelled.append(x - 1.5)
    assert travelled[1] < travelled[0] * 0.7


def test_group_members_share_plans_and_leave_together():
    demand = default_demand("10:00", "13:00", 200, "expo")
    agents = build_agents(demand, np.random.default_rng(5), clock_to_s(demand.arrival.gate_open))
    groups: dict[int, list] = {}
    for agent in agents:
        groups.setdefault(agent.group_id, []).append(agent)
    multi = [members for members in groups.values() if len(members) > 1]
    assert multi
    for members in multi:
        assert len({a.arrival_s for a in members}) == 1
        assert len({a.departure_s for a in members}) == 1
        assert all(a.wishes == members[0].wishes and a.interest == members[0].interest for a in members)


@pytest.mark.slow
def test_groups_stay_close_while_inside(case):
    layout, demand, _ = prepare_for_simulation(case.layout, default_demand("13:30", "16:30", 80, "expo"))
    summary = simulate(Case(case.venue, layout, demand), RunOptions(seed=2)).summary
    # 20 x 15m 홀에서 아무 두 사람의 평균 거리는 약 7m입니다. 일행은 리더 곁에 머물러야 합니다.
    hall = math.hypot(20, 15)
    assert summary["group_spread_m"] is not None
    assert summary["group_spread_m"] < hall * 0.2
