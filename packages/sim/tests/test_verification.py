"""검증 시험 T1-T4, T8. 정의는 docs/04-simulation-design.md 11절에 있습니다."""

from pathlib import Path

import numpy as np
import pytest
from edt_sim.engine import EngineConfig
from edt_sim.runner import NULL_COORD, Case, RunOptions, simulate
from edt_sim.verification import PUBLISHED_SPECIFIC_FLOW, specific_flow
from shapely import contains_xy

CASE_DIR = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


def scaled(case: Case, factor: int) -> Case:
    """같은 시간대에 참가자를 factor배로 늘려 대기열을 포화시킵니다."""
    demand = case.demand
    arrival = demand.arrival.model_copy(
        update={"bins": [b.model_copy(update={"count": b.count * factor}) for b in demand.arrival.bins]}
    )
    departure = demand.departure.model_copy(
        update={"bins": [b.model_copy(update={"count": b.count * factor}) for b in demand.departure.bins]}
    )
    return Case(
        venue=case.venue,
        layout=case.layout,
        demand=demand.model_copy(
            update={"total_participants": demand.total_participants * factor, "arrival": arrival, "departure": departure}
        ),
    )


@pytest.fixture(scope="module")
def case() -> Case:
    return Case.load(CASE_DIR)


@pytest.fixture(scope="module")
def result(case):
    return simulate(case, RunOptions(seed=1))


@pytest.mark.slow
@pytest.mark.parametrize(("width", "people"), [(1.0, 60), (2.0, 120)])
def test_t1_door_flow_is_within_published_range(width, people):
    flows = [specific_flow(width, EngineConfig(), people, seed) for seed in range(1, 5)]
    low, high = PUBLISHED_SPECIFIC_FLOW
    assert low <= float(np.mean(flows)) <= high, flows


@pytest.mark.slow
def test_t2_same_seed_reproduces_the_trajectory(case, result):
    again = simulate(case, RunOptions(seed=1))
    other = simulate(case, RunOptions(seed=2))
    assert again.summary["trajectory_sha256"] == result.summary["trajectory_sha256"]
    assert other.summary["trajectory_sha256"] != result.summary["trajectory_sha256"]


@pytest.mark.slow
def test_t3_everyone_is_accounted_for(result):
    s = result.summary
    assert s["participants"] == s["entered"] + s["still_outside"]
    assert s["entered"] == s["exited"] + s["abandoned"] + s["still_inside"]


@pytest.mark.slow
def test_m0_exit_all_fifty_complete_the_visit(result):
    s = result.summary
    assert (s["participants"], s["exited"], s["abandoned"]) == (50, 50, 0)
    assert s["stations"]["reception_1"]["served"] == 50
    assert s["stations"]["booth_a"]["served"] > 0


@pytest.mark.slow
def test_t4_positions_stay_inside_the_walkable_area(result):
    placed = result.positions[..., 0] != NULL_COORD
    x = result.positions[..., 0][placed] / 100.0
    y = result.positions[..., 1][placed] / 100.0
    assert x.size > 0
    # 재생 좌표가 cm로 반올림되므로 그만큼의 허용치를 둡니다.
    assert contains_xy(result.space.walkable.buffer(0.02), x, y).all()


@pytest.mark.slow
@pytest.mark.parametrize("seed", [1, 2, 3])
def test_t8_stuck_ratio_is_below_one_percent(case, seed):
    summary = simulate(case, RunOptions(seed=seed)).summary
    assert summary["stuck_ratio"] < 0.01, summary


@pytest.mark.slow
@pytest.mark.parametrize("seed", [1, 2])
def test_t8_saturated_queues_do_not_trap_people(case, seed):
    summary = simulate(scaled(case, 2), RunOptions(seed=seed)).summary
    assert max(s["queue_peak"] for s in summary["stations"].values()) >= 9, "대기열이 포화되지 않았습니다"
    assert summary["stuck_ratio"] < 0.01, summary
    assert summary["abandoned"] == 0, summary
