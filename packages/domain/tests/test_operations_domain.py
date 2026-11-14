import json
from pathlib import Path

import pytest
from edt_domain.capacity import effective_units, precheck
from edt_domain.commands import (
    AddObject,
    AssignStaff,
    ClearService,
    CommandError,
    ConfigureService,
    RemoveStaff,
    apply_commands,
)
from edt_domain.layout_report import validate_layout
from edt_domain.results import (
    aggregate_runs,
    band,
    can_stop_early,
    compare_runs,
    count_sources,
    representative_index,
)
from edt_domain.scenario import (
    CloseOpening,
    ConcentrateDeparture,
    ReshapeArrival,
    ScaleParticipants,
    ScaleServiceTime,
    SetVisitProbability,
    apply_scenario,
)
from edt_domain.schema import (
    LayoutDoc,
    LayoutObject,
    ServersService,
    StaffAssignment,
    TimeWindow,
    VenueGeometry,
)
from edt_domain.simulation_input import default_demand, prepare_for_simulation

CASE = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"
HOURS = [TimeWindow(start="13:30", end="18:30")]


@pytest.fixture
def venue():
    return VenueGeometry.model_validate(json.loads((CASE / "venue.json").read_text(encoding="utf-8")))


def obj(object_id, center=(8.0, 4.0), kind="booth", rotation=0.0):
    return LayoutObject.model_validate(
        {
            "id": object_id,
            "type": kind,
            "label": object_id,
            "footprint": {"shape": "rect", "center": center, "size": [3, 2], "rotation_deg": rotation},
            "height_m": 2,
        }
    )


def configured(**kwargs):
    defaults = {"op": "configure_service", "id": "a", "mode": "servers", "hours": HOURS, "units": 2, "service_time_s": (100, 120, 140)}
    return ConfigureService(**{**defaults, **kwargs})


def layout_with(*commands, objects=None):
    start = LayoutDoc(schema_version="1.0", objects=objects or [obj("a")])
    return apply_commands(start, list(commands))


def test_configure_builds_a_queue_in_front_of_the_object(venue):
    layout = layout_with(configured(queue_length_m=4))
    service = layout.objects[0].service
    assert isinstance(service, ServersService)
    assert service.access_point == (8.0, 2.7)
    assert service.queue.path == [(8.0, 2.2), (12.0, 2.2)]
    assert validate_layout(venue, layout).issues == []


def test_configure_follows_rotation_and_side():
    layout = layout_with(configured(side="right"), objects=[obj("a", rotation=90.0)])
    # 90도 돌린 시설의 오른쪽은 +y 방향입니다.
    x, y = layout.objects[0].service.access_point
    assert x == pytest.approx(8.0, abs=0.01)
    assert y == pytest.approx(4.0 + 1.5 + 0.3, abs=0.01)


def test_queue_into_a_wall_is_reported(venue):
    layout = layout_with(configured(queue_length_m=30))
    assert "L-08" in {i.code for i in validate_layout(venue, layout).issues}


def test_invalid_service_times_are_rejected():
    with pytest.raises(CommandError):
        layout_with(configured(service_time_s=(200, 100, 300)))


def test_clear_service_returns_to_defaults():
    layout = layout_with(configured(), ClearService(op="clear_service", id="a"))
    assert layout.objects[0].service is None


def staff(n, object_id="a"):
    return StaffAssignment(id=f"st{n}", role="booth", assigned_object=object_id, position=(0, 0), shift={"start": "13:00", "end": "18:00"})


def test_staff_limits_open_units():
    service = layout_with(configured(units=4, staff_required=4)).objects[0].service
    assert effective_units(service, 2, True) == 2
    assert effective_units(service, 9, True) == 4
    assert effective_units(service, 0, True) == 1
    assert effective_units(service, 0, False) == 4


def test_assign_and_remove_staff():
    layout = layout_with(AssignStaff(op="assign_staff", staff=staff(1)), RemoveStaff(op="remove_staff", staff_id="st1"))
    assert layout.staff == []


def prepared(layout, participants=100):
    return prepare_for_simulation(layout, default_demand("14:00", "18:00", participants))[:2]


def test_precheck_matches_the_spec_throughput_example(venue):
    # 기획서 예시: 5분, 4명이면 시간당 48명, 교체 30초면 약 43.6명.
    layout = layout_with(configured(mode="batch", units=1, capacity_per_unit=4, service_time_s=(300, 300, 300), turnover_s=0))
    report = precheck(venue, *prepared(layout))
    assert report.facilities[0].capacity_per_h == pytest.approx(48.0)
    layout = layout_with(configured(mode="batch", units=1, capacity_per_unit=4, service_time_s=(300, 300, 300), turnover_s=30))
    assert precheck(venue, *prepared(layout)).facilities[0].capacity_per_h == pytest.approx(43.6, abs=0.1)


def test_precheck_warns_when_demand_exceeds_capacity(venue):
    layout = layout_with(configured(units=1, service_time_s=(600, 600, 600)))
    report = precheck(venue, *prepared(layout, 500))
    assert report.facilities[0].status == "over"
    assert "L-09" in {i.code for i in report.issues}


def test_precheck_quiet_when_there_is_slack(venue):
    report = precheck(venue, *prepared(layout_with(configured(units=4, service_time_s=(30, 30, 30))), 20))
    assert report.facilities[0].status == "ok"
    assert report.issues == []


def test_precheck_flags_missing_staff(venue):
    layout = layout_with(configured(units=2, staff_required=2, service_time_s=(30, 30, 30)))
    assert "L-10" in {i.code for i in precheck(venue, *prepared(layout, 20)).issues}


def test_precheck_warns_when_reception_opens_after_the_gate(venue):
    # 기본 수요는 행사 30분 전(13:30)부터 입장합니다. 접수를 14:00에 열면 그 사이 도착한 사람이 기다립니다.
    reception = [obj("r", center=(5, 9), kind="reception")]
    late = layout_with(configured(id="r", units=4, service_time_s=(10, 20, 30), hours=[TimeWindow(start="14:00", end="18:00")]), objects=reception)
    early = layout_with(configured(id="r", units=4, service_time_s=(10, 20, 30), hours=[TimeWindow(start="13:30", end="18:00")]), objects=reception)
    late_issues = [i for i in precheck(venue, *prepared(late, 100)).issues if i.code == "L-12"]
    assert len(late_issues) == 1 and "13:30" in late_issues[0].message and "14:00" in late_issues[0].message
    assert "L-12" not in {i.code for i in precheck(venue, *prepared(early, 100)).issues}


def test_precheck_reports_main_entrance_load(venue):
    report = precheck(venue, *prepared(layout_with(configured()), 100))
    assert report.entrance.capacity_per_min == pytest.approx(156.0)
    assert report.entrance.peak_arrivals_per_min == pytest.approx(2.5)


def base():
    return prepared(LayoutDoc(schema_version="1.0", objects=[obj("a"), obj("r", center=(5, 9), kind="reception")]))


def test_scale_participants_keeps_totals_consistent():
    _, demand = apply_scenario(*base(), [ScaleParticipants(op="scale_participants", factor=1.3)])
    assert demand.total_participants == 130
    assert sum(b.count for b in demand.arrival.bins) == 130
    assert sum(b.count for b in demand.departure.bins) == 130


def test_reshape_arrival_concentrates_the_share():
    _, demand = apply_scenario(*base(), [ReshapeArrival(op="reshape_arrival", share=0.7, within_minutes=10)])
    peak = demand.arrival.bins[-1]
    assert (peak.start, peak.end, peak.count) == ("14:00", "14:10", 70)
    assert sum(b.count for b in demand.arrival.bins) == 100


def test_concentrate_departure_at_the_end():
    _, demand = apply_scenario(*base(), [ConcentrateDeparture(op="concentrate_departure", share=1.0, within_minutes=10)])
    assert [(b.start, b.end, b.count) for b in demand.departure.bins] == [("17:50", "18:00", 100)]


def test_visit_probability_and_service_time_changes():
    layout, demand = apply_scenario(
        *base(),
        [SetVisitProbability(op="set_visit_probability", object_id="a", value=0.95), ScaleServiceTime(op="scale_service_time", object_type="reception", factor=2.0)],
    )
    assert demand.profiles[0].visit_probability["a"] == 0.95
    reception = next(o for o in layout.objects if o.id == "r")
    assert reception.service.dwell_time_s.mode == 60


def test_closing_the_only_exit_blocks_the_run(venue):
    layout, _ = apply_scenario(*base(), [CloseOpening(op="close_opening", opening_id="op_exit_e")])
    assert validate_layout(venue, layout).blocked


def test_unknown_object_in_scenario_is_rejected():
    with pytest.raises(CommandError):
        apply_scenario(*base(), [SetVisitProbability(op="set_visit_probability", object_id="nope", value=0.5)])


def run_metrics(wait, peak=1.0, entry=100.0, bottlenecks=()):
    return {
        "wait_mean_s": wait,
        "peak_density_pm2": peak,
        "entry_complete_s": entry,
        "exit_complete_s": 10.0,
        "queue_peak_max": 3,
        "bottleneck_count": len(bottlenecks),
        "balks_total": 0,
        "completion_ratio": 1.0,
        "squeezes": 2,
        "entry_complete_95_s": entry,
        "bottlenecks": list(bottlenecks),
        "stations": {"a": {"label": "부스", "wait_mean_s": wait, "wait_p90_s": wait * 2, "wait_max_s": wait * 3, "queue_peak": 3, "utilization": 0.5, "served": 10, "balks": 0}},
    }


def test_band_reports_mean_and_percentiles():
    assert band([float(v) for v in range(11)]) == {"mean": 5.0, "p10": 1.0, "p90": 9.0}


def test_aggregate_collects_ranges_for_every_level():
    result = aggregate_runs([run_metrics(w) for w in (10.0, 20.0, 30.0)])
    assert result["run_count_effective"] == 3
    assert result["global"]["wait_mean_s"]["mean"] == 20.0
    assert result["objects"]["a"]["wait_mean_s"]["p90"] == 28.0


def test_bottlenecks_are_matched_across_runs():
    near = {"bbox": [1.0, 1.0, 3.0, 3.0], "delay_person_s": 100.0}
    shifted = {"bbox": [1.2, 1.0, 3.2, 3.0], "delay_person_s": 200.0}
    far = {"bbox": [10.0, 10.0, 12.0, 12.0], "delay_person_s": 50.0}
    result = aggregate_runs([run_metrics(1.0, bottlenecks=[near]), run_metrics(1.0, bottlenecks=[shifted, far]), run_metrics(1.0)])
    first, second = result["bottlenecks"]
    assert first["occurrence_rate"] == pytest.approx(0.667, abs=0.001)
    assert first["delay_person_s"]["mean"] == 150.0
    assert second["occurrence_rate"] == pytest.approx(0.333, abs=0.001)


def test_needs_more_runs_flags_noisy_results():
    assert aggregate_runs([run_metrics(w) for w in (1.0, 100.0, 5.0, 200.0)])["needs_more_runs"] is True
    assert aggregate_runs([run_metrics(w) for w in (100.0, 101.0, 99.0, 100.0)])["needs_more_runs"] is False


def test_early_stop_needs_eight_stable_runs():
    stable = [run_metrics(100.0 + (i % 3), entry=200.0 + (i % 2)) for i in range(8)]
    assert can_stop_early(stable) is True
    assert can_stop_early(stable[:7]) is False  # 최소 8회


def test_early_stop_waits_when_ranges_still_move():
    noisy = [run_metrics(w) for w in (60, 140, 80, 120, 100, 70, 130, 90)]
    assert can_stop_early(noisy) is False
    # 평균은 안정적이어도 마지막 두 회차가 P90을 크게 바꾸면 멈추지 않습니다.
    tail = [run_metrics(100.0) for _ in range(6)] + [run_metrics(100.0), run_metrics(160.0)]
    assert can_stop_early(tail) is False


def test_representative_is_closest_to_the_median():
    runs = [run_metrics(1.0), run_metrics(50.0), run_metrics(100.0)]
    assert representative_index(runs) == 1


def test_comparison_pairs_by_seed():
    a = {1: run_metrics(30.0), 2: run_metrics(20.0), 3: run_metrics(10.0)}
    b = {1: run_metrics(20.0), 2: run_metrics(25.0), 3: run_metrics(5.0), 9: run_metrics(999.0)}
    result = compare_runs(a, b)
    wait = next(m for m in result["metrics"] if m["key"] == "wait_mean_s")
    assert result["paired_seeds"] == 3
    assert (wait["b_better_runs"], wait["b_worse_runs"]) == (2, 1)
    assert wait["difference"]["mean"] == pytest.approx(-10 / 3, abs=0.01)


def test_count_sources_walks_nested_documents():
    assert count_sources({"a": {"source": "measured"}, "b": [{"source": "default"}, {"source": "default"}]}) == {"measured": 1, "default": 2}


def test_rest_area_is_visited_only_through_rest_probability():
    layout = LayoutDoc(schema_version="1.0", objects=[obj("a"), obj("rest", center=(14, 10), kind="rest_area")])
    resolved, demand, _ = prepare_for_simulation(layout, default_demand("14:00", "18:00", 10))
    assert next(o for o in resolved.objects if o.id == "rest").service.mode == "open"
    assert "rest" not in demand.profiles[0].visit_probability


def test_saved_probabilities_override_defaults_only_where_set():
    plan = default_demand("14:00", "18:00", 10)
    plan = plan.model_copy(update={"profiles": [plan.profiles[0].model_copy(update={"visit_probability": {"a": 0.9}})]})
    layout = LayoutDoc(schema_version="1.0", objects=[obj("a"), obj("b", center=(14, 4))])
    _, demand, _ = prepare_for_simulation(layout, plan)
    assert demand.profiles[0].visit_probability == {"a": 0.9, "b": 0.6}


def test_add_object_command_still_works_after_extending_the_union():
    layout = apply_commands(LayoutDoc(schema_version="1.0"), [AddObject(op="add_object", object=obj("x"))])
    assert layout.objects[0].id == "x"
