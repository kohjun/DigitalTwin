from pathlib import Path

import pytest
from edt_domain.capacity import precheck
from edt_domain.event_plan import EventPlan, compile_event_plan
from edt_domain.schema import DemandPlan, LayoutDoc, VenueGeometry
from edt_domain.simulation_input import prepare_for_simulation
from pydantic import ValidationError

CASE = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


@pytest.fixture
def hall():
    return LayoutDoc.model_validate_json((CASE / "layout.json").read_bytes())


def event(**changes):
    values = {"kind": "party", "participants": 37, "start": "18:00", "end": "19:03", "staff_count": 3}
    return EventPlan(**(values | changes))


def test_each_preset_has_distinct_arrivals_departures_visits_and_session(hall):
    demands = [
        compile_event_plan(event(kind=kind, participants=100), hall)[1]
        for kind in ("party", "wedding", "exhibition", "sports", "festival")
    ]
    assert len({tuple(b.count for b in d.arrival.bins) for d in demands}) == 5
    assert len({tuple(b.count for b in d.departure.bins) for d in demands}) == 5
    assert len({tuple(d.profiles[0].visit_probability.items()) for d in demands}) == 5
    assert len({d.programs[0].title for d in demands}) == 5
    for demand in demands:
        assert demand.itinerary.prefix == ["reception_1"]
        assert "reception_1" not in demand.profiles[0].visit_probability
        assert demand.programs[0].object_id == "stage_1"
        assert demand.programs[0].source == "default"
        assert demand.programs[0].start < demand.programs[0].end


@pytest.mark.parametrize("participants", [1, 2, 37, 1000])
@pytest.mark.parametrize(("start", "end"), [("00:00", "00:10"), ("22:16", "23:59")])
def test_boundaries_and_repeatability(hall, participants, start, end):
    plan = event(start=start, end=end, participants=participants)
    snapshot = hall.model_dump_json()
    layout, demand = compile_event_plan(plan, hall)
    for bins in (demand.arrival.bins, demand.departure.bins):
        assert sum(b.count for b in bins) == participants
        assert all(start <= b.start < b.end <= end for b in bins)
    assert demand.arrival.bins[0].start == start
    assert demand.departure.bins[-1].end == end
    assert all((s.shift.start, s.shift.end) == (start, end) for s in layout.staff)
    assert all((o.service.hours[0].start, o.service.hours[0].end) == (start, end) for o in layout.objects)
    assert DemandPlan.model_validate_json(demand.model_dump_json()) == demand
    assert compile_event_plan(EventPlan.model_validate_json(plan.model_dump_json()), layout) == (
        layout,
        demand,
    )
    assert hall.model_dump_json() == snapshot
    layout.objects.clear()
    assert hall.model_dump_json() == snapshot


def test_staff_has_effect_on_operating_units_and_excess_does_not_inflate_capacity(hall):
    venue = VenueGeometry.model_validate_json((CASE / "venue.json").read_bytes())
    for count, units in [(1, 1), (2, 2), (8, 2), (100, 2)]:
        layout, demand = compile_event_plan(event(staff_count=count), hall)
        assert len({s.id for s in layout.staff}) == count
        check = precheck(venue, layout, demand)
        desk = next(f for f in check.facilities if f.object_id == "reception_1")
        assert desk.effective_units == desk.assigned_staff == units
        assert any(i.code == "L-10" for i in check.issues) == (count < 6)
        assert sum(s.role == "guide" for s in layout.staff) == max(0, count - 6)
        assert compile_event_plan(event(staff_count=0), layout)[0].staff == layout.staff


def test_explicit_target_with_default_service_and_no_stage(hall):
    booth = hall.objects[1].model_copy(update={"service": None})
    layout = hall.model_copy(update={"objects": [booth]})
    assert not compile_event_plan(event(), layout)[1].programs
    plan = event(program_start="18:12", program_end="18:22", program_target_id=booth.id)
    revised, demand = compile_event_plan(plan, layout)
    compiled, ready, defaults = prepare_for_simulation(revised, demand)
    assert defaults == [booth.id]
    assert not ready.itinerary.prefix
    assert compiled.objects[0].service.mode == "open"
    program = ready.programs[0]
    assert (program.start, program.end, program.object_id) == ("18:12", "18:22", booth.id)


@pytest.mark.parametrize("target", ["reception_1", "booth_a", "unknown"])
def test_non_open_or_missing_program_target_is_rejected(hall, target):
    with pytest.raises(ValueError, match="개방형"):
        compile_event_plan(event(program_target_id=target), hall)


def test_missing_stage_and_empty_layout_errors_are_actionable(hall):
    with pytest.raises(ValueError, match="개방형"):
        compile_event_plan(
            event(program_start="18:10", program_end="18:30"),
            hall.model_copy(update={"objects": hall.objects[:2]}),
        )
    with pytest.raises(ValueError, match="방문할 시설"):
        compile_event_plan(event(), hall.model_copy(update={"objects": []}))


@pytest.mark.parametrize(
    "changes",
    [
        {"start": "18:54"},
        {"end": "00:01"},
        {"end": "24:00"},
        {"program_end": "18:20"},
        {"program_start": "18:10"},
        {"program_start": "17:00", "program_end": "18:30"},
        {"program_start": "18:20", "program_end": "18:20"},
        {"program_start": "18:30", "program_end": "19:04"},
        {"program_target_id": " "},
        {"kind": "other"},
        {"participants": 0},
        {"participants": 1001},
        {"participants": True},
        {"staff_count": -1},
        {"staff_count": 101},
        {"staff_count": 1.5},
    ],
)
def test_invalid_event_plan(changes):
    with pytest.raises(ValidationError):
        event(**changes)


@pytest.mark.parametrize("kind", ["party", "wedding", "exhibition", "sports", "festival"])
def test_profiles_keep_expected_traffic_while_preferences_differ(hall, kind):
    _, demand = compile_event_plan(event(kind=kind), hall)
    general, program, explorer = demand.profiles
    assert general.dwell_factor == 1
    assert "dwell_factor" not in general.model_dump()
    assert program.dwell_factor < 1 < explorer.dwell_factor
    assert program.browse_speed_factor > explorer.browse_speed_factor
    assert program.patience_s.mode < explorer.patience_s.mode
    assert all(p.stay_min is None and p.arrive_for_sessions == 0 for p in demand.profiles)
    assert sum(p.share * p.dwell_factor for p in demand.profiles) == pytest.approx(1)
    for sid, base in general.visit_probability.items():
        assert all(0 <= p.visit_probability[sid] <= 1 for p in demand.profiles)
        assert sum(p.share * p.visit_probability[sid] for p in demand.profiles) == pytest.approx(base)
    assert program.visit_probability["stage_1"] > explorer.visit_probability["stage_1"]
    assert program.visit_probability["booth_a"] < explorer.visit_probability["booth_a"]
    session = demand.programs[0]
    probabilities = [p.session_interest[session.kind] * session.attendance for p in demand.profiles]
    assert 0 <= probabilities[2] < probabilities[0] < probabilities[1] <= 1
    assert sum(p.share * q for p, q in zip(demand.profiles, probabilities, strict=True)) == pytest.approx(
        session.attendance
    )


def test_open_capacity_weights_only_visiting_profiles_and_never_scales_counters(hall):
    venue = VenueGeometry.model_validate_json((CASE / "venue.json").read_bytes())
    layout, demand = compile_event_plan(event(), hall)
    profiles = [
        p.model_copy(update={"visit_probability": {"stage_1": float(p.id == "explorer"), "booth_a": 1}})
        for p in demand.profiles
    ]

    def capacities(rows):
        report = precheck(venue, layout, demand.model_copy(update={"profiles": rows}))
        return {load.object_id: load.capacity_per_h for load in report.facilities}

    standard = capacities([p.model_copy(update={"dwell_factor": 1}) for p in profiles])
    actual = capacities(profiles)
    assert actual["stage_1"] == pytest.approx(standard["stage_1"] / profiles[2].dwell_factor, abs=0.1)
    assert actual["booth_a"] == standard["booth_a"]
    assert actual["reception_1"] == standard["reception_1"]


@pytest.mark.parametrize("factor", [0, -1, 4.01, float("inf"), float("nan")])
def test_invalid_facility_dwell_factor(hall, factor):
    _, demand = compile_event_plan(event(), hall)
    raw = demand.model_dump()
    raw["profiles"][0]["dwell_factor"] = factor
    with pytest.raises(ValidationError):
        DemandPlan.model_validate(raw)
