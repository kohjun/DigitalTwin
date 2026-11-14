"""검증 절차 자체의 시험. 시뮬레이션 1회를 현실로 두고 합성 측정값을 만듭니다.

- 현실이 모델과 같으면 측정값 대부분이 예측 범위 안에 들어와야 합니다.
- 서비스 시간을 틀리게 넣은 예측은 나빠지고, 실측 입력 재실행은 그 입력 오차를 회복해야 합니다.
"""

import json
from pathlib import Path

import pytest
from edt_domain.commands import AddObject, AddZone, ConfigureService, apply_commands
from edt_domain.observations import ObservationSet
from edt_domain.results import aggregate_runs
from edt_domain.scenario import ScaleServiceTime, SetArrivalBins, SetServiceTime, apply_scenario
from edt_domain.schema import LayoutDoc, LayoutObject, TimeWindow, VenueGeometry, Zone
from edt_domain.simulation_input import default_demand, prepare_for_simulation
from edt_domain.validation import evaluate, rerun_ops
from edt_sim.field import synthetic_observations
from edt_sim.runner import Case, Run, RunOptions, simulate

ROOT = Path(__file__).parents[3]
SEEDS = range(1001, 1007)
pytestmark = pytest.mark.slow


def build_case() -> Case:
    venue = VenueGeometry.model_validate(json.loads((ROOT / "fixtures" / "venues" / "sample_hall" / "venue.json").read_text(encoding="utf-8")))

    def booth(object_id, center):
        return LayoutObject.model_validate(
            {"id": object_id, "type": "booth", "label": object_id, "footprint": {"shape": "rect", "center": center, "size": (3, 2), "rotation_deg": 0}, "height_m": 2.0}
        )

    hours = [TimeWindow(start="13:30", end="16:00")]
    commands = [AddObject(op="add_object", object=booth(i, c)) for i, c in (("a", (4.5, 3.9)), ("b", (10.5, 3.9)), ("c", (15.7, 3.9)))]
    commands += [ConfigureService(op="configure_service", id=i, mode="servers", hours=hours, units=1, service_time_s=(40, 60, 100), queue_length_m=4) for i in "abc"]
    # 홀을 가로 세 칸, 세로 두 칸으로 나눈 여섯 구역입니다. 입구는 서쪽 벽에 있습니다.
    commands += [
        AddZone(op="add_zone", zone=Zone(id=f"z{c}{r}", label=f"구역 {c}{r}", polygon=[(x, y), (x + 20 / 3, y), (x + 20 / 3, y + 7.5), (x, y + 7.5)]))
        for c, x in enumerate((0, 20 / 3, 40 / 3))
        for r, y in enumerate((0, 7.5))
    ]
    layout, demand, _ = prepare_for_simulation(apply_commands(LayoutDoc(schema_version="1.0"), commands), default_demand("14:00", "15:00", 30))
    return Case(venue=venue, layout=layout, demand=demand)


def predict(case: Case) -> dict:
    return aggregate_runs([simulate(case, RunOptions(seed=s)).summary for s in SEEDS])


def observe(case: Case, seed: int) -> ObservationSet:
    run = Run(case, RunOptions(seed=seed))
    return ObservationSet(observations=synthetic_observations(run, run.run(), seed=seed))


def criterion(report, key):
    return next(c for c in report.criteria if c.key == key)


@pytest.fixture(scope="module")
def prediction():
    case = build_case()
    return case, predict(case)


def test_reality_drawn_from_the_model_falls_inside_the_bands(prediction):
    case, aggregate = prediction
    report = evaluate(aggregate, observe(case, 7001))
    assert report.synthetic
    assert len(report.points) >= 30
    assert report.coverage >= 0.6
    assert criterion(report, "entry_complete").verdict == "pass"
    # 구역 여섯 곳을 모두 쟀으므로 상위 구역 비교가 판정됩니다.
    assert criterion(report, "top_zones").verdict != "not_evaluated"
    assert len(report.zones) == 6


def test_rerun_with_measured_inputs_recovers_input_error(prediction):
    case, aggregate = prediction
    # 현실에서는 부스 서비스가 계획보다 1.8배 오래 걸렸습니다.
    slow_layout, _ = apply_scenario(case.layout, case.demand, [ScaleServiceTime(op="scale_service_time", object_type="booth", factor=1.8)])
    reality = observe(Case(venue=case.venue, layout=slow_layout, demand=case.demand), 7002)

    fixed = evaluate(aggregate, reality)
    baseline = evaluate(aggregate, observe(case, 7001))
    assert fixed.coverage < baseline.coverage

    ops = rerun_ops(reality, {"a", "b", "c"})
    parsed = [SetArrivalBins.model_validate(op) if op["op"] == "set_arrival_bins" else SetServiceTime.model_validate(op) for op in ops]
    layout, demand = apply_scenario(case.layout, case.demand, parsed)
    rerun = evaluate(predict(Case(venue=case.venue, layout=layout, demand=demand)), reality)

    assert rerun.coverage > fixed.coverage
    assert criterion(rerun, "wait_error").value < criterion(fixed, "wait_error").value
