"""배치 검증 규칙의 골든 시험. 규칙표는 docs/02-architecture.md 7절입니다."""

import json
import time
from pathlib import Path

import pytest
from edt_domain.commands import (
    AddDimension,
    AddObject,
    AlignToEdge,
    AssignStaff,
    CommandError,
    ConfigureService,
    DeleteObject,
    MoveObject,
    RepeatObjects,
    ResizeObject,
    RestoreRevision,
    RotateObject,
    SetMinAisle,
    UpdateObject,
    UpdateService,
    apply_commands,
)
from edt_domain.geometry import footprint_polygon, support_height, surface_above
from edt_domain.layout_report import validate_layout
from edt_domain.schema import (
    CircleFootprint,
    ClearanceDimension,
    Column,
    DoorState,
    FloorZone,
    LayoutDoc,
    LayoutObject,
    VenueGeometry,
)
from edt_domain.walkthrough import build_walkthrough
from shapely.geometry import LineString, Point

CASE = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


@pytest.fixture
def venue():
    return VenueGeometry.model_validate(json.loads((CASE / "venue.json").read_text(encoding="utf-8")))


@pytest.fixture
def empty():
    return LayoutDoc(schema_version="1.0")


def obj(object_id, center, size=(3.0, 2.0), height=2.4, kind="booth", blocks=True):
    return LayoutObject.model_validate(
        {
            "id": object_id,
            "type": kind,
            "label": object_id,
            "footprint": {"shape": "rect", "center": center, "size": size, "rotation_deg": 0},
            "height_m": height,
            "blocks_walking": blocks,
        }
    )


def layout_of(*objects):
    return LayoutDoc(schema_version="1.0", objects=list(objects))


def venue_with_boundary(venue, boundary):
    floor = venue.floors[0]
    space = floor.spaces[0].model_copy(update={"boundary": boundary})
    return venue.model_copy(update={"floors": [floor.model_copy(update={"spaces": [space]})]})


def codes(report):
    return {i.code for i in report.issues}


def severity(report, code):
    return {i.severity for i in report.issues if i.code == code}


@pytest.mark.parametrize("boundary", [
    [(0, 0), (2, 2), (0, 2), (2, 0)],
    [(0, 0), (0, 1), (0, 2)],
    [(0, 0), (float("nan"), 0), (0, 2)],
])
def test_slope_requires_a_finite_simple_polygon(boundary):
    with pytest.raises(ValueError, match="경사면 경계"):
        FloorZone.model_validate({"id": "ramp", "kind": "step", "boundary": boundary, "level_m": 0,
                                  "walkable": True, "source": "drawing", "slope": {"heading_deg": 0, "end_level_m": .3}})


def test_descending_diagonal_surface_supports_horizontal_footprints():
    ramp = FloorZone.model_validate({"id": "ramp", "kind": "step", "boundary": [(0, 0), (2, 0), (2, 2), (0, 2)],
                                     "level_m": .2, "walkable": True, "source": "drawing",
                                     "slope": {"heading_deg": 45, "end_level_m": -.2}})
    # Both coordinates contribute -0.1m/m. The high contact lies one radius up-gradient.
    circle = CircleFootprint(shape="circle", center=(1, 1), radius_m=.5)
    assert support_height(ramp, circle) == pytest.approx(.05 * 2**.5)
    raised = surface_above(ramp, 0)
    assert raised.area == pytest.approx(2)
    assert raised.covers(Point(.3, .3)) and not raised.covers(Point(1.7, 1.7))


def test_surface_height_follows_revision_and_footprint(venue):
    zone = FloorZone(id="deck", kind="단", boundary=[(6, 2), (10, 2), (10, 6), (6, 6)], level_m=.15,
                     walkable=True, source="drawing")
    floor = venue.floors[0].model_copy(update={"floor_zones": [zone], "elevation_m": 3})
    site = venue.model_copy(update={"floors": [floor]})
    original = layout_of(obj("display", (8, 4), size=(1, 1)))
    assert validate_layout(site, original).object_bases_m == {}
    assert "L-13" in codes(validate_layout(site, original))
    placed = apply_commands(layout_of(), [AddObject(op="add_object", object=original.objects[0])], venue=site)
    assert placed.objects[0].support_zone_id == "deck"
    assert validate_layout(site, placed).object_bases_m["display"] == .15
    command = UpdateObject(op="update_object", id="display", support_zone_id="deck", mount_offset_m=.2)
    raised = apply_commands(original, [command], venue=site)
    report = validate_layout(site, raised)
    assert report.object_bases_m["display"] == pytest.approx(.35)
    walk = build_walkthrough(site, raised)
    assert walk.object_bases_m == report.object_bases_m and walk.walk_levels == [zone]
    assert walk.model_dump(mode="json")["walk_levels"][0]["level_m"] == .15
    assert walk.model_dump(mode="json")["object_bases_m"]["display"] == pytest.approx(.35)
    with pytest.raises(CommandError, match="밑면 전체"):
        apply_commands(raised, [MoveObject(op="move_object", id="display", center=(9.8, 4))], venue=site)
    with pytest.raises(CommandError, match="밑면 전체"):
        apply_commands(raised, [ResizeObject(op="resize_object", id="display", size=(5, 1))], venue=site)
    detached = apply_commands(raised, [UpdateObject(op="update_object", id="display", support_zone_id="",
                                                    mount_offset_m=0)], venue=site)
    assert detached == original
    raised_zone = zone.model_copy(update={"level_m": .45})
    revised = site.model_copy(update={"floors": [floor.model_copy(update={"floor_zones": [raised_zone]})]})
    assert build_walkthrough(revised, raised).object_bases_m["display"] == pytest.approx(.65)
    assert build_walkthrough(site, raised).object_bases_m["display"] == pytest.approx(.35)
    assert "L-13" in codes(validate_layout(venue, raised))


def test_mounted_objects_use_vertical_interval_for_clash_and_ceiling(venue):
    lower = obj("lower", (8, 4), size=(1, 1), height=1)
    upper = lower.model_copy(update={"id": "upper", "mount_offset_m": 1.0})
    assert "L-02" not in codes(validate_layout(venue, layout_of(lower, upper)))
    intruding = upper.model_copy(update={"mount_offset_m": .9})
    assert "L-02" in codes(validate_layout(venue, layout_of(lower, intruding)))
    above_ceiling = upper.model_copy(update={"mount_offset_m": 4.0})
    assert "L-07" in codes(validate_layout(venue, layout_of(above_ceiling)))


def test_closed_display_platform_supports_props_but_still_checks_other_solids(venue):
    zone = FloorZone(id="plinth", kind="전시 단", boundary=[(7, 3), (9, 3), (9, 5), (7, 5)], level_m=.4,
                     walkable=False, source="drawing")
    item = obj("exhibit", (8, 4), size=(.5, .5)).model_copy(update={"support_zone_id": zone.id})
    floor = venue.floors[0].model_copy(update={"floor_zones": [zone]})
    scene = venue.model_copy(update={"floors": [floor]})
    report = validate_layout(scene, layout_of(item))
    assert not report.blocked and report.object_bases_m[item.id] == .4
    column = Column(id="post", footprint=item.footprint, source="drawing")
    obstructed = scene.model_copy(update={"floors": [floor.model_copy(update={"columns": [column]})]})
    assert "L-02" in codes(validate_layout(obstructed, layout_of(item)))


def test_empty_layout_is_clean(venue, empty):
    report = validate_layout(venue, empty)
    assert report.issues == []
    assert report.blocked is False


def test_alignment_uses_item_face_gap_and_offset_and_moves_its_service(venue):
    desk = obj("desk", (5, 5), size=(4, 1))
    original = apply_commands(layout_of(desk), [UpdateService(op="update_service", id="desk", patch={
        "mode": "open", "area": [(4, 2), (6, 2), (6, 3), (4, 3)], "density_target_pm2": 1,
        "dwell_time_s": {"dist": "fixed", "value": 20}, "source": "estimated",
        "hours": [{"start": "10:00", "end": "18:00"}],
    })])
    command = AlignToEdge(op="align_to_edge", id="desk", space_id="sp_hall", edge_index=3, gap_m=.3, offset_m=2)
    item = apply_commands(original, [command], venue=venue).objects[0]
    assert item.footprint.center == pytest.approx((.8, 11))
    assert item.footprint.rotation_deg == 90
    assert item.service.area[0] == pytest.approx((3.8, 10))
    assert original.objects[0].footprint.center == (5, 5)
    right = apply_commands(original, [command.model_copy(update={"side": "right"})], venue=venue).objects[0]
    assert right.footprint.center == pytest.approx((2.3, 12.5))
    assert right.footprint.rotation_deg == 180
    queue = ConfigureService(op="configure_service", id="desk", mode="servers",
                             hours=[{"start": "10:00", "end": "18:00"}], service_time_s=(2, 3, 4))
    counter = apply_commands(layout_of(desk), [queue, command], venue=venue).objects[0]
    assert counter.service.access_point == pytest.approx((1.6, 11))
    assert counter.service.queue.path[0] == pytest.approx((2.1, 11))
    assert counter.service.queue.path[-1] == pytest.approx((2.1, 16))


def test_repeat_group_keeps_projected_clearance_and_translates_operating_points(venue):
    chair = obj("chair", (4, 3), (1, .5)).model_copy(update={"model_asset_id": "custom", "seat_count": 1})
    table = obj("round", (6, 3)).model_copy(update={"footprint": CircleFootprint(shape="circle", center=(6, 3), radius_m=.5)})
    source = apply_commands(layout_of(chair, table), [ConfigureService(op="configure_service", id="chair", mode="servers",
                hours=[{"start":"10:00","end":"18:00"}], service_time_s=(5, 5, 5))])
    cmd = RepeatObjects(op="repeat_objects", key="set", ids=["chair","round"], rows=2, columns=2,
                        column_gap_m=.75, row_gap_m=.25, heading_deg=90, row_side="right")
    result = apply_commands(source, [cmd], venue=venue)
    assert len(source.objects) == 2 and len(result.objects) == 8
    copy = result.objects[6]
    assert copy.footprint.center == pytest.approx((7.25, 4.75))
    assert copy.model_asset_id == "custom" and copy.seat_count == 1
    assert copy.repeat_position.model_dump() == {"source_id":"chair", "row":2, "column":2}
    for a, b in zip(source.objects[0].service.queue.path, copy.service.queue.path, strict=True):
        assert b == pytest.approx((a[0] + 3.25, a[1] + 1.75))
    assert result == apply_commands(source, [cmd], venue=venue)
    for bad in (cmd, cmd.model_copy(update={"ids":["chair","chair"]}), cmd.model_copy(update={"rows":60})):
        with pytest.raises(CommandError):
            apply_commands(result, [bad], venue=venue)


@pytest.mark.parametrize("mode", ["servers", "batch", "open"])
def test_moved_service_and_assigned_staff_follow_the_station_and_restore_together(mode):
    desk = obj("desk", (5, 5), size=(4, 1))
    service = ConfigureService(op="configure_service", id="desk", mode=mode,
                               hours=[{"start": "10:00", "end": "16:00"}], service_time_s=(5, 5, 5))
    worker = {"id": "counter", "role": "접수", "assigned_object": desk.id, "position": (6, 5),
              "shift": {"start": "10:00", "end": "16:00"}}
    original = apply_commands(layout_of(desk), [
        service, AssignStaff(op="assign_staff", staff=worker),
        AssignStaff(op="assign_staff", staff={**worker, "id": "hall", "assigned_object": None}),
    ])
    original_json = original.model_dump_json()
    moved = apply_commands(original, [MoveObject(op="move_object", id="desk", center=(8, 6)),
                                       RotateObject(op="rotate_object", id="desk", rotation_deg=90)])
    before, after = original.objects[0].service, moved.objects[0].service
    source = before.area if mode == "open" else [before.access_point, *before.queue.path]
    result = after.area if mode == "open" else [after.access_point, *after.queue.path]
    for (x, y), point in zip(source, result, strict=True):
        assert point == pytest.approx((8 - (y - 5), 6 + (x - 5)))
    assert moved.staff[0].position == pytest.approx((8, 7))
    assert moved.staff[1] == original.staff[1]
    deleted = apply_commands(moved, [DeleteObject(op="delete_object", id=desk.id)])
    assert deleted.staff == [original.staff[1]]
    restored = apply_commands(deleted, [RestoreRevision(op="restore_revision", number=1)], lambda _: original)
    assert restored == original and original.model_dump_json() == original_json


def test_repeat_polygon_selects_local_surface_and_preserves_height(venue):
    zone = FloorZone(id="stage", kind="데크", boundary=[(4,0),(8,0),(8,4),(4,4)], level_m=.35, walkable=True, source="drawing")
    floor = venue.floors[0].model_copy(update={"floor_zones":[zone]})
    venue = venue.model_copy(update={"floors":[floor]})
    item = LayoutObject.model_validate({"id":"triangle","type":"sign","label":"삼각 안내대","height_m":1,
        "mount_offset_m":.12,"footprint":{"shape":"polygon","points":[(1,1),(2,1),(1,2)]}})
    cmd = RepeatObjects(op="repeat_objects", key="poly", ids=[item.id], rows=1, columns=2,
                        column_gap_m=2.5, row_gap_m=1, heading_deg=0)
    copy = apply_commands(layout_of(item), [cmd], venue=venue).objects[1]
    assert copy.footprint.points == [(4.5,1),(5.5,1),(4.5,2)] and copy.support_zone_id == "stage"
    assert support_height(zone, copy.footprint) + copy.mount_offset_m == pytest.approx(.47)


@pytest.mark.parametrize("reverse", [False, True])
def test_alignment_preserves_distance_on_a_sloping_plan_edge(venue, reverse):
    boundary = [(0, 0), (8, 6), (2, 14), (-6, 8)]
    venue = venue_with_boundary(venue, list(reversed(boundary)) if reverse else boundary)
    desk = obj("desk", (2, 4), size=(2, 1))
    command = AlignToEdge(op="align_to_edge", id="desk", space_id="sp_hall", edge_index=2 if reverse else 0,
                          gap_m=.325)
    result = apply_commands(layout_of(desk), [command], venue=venue).objects[0].footprint
    assert footprint_polygon(result).distance(LineString(boundary[:2])) == pytest.approx(.325)
    assert result.rotation_deg == pytest.approx(216.869897646)
    assert .8 * result.center[0] + .6 * result.center[1] == pytest.approx(4)


def test_alignment_respects_corners_and_fits_the_whole_object(venue):
    fp = CircleFootprint(shape="circle", center=(-3, 6), radius_m=.5)
    circle = obj("stool", (0, 0)).model_copy(update={"footprint": fp})
    command = AlignToEdge(op="align_to_edge", id="stool", space_id="sp_hall", edge_index=0, gap_m=0)
    assert apply_commands(layout_of(circle), [command], venue=venue).objects[0].footprint.center == (.5, .5)
    resized = apply_commands(layout_of(circle), [ResizeObject(op="resize_object", id="stool", size=(1.2, 1.2)), command], venue=venue)
    assert resized.objects[0].footprint.center == (.6, .6)
    with pytest.raises(CommandError, match="같은 지름"):
        apply_commands(layout_of(circle), [ResizeObject(op="resize_object", id="stool", size=(1, 2))])
    for changes in [{"offset_m": 19.2}, {"gap_m": 16}, {"edge_index": 9}, {"space_id": "unknown"}]:
        with pytest.raises(CommandError):
            apply_commands(layout_of(circle), [command.model_copy(update=changes)], venue=venue)
    venue = venue_with_boundary(venue, [(0, 0), (6, 0), (6, 6), (4, 6), (4, 1), (2, 1), (2, 6), (0, 6)])
    wide = obj("stool", (3, 5), size=(5, 1))
    with pytest.raises(CommandError, match="공간 밖"):
        apply_commands(layout_of(wide), [command.model_copy(update={"gap_m": 2})], venue=venue)


def test_installation_dimensions_follow_scaled_rotated_objects_and_survive_undo(venue):
    board = obj("board", (4, 5), size=(4, 1))
    stool = obj("stool", (9, 5)).model_copy(update={"footprint": CircleFootprint(shape="circle", center=(9, 5), radius_m=.4)})
    d = ClearanceDimension(id="gap", label="가구 사이", object_id="board", target_kind="object", target_id="stool")
    doc = apply_commands(layout_of(board, stool), [AddDimension(op="add_dimension", dimension=d)])
    assert validate_layout(venue, doc).dimensions[0].distance_m == 2.6
    changed = apply_commands(doc, [RotateObject(op="rotate_object", id="board", rotation_deg=90),
                                    UpdateObject(op="update_object", id="stool", seat_count=2)])
    measured = validate_layout(venue, changed).dimensions[0]
    assert measured.distance_m == 4.1 and measured.start == (4.5, 5.0) and measured.end == (8.6, 5.0)
    assert changed.objects[1].seat_count == 2 and doc.objects[1].seat_count is None
    overlapping = apply_commands(changed, [MoveObject(op="move_object", id="stool", center=(4.6, 5))])
    contact = validate_layout(venue, overlapping).dimensions[0]
    assert contact.distance_m == 0 and contact.start == contact.end
    deleted = apply_commands(changed, [DeleteObject(op="delete_object", id="stool")])
    assert deleted.dimensions == []
    assert apply_commands(deleted, [RestoreRevision(op="restore_revision", number=1)], lambda _: doc).dimensions == [d]


def test_installation_dimensions_use_boundaries_and_report_missing_references(venue):
    floor = venue.floors[0]
    corner = floor.spaces[0].boundary[0]
    stool = obj("stool", corner).model_copy(update={"footprint": CircleFootprint(shape="circle", center=corner, radius_m=.35)})
    wall = ClearanceDimension(id="wall", label="공간 경계", object_id="stool", target_kind="boundary", target_id=floor.spaces[0].id)
    missing = wall.model_copy(update={"id": "moved", "target_id": "removed-space"})
    layout = layout_of(stool).model_copy(update={"dimensions": [wall, missing]})
    measured = validate_layout(venue, layout).dimensions
    assert measured[0].distance_m == 0 and measured[1].distance_m is None


def test_sample_layout_has_no_issues(venue):
    layout = LayoutDoc.model_validate(json.loads((CASE / "layout.json").read_text(encoding="utf-8")))
    report = validate_layout(venue, layout)
    assert report.issues == [], report.issues


def test_l01_object_outside_the_space(venue):
    report = validate_layout(venue, layout_of(obj("a", (19.5, 3.0))))
    assert severity(report, "L-01") == {"error"}
    assert report.blocked


def test_l02_objects_overlap(venue):
    report = validate_layout(venue, layout_of(obj("a", (8, 4)), obj("b", (9, 4))))
    assert severity(report, "L-02") == {"error"}


def test_l02_object_overlaps_a_column(venue):
    assert "L-02" in codes(validate_layout(venue, layout_of(obj("a", (10, 7.5)))))


@pytest.mark.parametrize("center", [(1.0, 7.5), (19.0, 7.0)])
def test_l03_object_in_front_of_a_door(venue, center):
    report = validate_layout(venue, layout_of(obj("a", center, size=(1.0, 1.0))))
    assert severity(report, "L-03") == {"error"}


def test_l03_clear_when_just_beyond_the_door_front(venue):
    assert "L-03" not in codes(validate_layout(venue, layout_of(obj("a", (2.2, 7.5), size=(1.0, 1.0)))))


def test_l04_narrow_route_warns_with_the_measured_width(venue):
    # 홀을 가로지르는 벽을 세우고 0.9m 틈만 남깁니다.
    report = validate_layout(venue, layout_of(obj("wall", (12.0, 8.05), size=(0.4, 13.9)), obj("target", (17, 11), size=(1, 1))))
    assert severity(report, "L-04") == {"warning"}
    widths = {r.target: r.width_m for r in report.route_widths}
    assert widths["target"] == pytest.approx(1.1, abs=0.06)
    assert report.blocked is False


def test_l04_threshold_is_configurable(venue):
    wall = obj("wall", (12.0, 8.05), size=(0.4, 13.9))
    narrow = LayoutDoc(schema_version="1.0", objects=[wall], min_aisle_m=1.0)
    assert "L-04" not in codes(validate_layout(venue, narrow))


def test_narrow_gap_is_reported_as_a_zone(venue):
    report = validate_layout(venue, layout_of(obj("a", (8, 14.2), size=(5, 1.0))))
    assert report.narrow_zones


def test_l05_and_l06_blocking_the_hall(venue):
    report = validate_layout(venue, layout_of(obj("wall", (12.0, 7.5), size=(0.4, 15.0))))
    assert severity(report, "L-06") == {"error"}
    assert report.blocked


def test_l05_object_sealed_off_from_the_entrance(venue):
    wall = obj("wall", (12.0, 7.5), size=(0.4, 15.0))
    report = validate_layout(venue, layout_of(wall, obj("far", (16, 12), size=(1, 1))))
    assert "L-05" in codes(report)


def test_l06_closed_route_when_only_exit_is_closed(venue):
    closed = LayoutDoc(schema_version="1.0", door_states=[DoorState(opening_id="op_exit_e", passable=False)])
    report = validate_layout(venue, closed)
    assert "G-06" in codes(report)
    assert report.blocked


def test_l07_object_taller_than_usable_height(venue):
    assert severity(validate_layout(venue, layout_of(obj("a", (8, 4), height=4.8))), "L-07") == {"error"}


def test_l07_object_under_a_beam():
    data = json.loads((CASE / "venue.json").read_text(encoding="utf-8"))
    data["floors"][0]["overhead_obstructions"] = [
        {
            "id": "beam",
            "kind": "beam",
            "footprint": {"shape": "rect", "center": [8, 4], "size": [5, 0.5], "rotation_deg": 0},
            "bottom_m": 2.0,
            "source": "estimated",
        }
    ]
    venue = VenueGeometry.model_validate(data)
    assert "L-07" in codes(validate_layout(venue, layout_of(obj("a", (8, 4), height=2.4))))


def test_non_blocking_marking_can_sit_in_an_aisle(venue):
    report = validate_layout(venue, layout_of(obj("mark", (10, 3), size=(4, 4), kind="queue_area", blocks=False, height=0.1)))
    assert report.issues == []


def test_validation_stays_interactive_at_200_objects(venue):
    objects = [
        obj(f"o{r}{c}", (2.5 + c * 0.85, 2.5 + r * 1.1), size=(0.35, 0.35), height=1.0)
        for r in range(10)
        for c in range(20)
        if not (r == 4 and c in (8, 9))
    ]
    layout = layout_of(*objects)
    best = min(_timed(venue, layout) for _ in range(3))
    assert best < 0.3, best


def _timed(venue, layout):
    started = time.perf_counter()
    validate_layout(venue, layout)
    return time.perf_counter() - started


def test_add_move_rotate_resize_update_delete(empty):
    doc = apply_commands(
        empty,
        [
            AddObject(op="add_object", object=obj("a", (5, 5))),
            MoveObject(op="move_object", id="a", center=(6, 6)),
            RotateObject(op="rotate_object", id="a", rotation_deg=450),
            ResizeObject(op="resize_object", id="a", size=(2, 1)),
            UpdateObject(op="update_object", id="a", label="부스", height_m=2.0),
        ],
    )
    item = doc.objects[0]
    assert (item.footprint.center, item.footprint.rotation_deg, item.footprint.size) == ((6, 6), 90, (2, 1))
    assert (item.label, item.height_m) == ("부스", 2.0)
    assert apply_commands(doc, [DeleteObject(op="delete_object", id="a")]).objects == []


def test_commands_do_not_mutate_the_original(empty):
    apply_commands(empty, [AddObject(op="add_object", object=obj("a", (5, 5)))])
    assert empty.objects == []


def test_missing_and_duplicate_ids_are_rejected(empty):
    with pytest.raises(CommandError):
        apply_commands(empty, [MoveObject(op="move_object", id="nope", center=(1, 1))])
    add = AddObject(op="add_object", object=obj("a", (5, 5)))
    with pytest.raises(CommandError):
        apply_commands(empty, [add, add])


def test_update_service_validates_the_merged_result(empty):
    doc = apply_commands(empty, [AddObject(op="add_object", object=obj("a", (5, 5)))])
    with pytest.raises(ValueError, match="mode"):
        apply_commands(doc, [UpdateService(op="update_service", id="a", patch={"units": 2})])


def test_restore_and_settings(empty):
    earlier = apply_commands(empty, [AddObject(op="add_object", object=obj("a", (5, 5)))])
    restored = apply_commands(empty, [RestoreRevision(op="restore_revision", number=3)], lambda n: earlier)
    assert restored == earlier
    assert apply_commands(empty, [SetMinAisle(op="set_min_aisle", min_aisle_m=1.5)]).min_aisle_m == 1.5
