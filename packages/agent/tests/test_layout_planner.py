from pathlib import Path

import pytest
from edt_agent.layout_planner import plan_layouts
from edt_agent.rehearsal import execution_input, plan_rehearsal
from edt_domain.commands import AddObject, apply_commands
from edt_domain.event_plan import EventPlan, compile_event_plan
from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.schema import AislePath, LayoutDoc, OpenService, VenueGeometry
from edt_domain.space_project import EventSetup, SpaceProject
from shapely.geometry import LineString, Polygon

HALL = Path(__file__).resolve().parents[3] / "fixtures/venues/sample_hall"
VENUE = VenueGeometry.model_validate_json((HALL / "venue.json").read_bytes())
ORIGINAL = LayoutDoc.model_validate_json((HALL / "layout.json").read_bytes())
EMPTY = LayoutDoc(schema_version="1.0")


@pytest.mark.parametrize("kind", ["party", "wedding", "exhibition", "sports", "festival"])
@pytest.mark.parametrize("source", [EMPTY, ORIGINAL])
def test_proposals_are_reproducible_accessible_and_ready_for_rehearsal(kind, source):
    old = source.model_dump_json()
    choices = plan_layouts(VENUE, source, kind=kind, participants=18)
    assert 2 <= len(choices) <= 3
    assert choices == plan_layouts(VENUE, source, kind=kind, participants=18)
    assert len({row["layout"].model_dump_json() for row in choices}) == len(choices)
    for row in choices:
        candidate = row["layout"]
        extra = candidate.objects[len(source.objects):]
        assert apply_commands(source, [AddObject(op="add_object", object=o) for o in extra], venue=VENUE) == candidate
        assert candidate.objects[:len(source.objects)] == source.objects
        assert len({o.id for o in candidate.objects}) == len(candidate.objects)
        report = validate_layout(VENUE, candidate)
        assert not report.blocked
        assert 0 < row["seats"] == report.seat_access.reachable <= 18
        assert report.seat_access.blocked == report.seat_access.unassessed == 0
        plan = EventPlan(kind=kind, participants=18, staff_count=8, start="14:00", end="14:12")
        layout, demand = compile_event_plan(plan, candidate)
        project = SpaceProject(
            project_id="test", name="시험", environment="indoor", venue=VENUE, layout=layout,
            event=EventSetup(name="모의 실행", demand=demand, seeds=[1001]),
        )
        frozen = execution_input(plan_rehearsal(project))
        assert any(o.service for o in frozen.layout.objects)
    assert source.model_dump_json() == old


def test_protects_queue_lines_program_areas_and_drawn_aisles():
    path = AislePath(id="reserved", label="통로", points=[(7.5, 6.5), (7.5, 13.5)])
    doc = ORIGINAL.model_copy(update={"aisle_paths": [path]})
    reserved = [LineString(path.points)]
    for item in doc.objects:
        svc = item.service
        reserved.append(Polygon(svc.area) if isinstance(svc, OpenService) else LineString(svc.queue.path))
    rows = plan_layouts(VENUE, doc, kind="exhibition", participants=52)
    assert rows
    for row in rows:
        for item in row["layout"].objects[len(doc.objects):]:
            for shape in reserved:
                assert footprint_polygon(item.footprint).distance(shape) >= doc.min_aisle_m - 1e-6


def test_floor_selection_and_no_space():
    upper = VENUE.floors[0].model_copy(update={"id": "upper", "elevation_m": 4})
    venue = VENUE.model_copy(update={"floors": [VENUE.floors[0], upper]})
    assert not plan_layouts(venue, EMPTY, kind="party", participants=30)
    selected = EMPTY.model_copy(update={"floor_id": "upper"})
    rows = plan_layouts(venue, selected, kind="party", participants=30)
    assert rows and all(r["layout"].floor_id == "upper" for r in rows)
    assert not plan_layouts(VENUE, EMPTY.model_copy(update={"min_aisle_m": 30}), kind="party", participants=30)
    assert not plan_layouts(VENUE, EMPTY, kind="party", participants=0)
    assert not plan_layouts(VENUE, EMPTY, kind="unknown", participants=1)
