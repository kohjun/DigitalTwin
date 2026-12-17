from pathlib import Path
from uuid import uuid4

from edt_api.operations_sheet import build_operations_sheet
from edt_api.operations_study import OperationsOption, OperationsStudy
from edt_domain.schema import (
    Bin,
    DemandPlan,
    LayoutDoc,
    LayoutObject,
    PolygonFootprint,
    StaffAssignment,
    VenueGeometry,
)
from edt_domain.simulation_input import SimulationInput

HALL = Path(__file__).resolve().parents[3] / "fixtures/venues/sample_hall"


def event_input():
    return SimulationInput(
        venue=VenueGeometry.model_validate_json((HALL / "venue.json").read_bytes()),
        layout=LayoutDoc.model_validate_json((HALL / "layout.json").read_bytes()),
        demand=DemandPlan.model_validate_json((HALL / "demand.json").read_bytes()),
        compiler_version="test",
        seeds=[1, 2, 3],
    )


def report(base, selected):
    current = OperationsOption(
        key="baseline",
        title="기준",
        detail="기준 시간표",
        status="succeeded",
        participants=base.demand.total_participants,
        staff_count=len(base.layout.staff),
    )
    option = current.model_copy(update={"key": "furniture", "detail": "가구 위치 조정", "wait_s": 0})
    study = OperationsStudy(
        baseline_id=uuid4(),
        fingerprint="a" * 64,
        status="complete",
        options=[current, option],
        paired_seeds=3,
    )
    return build_operations_sheet(base, selected, study=study, option=option)


def test_sheet_uses_selected_arrival_times_staffing_and_measured_values():
    base = event_input()
    original = base.model_dump_json()
    desk = base.layout.objects[0]
    staffed = desk.model_copy(
        update={"service": desk.service.model_copy(update={"units": desk.service.units + 1})}
    )
    assignment = StaffAssignment(
        id="staff_1",
        role="reception",
        assigned_object=desk.id,
        shift={"start": "14:00", "end": "16:00"},
        position=(2, 3),
    )
    staff = [
        assignment,
        assignment.model_copy(update={"id": "staff_2"}),
        assignment.model_copy(update={"id": "roaming", "role": "동선 안내", "assigned_object": None}),
    ]
    layout = base.layout.model_copy(update={"objects": [staffed, *base.layout.objects[1:]], "staff": staff})
    n = base.demand.total_participants
    bins = [Bin(start="14:10", end="14:20", count=n - 1), Bin(start="14:00", end="14:10", count=1)]
    demand = base.demand.model_copy(update={"arrival": base.demand.arrival.model_copy(update={"bins": bins})})
    sheet = report(base, base.model_copy(update={"layout": layout, "demand": demand}))

    assert sheet.arrivals == list(reversed(bins)) and sheet.participants == sum(
        b.count for b in sheet.arrivals
    )
    assert sheet.departures == sorted(demand.departure.bins, key=lambda b: (b.start, b.end))
    assert sheet.reception[0].units == sheet.reception[0].previous_units + 1
    assert sheet.staff_count == sum(s.count for s in sheet.staff_shifts) == 3
    shifts = {s.role: s for s in sheet.staff_shifts}
    assert (shifts["접수"].station, shifts["접수"].count, shifts["접수"].end) == (desk.label, 2, "16:00")
    assert shifts["동선 안내"].station == "지정 위치 (2, 3)m"
    assert sheet.baseline_metrics.wait_s is None and sheet.selected_metrics.wait_s == 0
    assert sheet.furniture_moves == [] and base.model_dump_json() == original


def test_sheet_records_position_of_imported_furniture_group_from_both_archives():
    base = event_input()
    group = LayoutObject(
        id="f_1",
        type="table",
        label="라운지 탁자",
        height_m=0.8,
        footprint=PolygonFootprint(shape="polygon", points=[(0, 0), (2, 0), (2, 2), (0, 2)]),
    )
    moved = group.model_copy(
        update={"footprint": PolygonFootprint(shape="polygon", points=[(4, 2), (6, 2), (6, 4), (4, 4)])}
    )
    source = base.model_copy(update={"layout": base.layout.model_copy(update={"objects": [group]})})
    selected = source.model_copy(update={"layout": base.layout.model_copy(update={"objects": [moved]})})
    [change] = report(source, selected).furniture_moves
    assert (change.object_id, change.label, change.from_m, change.to_m) == (
        "f_1",
        "라운지 탁자",
        (1, 1),
        (5, 3),
    )
    assert not report(source, source).furniture_moves


def test_handoff_distinguishes_two_desks_with_the_same_display_name():
    base = event_input()
    desk = base.layout.objects[0]
    second = desk.model_copy(update={"id": "second_desk"})
    shift = StaffAssignment(
        id="second_staff",
        role="reception",
        assigned_object=second.id,
        shift={"start": "14:00", "end": "16:00"},
        position=(2, 3),
    )
    layout = base.layout.model_copy(update={"objects": [desk, second], "staff": [shift]})
    sheet = report(base, base.model_copy(update={"layout": layout}))
    assert len({row.station for row in sheet.reception}) == 2
    assert sheet.staff_shifts[0].station == sheet.reception[1].station
