from pathlib import Path

import pytest
from edt_domain.capacity import precheck
from edt_domain.commands import CommandError
from edt_domain.event_plan import EventPlan, compile_event_plan
from edt_domain.scenario import AddServiceStaff, ScaleParticipants, apply_scenario
from edt_domain.schema import DemandPlan, LayoutDoc, VenueGeometry

CASE = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


def setup_plan(count=8):
    hall = LayoutDoc.model_validate_json((CASE / "layout.json").read_bytes())
    plan = EventPlan(kind="exhibition", participants=37, start="13:00", end="14:00", staff_count=count)
    return compile_event_plan(plan, hall)


def add_worker(target="reception_1"):
    return AddServiceStaff(op="add_service_staff", object_id=target)


@pytest.mark.parametrize(("staff", "active", "installed"), [(1, 2, 2), (8, 3, 3)])
def test_counter_capacity_change_is_real_and_local(staff, active, installed):
    venue = VenueGeometry.model_validate_json((CASE / "venue.json").read_bytes())
    layout, demand = setup_plan(staff)
    snapshot = layout.model_dump_json()
    before = precheck(venue, layout, demand)
    other, same = apply_scenario(layout, demand, [add_worker()])
    after = precheck(venue, other, same)
    assert layout.model_dump_json() == snapshot and same == demand
    assert other.staff[:-1] == layout.staff
    assert other.objects[1:] == layout.objects[1:]
    service = other.objects[0].service
    assert service.units == installed == service.staff_required
    worker = other.staff[-1]
    assert worker.assigned_object == "reception_1" and worker.role == "reception"
    assert worker.position not in [s.position for s in layout.staff]
    assert (worker.shift.start, worker.shift.end) == ("13:00", "14:00")
    a, b = ({f.object_id: f for f in check.facilities} for check in (before, after))
    assert b["reception_1"].effective_units == active == a["reception_1"].effective_units + 1
    assert b["reception_1"].capacity_per_h > a["reception_1"].capacity_per_h
    assert b["booth_b"] == a["booth_b"]
    assert LayoutDoc.model_validate_json(other.model_dump_json()) == other
    assert apply_scenario(layout, demand, [add_worker()])[0] == other


@pytest.mark.parametrize("target", ["stage_1", "booth_a", "missing"])
def test_no_automatic_capacity_for_equipment_or_open_areas(target):
    with pytest.raises(CommandError):
        apply_scenario(*setup_plan(), [add_worker(target)])


@pytest.mark.parametrize("staff", [0, 100])
def test_no_unstaffed_baseline_or_over_limit(staff):
    with pytest.raises(CommandError):
        apply_scenario(*setup_plan(staff), [add_worker()])


@pytest.mark.parametrize(("worker", "service"), [
    ({"shift": {"start": "13:01", "end": "14:00"}}, {}),
    ({"shift": {"start": "13:00", "end": "13:59"}}, {}),
    ({"role": "guide"}, {}),
    ({}, {"hours": [{"start": "13:00", "end": "13:00"}]}),
    ({}, {"staff_required": 4}),
    ({}, {"capacity_per_unit": 3}),
    ({}, {"hours": []}),
])
def test_no_phantom_service_counter(worker, service):
    layout, demand = setup_plan()
    data = layout.model_dump()
    data["staff"][0].update(worker)
    data["objects"][0]["service"].update(service)
    layout = LayoutDoc.model_validate(data)
    with pytest.raises(CommandError):
        apply_scenario(layout, demand, [add_worker()])


@pytest.mark.parametrize(("scale", "count"), [(0.8, 30), (1.3, 48), (0.001, 1)])
def test_staff_can_be_combined_with_attendance_changes(scale, count):
    layout, demand = setup_plan()
    layout.staff[0] = layout.staff[0].model_copy(update={"id": "extra-1"})
    target, changed = apply_scenario(layout, demand, [add_worker("booth_b"), ScaleParticipants(op="scale_participants", factor=scale)])
    assert len({s.id for s in target.staff}) == 9
    assert changed.total_participants == count and demand.total_participants == 37
    assert DemandPlan.model_validate_json(changed.model_dump_json()) == changed
