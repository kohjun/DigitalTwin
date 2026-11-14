import json
import re
from math import dist
from pathlib import Path

import pytest
from edt_domain.compiler import compile_space
from edt_domain.schema import DemandPlan, LayoutDoc, VenueGeometry
from shapely.geometry import Point, Polygon

ROOT = Path(__file__).parents[3]
CASE = ROOT / "fixtures" / "venues" / "sample_hall"


def load(name, model):
    return model.model_validate(json.loads((CASE / name).read_text(encoding="utf-8")))


@pytest.fixture
def venue():
    return load("venue.json", VenueGeometry)


@pytest.fixture
def layout():
    return load("layout.json", LayoutDoc)


def with_object(layout, object_id, **changes):
    objects = [o.model_copy(update=changes) if o.id == object_id else o for o in layout.objects]
    return layout.model_copy(update={"objects": objects})


def codes(space):
    return {i.code for i in space.issues}


def test_sample_compiles_to_one_clean_polygon(venue, layout):
    space = compile_space(venue, layout)
    assert space.issues == ()
    assert isinstance(space.walkable, Polygon)
    assert space.walkable.is_valid


@pytest.mark.parametrize("width", [0.7, 0.9, 1.2, 2.0, 2.5])
def test_every_entrance_has_spawn_points_inside_its_apron(venue, width):
    """0.9m 문에서 입장 위치가 0개여서 아무도 들어오지 못한 회귀를 막습니다."""
    floor = venue.floors[0]
    openings = [o.model_copy(update={"width_m": width}) if o.id == "op_street" else o for o in floor.openings]
    space = compile_space(venue.model_copy(update={"floors": [floor.model_copy(update={"openings": openings})]}))
    portal = next(p for p in space.portals if p.is_entry)
    assert portal.spawn_points
    clear = portal.apron.buffer(0.15)
    assert all(clear.contains(Point(p)) for p in portal.spawn_points)
    spacing = min((dist(p, q) for p in portal.spawn_points for q in portal.spawn_points if p != q), default=1.0)
    assert spacing >= 0.45


def test_design_doc_examples_match_the_schema():
    text = (ROOT / "docs" / "03-data-model.md").read_text(encoding="utf-8")
    blocks = [json.loads(b) for b in re.findall(r"```json\n(.*?)```", text, re.DOTALL)]
    VenueGeometry.model_validate(blocks[0])
    LayoutDoc.model_validate(blocks[1])
    DemandPlan.model_validate(blocks[2])


def test_t7_control_dimensions_survive_compilation(venue):
    """T7: 컴파일 전후 제어 치수 오차 1mm 이내."""
    walkable = compile_space(venue).walkable
    minx, miny, maxx, maxy = walkable.intersection(Polygon([(0, 0), (20, 0), (20, 15), (0, 15)])).bounds
    assert maxx - minx == pytest.approx(20.0, abs=0.001)
    assert maxy - miny == pytest.approx(15.0, abs=0.001)
    door = walkable.intersection(Polygon([(-0.15, 0), (-0.05, 0), (-0.05, 15), (-0.15, 15)]))
    assert door.bounds[3] - door.bounds[1] == pytest.approx(2.0, abs=0.001)


def test_wall_of_booths_that_cuts_the_hall_is_an_error(venue, layout):
    """보행 영역이 둘로 나뉘면 엔진이 실행을 거부하므로 컴파일에서 잡아야 합니다."""
    wall = {"shape": "rect", "center": [11.0, 7.5], "size": [0.5, 15.0], "rotation_deg": 0}
    blocked = layout.model_copy(
        update={
            "objects": [
                *[o for o in layout.objects if o.id == "reception_1"],
                LayoutDoc.model_validate(
                    {
                        "schema_version": "1.0",
                        "objects": [{"id": "x", "type": "booth", "label": "x", "footprint": wall, "height_m": 2}],
                    }
                ).objects[0],
            ]
        }
    )
    space = compile_space(venue, blocked)
    assert "L-06" in codes(space)
    assert not space.ok


def test_overlapping_objects_are_reported(venue, layout):
    moved = layout.objects[2].footprint.model_copy(update={"center": (4.5, 4.0)})
    assert "L-02" in codes(compile_space(venue, with_object(layout, "booth_b", footprint=moved)))


def test_blocking_door_swing_is_reported(venue, layout):
    moved = layout.objects[1].footprint.model_copy(update={"center": (1.8, 7.5)})
    assert "L-03" in codes(compile_space(venue, with_object(layout, "booth_a", footprint=moved)))


def test_door_off_its_edge_is_reported(venue):
    floor = venue.floors[0]
    openings = [o.model_copy(update={"offset_m": 19.5}) if o.id == "op_exit_e" else o for o in floor.openings]
    broken = venue.model_copy(update={"floors": [floor.model_copy(update={"openings": openings})]})
    assert "G-02" in codes(compile_space(broken))


def test_queue_too_close_to_an_obstacle_is_reported(venue, layout):
    service = layout.objects[2].service
    tight = service.model_copy(update={"queue": service.queue.model_copy(update={"path": [(13.5, 1.65), (18.5, 1.65)]})})
    assert "L-08" in codes(compile_space(venue, with_object(layout, "booth_b", service=tight)))
