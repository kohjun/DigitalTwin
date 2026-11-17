"""시간대별 혼잡 지도(docs/05 B1 남은 부분)."""

from pathlib import Path

import pytest
from edt_domain.results import aggregate_slot_maps
from edt_domain.schema import BreakWindow, Program
from edt_domain.simulation_input import default_demand, prepare_for_simulation
from edt_sim.runner import Case, RunOptions, simulate

CASE_DIR = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


def run_row(key, cells, peak, crowded):
    return {
        "slots": {
            "origin": [0.0, 0.0],
            "cell_m": 1.0,
            "nx": 20,
            "ny": 15,
            "rows": [{"key": key, "label": "세션 집결", "kind": "gather", "start": "14:15", "end": "14:30", "peak_pm2": peak, "crowded_cells": crowded, "cells": cells}],
        }
    }


def test_aggregation_averages_cells_and_treats_missing_runs_as_empty():
    runs = [
        run_row("gather:a", [[5, 5, 2.0], [6, 5, 1.0]], 2.0, 2),
        run_row("gather:a", [[5, 5, 4.0]], 4.0, 1),
        run_row("gather:a", [], 0.0, 0),
        run_row("gather:a", [[5, 5, 3.0]], 3.0, 1),
    ]
    merged = aggregate_slot_maps(runs)
    assert (merged["nx"], merged["ny"], merged["cell_m"]) == (20, 15, 1.0)
    (slot,) = merged["slots"]
    cells = {(x, y): (mean, p90) for x, y, mean, p90 in slot["cells"]}
    # (5,5): 값 2, 4, 없음(0), 3 → 평균 2.25. (6,5): 값 1 하나와 세 회차 없음 → 평균 0.25
    assert cells[(5, 5)][0] == pytest.approx(2.25)
    assert cells[(6, 5)][0] == pytest.approx(0.25)
    assert slot["cells"][0][:2] == [5, 5]  # 가장 붐비는 칸이 먼저
    assert slot["peak"]["mean"] == pytest.approx(2.25)
    assert aggregate_slot_maps([{}]) is None


@pytest.mark.slow
def test_session_gather_slot_is_crowded_near_the_stage():
    case = Case.load(CASE_DIR)
    demand = default_demand("13:30", "16:30", 60, "expo").model_copy(
        update={
            "programs": [Program(object_id="stage_1", start="15:00", end="15:30", attendance=0.9, source="default", title="공연", kind="performance")],
            "breaks": [BreakWindow(label="휴식", start="14:20", end="14:40", share=0.5)],
        }
    )
    layout, demand, _ = prepare_for_simulation(case.layout, demand)
    summary = simulate(Case(case.venue, layout, demand), RunOptions(seed=1)).summary
    slots = {row["key"]: row for row in summary["slots"]["rows"]}
    gather = next(row for key, row in slots.items() if key.startswith("gather:"))
    assert gather["label"] == "공연 집결"
    assert (gather["start"], gather["end"]) == ("14:40", "15:00")
    assert gather["peak_pm2"] > 0.5
    # 가장 붐비는 칸은 무대 서는 영역(x 9–17, y 8.5–12) 3m 안쪽입니다(정원이 찬 뒤 주변에 서서 보는 사람 포함).
    hottest = max(gather["cells"], key=lambda c: c[2])
    assert 6 <= hottest[0] <= 20 and 5 <= hottest[1] <= 15
    kinds = {row["kind"] for row in slots.values()}
    # 퇴장 피크 시간대에는 이미 모두 나간 뒤라 슬롯이 없을 수 있습니다(머무는 시간이 정해진 유형).
    assert {"gather", "after", "break", "arrival"} <= kinds
    assert summary["slots"]["cell_m"] == 1.0
