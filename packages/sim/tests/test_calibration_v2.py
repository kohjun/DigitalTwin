"""행동 모델 v2 현장 보정(docs/05 B5): 합성 측정값으로 판정·보정 절차를 시험합니다."""

from pathlib import Path

import pytest
from edt_domain.behavior import calibrate
from edt_domain.observations import Observation, ObservationSet
from edt_domain.results import aggregate_runs
from edt_domain.schema import Program
from edt_domain.simulation_input import default_demand, prepare_for_simulation
from edt_domain.validation import evaluate
from edt_sim.field import synthetic_observations
from edt_sim.runner import Case, Run, RunOptions

CASE_DIR = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


def test_observation_shapes_for_new_kinds():
    with pytest.raises(ValueError):
        Observation(kind="booth_exposed", value=10)  # 부스를 지정해야 합니다
    with pytest.raises(ValueError):
        Observation(kind="session_count", target_ref="stage_1", value=10)  # 측정 시각이 필요합니다
    Observation(kind="stay_time", value=42.5)  # 유형 없이도 받습니다
    Observation(kind="group_size", value=3)


def test_funnel_calibration_from_counts():
    rows = [
        Observation(kind="booth_exposed", target_ref="a", value=200),
        Observation(kind="booth_stopped", target_ref="a", value=80),
        Observation(kind="visitor_count", target_ref="a", value=40),
        Observation(kind="booth_exposed", target_ref="b", value=100),
        Observation(kind="booth_stopped", target_ref="b", value=40),
        Observation(kind="visitor_count", target_ref="b", value=20),
        *[Observation(kind="group_size", value=size) for size in [1] * 10 + [2] * 15 + [3] * 5],
        *[Observation(kind="stay_time", target_ref="general", value=v) for v in (60, 80, 95, 110, 130, 150)],
    ]
    from edt_domain.schema import LayoutDoc

    params, _ = calibrate(ObservationSet(observations=rows), LayoutDoc(schema_version="1.0"))
    assert params.discovery.stop_rate == pytest.approx(0.4)
    assert params.discovery.visit_given_exposure == pytest.approx(0.2)
    assert params.group_size == {"1": pytest.approx(0.333, abs=0.001), "2": 0.5, "3": pytest.approx(0.167, abs=0.001)}
    assert params.profiles["general"].stay_min is not None

    # 보정값은 기본값 자리에만 들어갑니다.
    demand = default_demand("10:00", "13:00", 100, "expo")
    _, applied, _ = prepare_for_simulation(LayoutDoc(schema_version="1.0"), demand, params)
    assert applied.discovery.stop_base == pytest.approx(0.4)
    assert applied.discovery.source == "observed"
    assert applied.profiles[1].stay_min == params.profiles["general"].stay_min
    assert all(p.group_size == params.group_size for p in applied.profiles)


@pytest.mark.slow
def test_synthetic_v2_measurements_fall_inside_the_prediction():
    case = Case.load(CASE_DIR)
    demand = default_demand("13:30", "16:30", 80, "expo").model_copy(
        update={"programs": [Program(object_id="stage_1", start="14:30", end="15:00", attendance=0.6, source="default")]}
    )
    layout, demand, _ = prepare_for_simulation(case.layout, demand)
    prepared = Case(case.venue, layout, demand)
    runs = []
    for seed in (1, 2, 3):
        run = Run(prepared, RunOptions(seed=seed))
        runs.append((run, run.run()))
    aggregate = aggregate_runs([result.summary for _, result in runs])
    reality, reality_result = runs[1]
    observations = ObservationSet(observations=synthetic_observations(reality, reality_result))
    report = evaluate(aggregate, observations)
    kinds = {p.kind for p in report.points}
    assert {"booth_exposed", "booth_stopped", "session_count", "stay_mean"} <= kinds
    v2 = [p for p in report.points if p.kind in ("booth_exposed", "booth_stopped", "session_count", "stay_mean") and not p.trivial]
    # 현실로 쓴 회차가 예측 묶음 안에 있으므로 대부분 범위 안에 들어와야 합니다.
    assert sum(p.inside for p in v2) / len(v2) >= 0.7
