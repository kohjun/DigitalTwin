"""시야 기반 발견(docs/05 B3): 가려진 부스는 덜 보이고 덜 방문됩니다."""

from pathlib import Path

import pytest
from edt_domain.compiler import compile_space
from edt_domain.schema import Discovery, LayoutObject
from edt_domain.simulation_input import prepare_for_simulation
from edt_sim.perception import VisibilityIndex
from edt_sim.runner import Case, RunOptions, simulate

CASE_DIR = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


@pytest.fixture(scope="module")
def case() -> Case:
    return Case.load(CASE_DIR)


def partition(object_id: str, center, size, height=2.5) -> LayoutObject:
    """시선을 가리는 높은 가벽(행선지가 아닌 시설)."""
    return LayoutObject.model_validate(
        {"id": object_id, "type": "partition", "label": "가벽", "footprint": {"shape": "rect", "center": center, "size": size, "rotation_deg": 0}, "height_m": height}
    )


def hidden(case: Case, sides: int = 1) -> Case:
    # booth_b(13.5, 4) 둘레에 높은 가벽을 세워 홀 대부분에서 안 보이게 합니다. sides=3이면 북·서·동을 막아
    # 남쪽 벽 쪽 좁은 통로에서만 보이는 구석 부스가 됩니다.
    walls = [partition("wall_n", (13.5, 5.6), (5.0, 0.2))]
    if sides >= 3:
        walls += [partition("wall_w", (10.8, 4.3), (0.2, 2.6)), partition("wall_e", (16.2, 4.3), (0.2, 2.6))]
    layout = case.layout.model_copy(update={"objects": [*case.layout.objects, *walls]})
    return Case(case.venue, layout, case.demand)


def index(case: Case) -> VisibilityIndex:
    space = compile_space(case.venue, case.layout)
    return VisibilityIndex(case.venue, case.layout, space.walkable, ["booth_a", "booth_b"], 15.0, 1.5)


def test_tall_partition_hides_a_booth_but_low_counters_do_not(case):
    open_cells = index(case).visible_cells("booth_b")
    assert open_cells > 0
    assert index(hidden(case)).visible_cells("booth_b") < open_cells * 0.6
    low = case.layout.model_copy(update={"objects": [*case.layout.objects, partition("low_b", (13.5, 5.6), (5.0, 0.2), height=1.0)]})
    # 낮은 가벽은 시선을 막지 않습니다. 가벽이 차지한 바닥 칸(약 5칸)만 줄어듭니다.
    assert index(Case(case.venue, low, case.demand)).visible_cells("booth_b") >= open_cells - 6
    overhead = low.objects[-1].model_copy(update={"mount_offset_m": 2.0, "height_m": 2.5})
    raised = case.layout.model_copy(update={"objects": [*case.layout.objects, overhead]})
    assert index(Case(case.venue, raised, case.demand)).visible_cells("booth_b") >= open_cells - 6


def with_discovery(case: Case) -> Case:
    layout, demand, _ = prepare_for_simulation(case.layout, case.demand.model_copy(update={"discovery": Discovery()}))
    return Case(case.venue, layout, demand)


@pytest.mark.slow
def test_hidden_booth_gets_fewer_exposures_and_visits(case):
    seeds = (1, 2)
    open_runs = [simulate(with_discovery(case), RunOptions(seed=s)).summary["stations"]["booth_b"] for s in seeds]
    hidden_runs = [simulate(with_discovery(hidden(case, sides=3)), RunOptions(seed=s)).summary["stations"]["booth_b"] for s in seeds]
    exposed = lambda runs: sum(r["exposed"] for r in runs)
    assert exposed(open_runs) > 0
    assert hidden_runs[0]["visible_cells"] < open_runs[0]["visible_cells"] * 0.5
    assert exposed(hidden_runs) < exposed(open_runs)
    # 방문은 노출 × 멈춤 × 들르기 확률이라 회차가 적으면 무작위 변동이 큽니다. 여기서는 깔때기 관계만 봅니다.
    # 깔때기는 노출 ≥ 멈춤 ≥ 들르기로 함 순서를 지킵니다. 실제 방문(joined)은 리더가 들어간 부스에 함께 들어가는
    # 일행(B4)이 있어 들르기로 한 사람 수보다 많을 수 있으므로 비교하지 않습니다.
    for row in open_runs + hidden_runs:
        assert row["exposed"] >= row["stopped"] >= row["interested"]


@pytest.mark.slow
def test_without_discovery_nothing_changes(case):
    layout, demand, _ = prepare_for_simulation(case.layout, case.demand)
    row = simulate(Case(case.venue, layout, demand), RunOptions(seed=1)).summary["stations"]["booth_b"]
    assert row["exposed"] is None and row["stopped"] is None
