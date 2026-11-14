"""현장 측정값 형식, 예측 대 실측 판정, 실측 재실행 연산, 행동 모델 보정."""

import pytest
from edt_domain.behavior import BehaviorParams, TypeCalibration, calibrate
from edt_domain.commands import AddObject, apply_commands
from edt_domain.observations import Observation, ObservationSet, checkin_complete_s, fit_duration
from edt_domain.scenario import SetArrivalBins, SetServiceTime, apply_scenario
from edt_domain.schema import Bin, FixedDist, LayoutDoc, LayoutObject, TriangularDist
from edt_domain.simulation_input import default_demand, prepare_for_simulation
from edt_domain.validation import evaluate, rerun_ops
from pydantic import ValidationError


def band(mean, p10=None, p90=None):
    return {"mean": mean, "p10": mean if p10 is None else p10, "p90": mean if p90 is None else p90}


def obs(kind, value, target=None, start=None, end=None):
    return Observation(kind=kind, target_ref=target, t_start=start, t_end=end, value=value)


def aggregate(queue_bands, entered_bands, wait=None, served=None, entry95=None):
    return {
        "global": {"entry_complete_95_s": entry95} if entry95 else {},
        "objects": {"b1": {"label": "부스 1", "kind": "queue", **({"wait_mean_s": wait} if wait else {}), **({"served": served} if served else {})}},
        "series": {"origin": "13:30", "step_s": 300, "entered": entered_bands, "queues": {"b1": queue_bands}},
    }


def test_observation_shape_is_checked():
    with pytest.raises(ValidationError):
        Observation(kind="queue_count", value=3, t_start="14:00")
    with pytest.raises(ValidationError):
        Observation(kind="checkin_count", value=3, t_start="14:05", t_end="14:00")
    with pytest.raises(ValidationError):
        Observation(kind="queue_count", target_ref="b1", t_start="14:00", value=2.5)
    assert Observation(kind="service_time", target_ref="b1", value=42.5).value == 42.5


def test_fit_duration_keeps_the_sample_mean():
    samples = [30, 40, 45, 50, 50, 55, 60, 60, 70, 90] * 3
    fitted = fit_duration(samples)
    assert isinstance(fitted, TriangularDist)
    assert fitted.min <= fitted.mode <= fitted.max
    assert (fitted.min + fitted.mode + fitted.max) / 3 == pytest.approx(55, abs=2)
    assert fit_duration([40, 60]) == FixedDist(dist="fixed", value=50.0)
    assert fit_duration([]) is None


def test_checkin_completion_is_interpolated_inside_a_bin():
    observations = ObservationSet(observations=[obs("checkin_count", 50, start="13:30", end="13:40"), obs("checkin_count", 50, start="13:40", end="13:50")])
    # 95명째는 둘째 구간의 90% 지점입니다.
    assert checkin_complete_s(observations) == pytest.approx(13 * 3600 + 40 * 60 + 540)


def test_evaluate_counts_points_inside_the_band():
    queue = [band(0), band(2, 1, 4), band(5, 3, 8), band(1, 0, 2)]
    entered = [band(0), band(40, 30, 50), band(80, 70, 90), band(100, 95, 100)]
    observations = ObservationSet(
        observations=[
            obs("queue_count", 3, "b1", "13:35"),
            obs("queue_count", 12, "b1", "13:40"),
            obs("queue_count", 0, "b1", "13:55"),
            obs("checkin_count", 45, start="13:30", end="13:35"),
            obs("checkin_count", 30, start="13:35", end="13:40"),
        ]
    )
    report = evaluate(aggregate(queue, entered), observations)
    by_kind = {(p.kind, p.time): p.inside for p in report.points}
    assert by_kind[("queue_count", "13:35")] is True
    assert by_kind[("queue_count", "13:40")] is False
    # 시계열이 끝난 뒤의 대기는 0으로 봅니다.
    assert by_kind[("queue_count", "13:55")] is True
    assert by_kind[("entry_cumulative", "13:35")] is True
    assert by_kind[("entry_cumulative", "13:40")] is True
    # 실측도 0, 예측도 0인 점은 거저 맞으므로 포함률에서 뺍니다.
    assert [p.trivial for p in report.points if p.time == "13:55"] == [True]
    assert report.coverage == pytest.approx(3 / 4)
    coverage = next(c for c in report.criteria if c.key == "coverage")
    assert coverage.verdict == "pass"
    assert next(c for c in report.criteria if c.key == "top_zones").verdict == "not_evaluated"


def test_wait_and_entry_criteria_use_plan_targets():
    queue = [band(0)] * 4
    entered = [band(0), band(50), band(100), band(100)]
    observations = ObservationSet(
        observations=[
            *[obs("wait_time", 100, "b1") for _ in range(10)],
            obs("checkin_count", 50, start="13:30", end="13:35"),
            obs("checkin_count", 50, start="13:35", end="13:40"),
        ]
    )
    # 실측 95% 입장은 13:39:30, 예측은 개장 후 600초(13:40)입니다.
    good = evaluate(aggregate(queue, entered, wait=band(120, 90, 150), entry95=band(600, 540, 660)), observations)
    criteria = {c.key: c for c in good.criteria}
    assert criteria["wait_error"].value == pytest.approx(0.2)
    assert criteria["wait_error"].verdict == "pass"
    assert criteria["entry_complete"].verdict == "pass"
    bad = evaluate(aggregate(queue, entered, wait=band(200, 150, 250), entry95=band(1200, 1100, 1300)), observations)
    criteria = {c.key: c for c in bad.criteria}
    assert criteria["wait_error"].verdict == "fail"
    assert criteria["entry_complete"].verdict == "fail"
    assert bad.verdict == "fail"


def test_evaluate_warns_about_unknown_facilities_and_old_predictions():
    observations = ObservationSet(observations=[obs("queue_count", 1, "missing", "13:40")])
    report = evaluate({"objects": {}, "global": {}}, observations)
    assert report.points == []
    assert report.verdict == "not_evaluated"
    assert any("시각별 기록" in w for w in report.warnings)
    assert any("missing" in w for w in report.warnings)


def booth_layout():
    booth = LayoutObject.model_validate(
        {"id": "b1", "type": "booth", "label": "부스 1", "footprint": {"shape": "rect", "center": (5, 5), "size": (3, 2), "rotation_deg": 0}, "height_m": 2.0}
    )
    return apply_commands(LayoutDoc(schema_version="1.0"), [AddObject(op="add_object", object=booth)])


def test_rerun_ops_replace_arrivals_and_service_time():
    layout, demand, _ = prepare_for_simulation(booth_layout(), default_demand("14:00", "16:00", 100))
    observations = ObservationSet(
        observations=[
            obs("checkin_count", 30, start="13:20", end="13:40"),
            obs("checkin_count", 50, start="13:40", end="14:00"),
            *[obs("service_time", v, "b1") for v in (100, 110, 120, 130, 140, 150)],
        ]
    )
    ops = rerun_ops(observations, {"b1"})
    assert [op["op"] for op in ops] == ["set_arrival_bins", "set_service_time"]
    new_layout, new_demand = apply_scenario(
        layout, demand, [SetArrivalBins.model_validate(ops[0]), SetServiceTime.model_validate(ops[1])]
    )
    assert new_demand.total_participants == 80
    assert sum(b.count for b in new_demand.departure.bins) == 80
    # 실측 입장이 개장보다 일찍 시작했으면 개장 시각을 앞당깁니다.
    assert new_demand.arrival.gate_open == "13:20"
    assert new_demand.arrival.source == "measured"
    service = new_layout.objects[0].service
    assert service.source == "measured"
    assert (service.dwell_time_s.min + service.dwell_time_s.mode + service.dwell_time_s.max) / 3 == pytest.approx(125, abs=3)


def test_calibration_sets_type_defaults_for_the_next_event():
    layout, _, _ = prepare_for_simulation(booth_layout(), default_demand("14:00", "16:00", 100))
    observations = ObservationSet(
        observations=[
            obs("checkin_count", 200, start="13:30", end="14:30"),
            obs("visitor_count", 50, "b1"),
            *[obs("service_time", v, "b1") for v in range(60, 120, 2)],
        ]
    )
    params, notes = calibrate(observations, layout)
    booth = params.types["booth"]
    assert booth.visit_probability == 0.25
    assert booth.samples == 30
    assert any("재방문" in n for n in notes)

    resolved, demand, defaults = prepare_for_simulation(booth_layout(), default_demand("14:00", "16:00", 100), params)
    assert defaults == ["b1"]
    assert demand.profiles[0].visit_probability["b1"] == 0.25
    assert resolved.objects[0].service.dwell_time_s == booth.duration_s
    assert resolved.objects[0].service.source == "observed"


def test_calibration_never_overrides_values_the_planner_entered():
    params = BehaviorParams(types={"booth": TypeCalibration(visit_probability=0.9)})
    demand = default_demand("14:00", "16:00", 100)
    demand = demand.model_copy(update={"profiles": [demand.profiles[0].model_copy(update={"visit_probability": {"b1": 0.3}})]})
    _, resolved, _ = prepare_for_simulation(booth_layout(), demand, params)
    assert resolved.profiles[0].visit_probability["b1"] == 0.3


def test_set_arrival_bins_rejects_empty_counts():
    layout, demand, _ = prepare_for_simulation(booth_layout(), default_demand("14:00", "16:00", 100))
    with pytest.raises(Exception, match="0명"):
        apply_scenario(layout, demand, [SetArrivalBins(op="set_arrival_bins", bins=[Bin(start="13:30", end="13:40", count=0)])])
