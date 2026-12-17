import math

import pytest
from edt_domain.door_sweep import measure_door_sweeps
from edt_domain.layout_report import validate_layout
from edt_domain.schema import (
    CircleFootprint,
    Column,
    DoorState,
    FixedObject,
    Floor,
    LayoutDoc,
    LayoutObject,
    Opening,
    RectFootprint,
    Space,
    Swing,
    VenueGeometry,
)


def room(hinge="start", direction="into_space", leaves=1):
    space = Space(id="room", kind="living", name="거실", boundary=[(0, 0), (8, 0), (8, 6), (0, 6)],
                  ceiling_m=4, clear_height_m=4, source="drawing")
    door = Opening(id="door", kind="door", space_id="room", edge_index=0, offset_m=2,
                   width_m=2, height_m=2.1, connects_to="outside", roles=["main_entrance", "exit"], passable=True,
                   swing=Swing(hinge=hinge, direction=direction, leaves=leaves), source="drawing")
    return Floor(id="floor", name="1층", elevation_m=0, spaces=[space], openings=[door])


def furniture(footprint, bottom=0):
    return LayoutObject(id="chair", label="의자", type="furniture", footprint=footprint, height_m=.75, mount_offset_m=bottom)


def layout(*items):
    return LayoutDoc(schema_version="1.0", objects=list(items))


@pytest.mark.parametrize(("hinge", "direction", "x", "y"),
                         [("start", "into_space", 1, 1), ("end", "into_space", -1, 1),
                          ("start", "out_of_space", 1, -1), ("end", "out_of_space", -1, -1)])
def test_swing_uses_hinge_direction_and_a_circular_obstacle(hinge, direction, x, y):
    pivot = 2 if hinge == "start" else 4
    fp = CircleFootprint(shape="circle", center=(pivot + x, y), radius_m=.1)
    leaf = measure_door_sweeps(room(hinge, direction), layout(furniture(fp)))[0].leaves[0]
    assert leaf.hinge == (pivot, 0) and leaf.open_tip == (pivot, 2*y)
    expected = 45 - math.degrees(math.asin(.1 / math.sqrt(2)))
    assert [(c.kind, c.ref) for c in leaf.contacts] == [("object", "chair")]
    assert leaf.contacts[0].angle_deg == pytest.approx(expected, abs=.053)


def test_sweep_uses_a_disk_not_the_bounding_rectangle_and_keeps_front_clearance():
    floor = room()
    venue = VenueGeometry(schema_version="1.0", units="m", origin_note="test", floors=[floor])
    fp = RectFootprint(shape="rect", center=(3.85, 1.65), size=(.1, .18), rotation_deg=32)
    report = validate_layout(venue, layout(furniture(fp)))
    assert report.door_sweeps[0].leaves[0].contacts == []
    assert not any(issue.code == "L-03" for issue in report.issues)
    near_front = fp.model_copy(update={"center": (3.97, .9)})
    report = validate_layout(venue, layout(furniture(near_front)))
    assert report.door_sweeps[0].leaves[0].contacts == []
    assert any(issue.code == "L-03" and "통행 공간" in issue.message for issue in report.issues)


def test_only_a_passable_door_blocks_a_layout_for_its_sweep():
    floor = room()
    venue = VenueGeometry(schema_version="1.0", units="m", origin_note="test", floors=[floor])
    chair = furniture(RectFootprint(shape="rect", center=(2.65, 1.4), size=(.2, .2)))
    opened = layout(chair)
    closed = opened.model_copy(update={"door_states": [DoorState(opening_id="door", passable=False)]})
    before, after = (validate_layout(venue, doc) for doc in (opened, closed))
    assert before.door_sweeps == after.door_sweeps
    assert before.door_sweeps[0].leaves[0].contacts[0].ref == chair.id
    assert any(i.code == "L-03" and i.ref == chair.id and "문짝" in i.message for i in before.issues)
    assert not any(i.code == "L-03" for i in after.issues)


def test_closed_door_still_reports_its_physical_sweep_and_respects_mounting_height():
    floor = room(leaves=2)
    fp = RectFootprint(shape="rect", center=(2.5, .5), size=(.2, .2))
    chair = furniture(fp)
    closed = layout(chair).model_copy(update={"door_states": [DoorState(opening_id="door", passable=False)]})
    leaves = measure_door_sweeps(floor, closed)[0].leaves
    assert [leaf.closed_tip for leaf in leaves] == [(3, 0), (3, 0)]
    assert leaves[0].contacts[0].angle_deg == pytest.approx(math.degrees(math.atan2(.4, .6)), abs=.05)
    assert not leaves[1].contacts
    assert not measure_door_sweeps(floor, layout(furniture(fp, bottom=2.1)))[0].leaves[0].contacts
    assert measure_door_sweeps(floor, layout(furniture(fp, bottom=2.09)))[0].leaves[0].contacts


def test_tip_contact_and_fixed_objects_are_measured_on_their_respective_leaf():
    floor = room()
    rect = RectFootprint(shape="rect", center=(1.9, 1.2), size=(.2, .3))
    fixture = FixedObject(id="cabinet", kind="붙박이장", footprint=rect, height_m=1.9, mobility="fixed", source="drawing")
    # A tiny column beyond the end of the radial segment intersects only near the tip.
    thin = CircleFootprint(shape="circle", center=(2 + 2.08 / math.sqrt(2), 2.08 / math.sqrt(2)), radius_m=.1)
    floor = floor.model_copy(update={"fixed_objects":[fixture], "columns":[Column(id="post", footprint=thin, source="drawing")]})
    contacts = measure_door_sweeps(floor, layout())[0].leaves[0].contacts
    expected = 45 - math.degrees(math.acos((2**2 + 2.08**2 - .1**2) / (2*2*2.08)))
    assert [c.kind for c in contacts] == ["column", "fixed"]
    assert contacts[0].angle_deg == pytest.approx(expected, abs=.053)
    assert contacts[1].angle_deg == 90
    at_rest = furniture(RectFootprint(shape="rect", center=(2.8, .05), size=(.1, .1)))
    assert measure_door_sweeps(floor, layout(at_rest))[0].leaves[0].contacts[0].angle_deg == 0
