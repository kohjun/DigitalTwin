import pytest

from edt_domain.commands import DeleteObject, MoveObject, RotateObject, apply_commands
from edt_domain.schema import ClosedDoorPanel, FixedObject, Floor, FloorSlope, FloorZone, LayoutDoc, LayoutObject, Opening, RectFootprint, Sightline, SightPoint, Space
from edt_domain.sightlines import measure_sightlines


def rect(x, y, width=1, depth=1):
    return RectFootprint(shape="rect", center=(x, y), size=(width, depth))


def stage():
    hall = Space(id="hall", name="홀", kind="hall", boundary=[(0,0),(10,0),(10,4),(0,4)], ceiling_m=5, clear_height_m=5, source="drawing")
    floor = Floor(id="ground", name="지상", elevation_m=8, spaces=[hall])
    bench = LayoutObject(id="bench", label="벤치", type="prop", height_m=.8, footprint=rect(1,2,1.8,.6))
    target = LayoutObject(id="target", label="목표", type="prop", height_m=.1, footprint=rect(9,2))
    line = Sightline(id="view", label="둘째 자리", observer=SightPoint(object_id="bench",height_m=1),
                     target=SightPoint(object_id="target",height_m=3))
    return floor, LayoutDoc(schema_version="1.0", objects=[bench,target], sightlines=[line])


def test_sight_clips_height_inside_an_obstacle_and_follows_rotated_seat():
    floor, doc = stage()
    sign = LayoutObject(id="sign", label="매달린 안내판", type="prop", footprint=rect(5,2,4,1),
                        height_m=.08, mount_offset_m=2, blocks_walking=False)
    doc = doc.model_copy(update={"objects":[*doc.objects,sign]})
    [blocked] = measure_sightlines(floor, doc, [])
    assert blocked.blocker_id == "sign" and blocked.contact == pytest.approx((5,2,2))
    moved = apply_commands(doc, [MoveObject(op="move_object", id="sign", center=(5,3.5))])
    assert measure_sightlines(floor, moved, [])[0].status == "clear"
    line = doc.sightlines[0]
    offset = line.observer.model_copy(update={"offset_m":(.6,0)})
    moved = moved.model_copy(update={"sightlines":[line.model_copy(update={"observer":offset})]})
    rotated = apply_commands(moved,[RotateObject(op="rotate_object",id="bench",rotation_deg=90)])
    assert measure_sightlines(floor, rotated, [])[0].observer == pytest.approx((1,2.6,1))
    assert not apply_commands(doc,[DeleteObject(op="delete_object",id="bench")]).sightlines


def test_window_height_closed_door_and_wall_share_the_rendered_opening():
    floor, doc = stage()
    hall = floor.spaces[0]
    left = hall.model_copy(update={"boundary":[(0,0),(5,0),(5,4),(0,4)]})
    right = hall.model_copy(update={"id":"rear","boundary":[(5,0),(10,0),(10,4),(5,4)]})
    opening = Opening(id="window", kind="window", space_id="hall", edge_index=1, offset_m=1.5,
                      width_m=1, height_m=.8, sill_m=1.6, connects_to="rear", passable=False, source="drawing")
    floor = floor.model_copy(update={"spaces":[left,right],"openings":[opening]})
    assert measure_sightlines(floor,doc,[])[0].status == "clear"
    panel = ClosedDoorPanel(opening_id="closed", start=(5,1.5), end=(5,2.5), base_m=0,height_m=2.5)
    assert measure_sightlines(floor,doc,[panel])[0].blocker_id == "closed"
    assert measure_sightlines(floor.model_copy(update={"openings":[]}),doc,[])[0].status == "blocked"
    higher = opening.model_copy(update={"sill_m":2.5})
    assert measure_sightlines(floor.model_copy(update={"openings":[higher]}),doc,[])[0].status == "blocked"


def test_slope_blocks_at_its_local_height_and_a_missing_support_is_unassessed():
    floor, doc = stage()
    slope = FloorZone(id="ramp",kind="ramp",walkable=True,source="drawing",level_m=0,
                      boundary=[(3,1),(7,1),(7,3),(3,3)],slope=FloorSlope(heading_deg=0,end_level_m=3))
    floor = floor.model_copy(update={"floor_zones":[slope]})
    result = measure_sightlines(floor,doc,[])[0]
    assert result.blocker_id == "ramp" and result.contact == pytest.approx((6,2,2.25))
    raised = doc.objects[0].model_copy(update={"support_zone_id":"missing"})
    invalid = doc.model_copy(update={"objects":[raised,doc.objects[1]]})
    assert measure_sightlines(floor,invalid,[])[0].status == "unassessed"
    # A fence behind another obstacle cannot replace the first intersection.
    fence = FixedObject(id="rail",kind="fence",footprint=rect(7,2),height_m=3,mobility="fixed",source="drawing")
    assert measure_sightlines(floor.model_copy(update={"fixed_objects":[fence]}),doc,[])[0].blocker_id == "ramp"
