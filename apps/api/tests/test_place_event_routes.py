"""Event comparisons must measure real, reproducible interior aisle cross-sections."""

import pytest
from edt_api.place_drafts import PlaceDraft
from edt_api.place_event_models import EventBrief
from edt_api.place_event_routes import measure_aisle, with_event_route
from edt_api.place_reconstruction import Evidence, Snapshot
from edt_domain.layout_report import validate_layout
from edt_domain.schema import AislePath, Column, DoorState, FixedObject, RectFootprint


def cafe():
    place = PlaceDraft(name="행사 카페", category="cafe", width_m=10, depth_m=8)
    geometry, doc = place.generate()
    return Snapshot(place=place, geometry=geometry, doc=doc, evidence=Evidence(status="skipped"))


def column(x, y):
    return Column(id=f"pillar-{x}", source="measured",
                  footprint=RectFootprint(shape="rect", center=(x, y), size=(1, 1)))


def set_floor(source, **changes):
    floor = source.geometry.floors[0].model_copy(update=changes)
    source.geometry = source.geometry.model_copy(update={"floors": [floor]})


def test_cafe_measures_the_same_interior_aisle_as_the_editor_without_repeating_it():
    source = cafe()
    report = validate_layout(source.geometry, source.doc)
    brief = EventBrief(route_to="counter", aisle_m=1.2)
    assert with_event_route(source, brief) is source
    route = measure_aisle(source, brief, report)
    assert route == measure_aisle(source, brief)
    assert route.width_m == report.aisle_paths[0].width_m == 2.84
    assert route.bottleneck == report.aisle_paths[0].at
    assert route.path == [(5, 1), (5, 5.35)] and "카운터" in route.label
    assert "문 폭" in route.note


def test_pillar_gap_and_first_blocked_point_are_not_confused_with_missing_data():
    source = cafe()
    source.doc = source.doc.model_copy(update={"objects": []})
    set_floor(source, columns=[column(3.9, 4), column(6.1, 4)])
    assert measure_aisle(source, EventBrief(aisle_m=1.2)).width_m == 1.2
    set_floor(source, columns=[column(5, 4)])
    route = measure_aisle(source, EventBrief())
    assert route.width_m == 0 and route.bottleneck == (5, 3.5)
    assert "막혀" in route.note


def test_missing_or_ambiguous_target_does_not_fall_back_to_default_width():
    source = cafe()
    missing = measure_aisle(source, EventBrief(route_to="stage"))
    assert missing.width_m is None and not missing.path and "무대" in missing.note
    other = [o for o in source.doc.objects if o.model_preset != "bar_counter_oak"]
    source.doc = source.doc.model_copy(update={"objects": other})
    assert measure_aisle(source, EventBrief(route_to="counter")).width_m is None
    stages = [
        FixedObject(id=f"s{x}", kind="stage", mobility="fixed", height_m=.5, source="measured",
                    footprint=RectFootprint(shape="rect", center=(x, 7), size=(2, 1))) for x in (3, 7)
    ]
    set_floor(source, fixed_objects=stages)
    assert measure_aisle(source, EventBrief(route_to="stage")).width_m is None
    set_floor(source, fixed_objects=stages[:1])
    brief = EventBrief(route_to="stage")
    planned = with_event_route(source, brief)
    assert planned.doc.aisle_paths[1:] == source.doc.aisle_paths
    assert with_event_route(planned, brief) is planned
    route = measure_aisle(planned, brief)
    assert route.path == planned.doc.aisle_paths[0].points
    assert route.path[-1][0] < 5 and route.path[-1][1] < 6.5


def test_original_paths_and_bends_use_the_narrowest_actual_cross_section():
    source = cafe()
    set_floor(source, columns=[column(1.5, 4)])
    marked = AislePath(id="side", label="왼쪽 통로", points=[(5, 1), (.5, 1), (.5, 6)])
    source.doc = source.doc.model_copy(update={"objects": [], "aisle_paths": [*source.doc.aisle_paths, marked]})
    route = measure_aisle(source, EventBrief())
    assert route.label == marked.label and route.width_m == 1
    assert route.bottleneck == pytest.approx((.5, 4))


def test_irregular_room_infers_only_as_far_as_the_first_wall_in_a_copy():
    source = cafe()
    source.doc = source.doc.model_copy(update={"objects": [], "aisle_paths": []})
    room = source.geometry.floors[0].spaces[0]
    boundary = [(0, 0), (10, 0), (10, 4), (4, 4), (4, 8), (0, 8)]
    set_floor(source, spaces=[room.model_copy(update={"boundary": boundary})])
    planned = with_event_route(source, EventBrief())
    assert source.doc.aisle_paths == []
    assert planned.doc.aisle_paths[0].points == [(5, 1), (5, 3)]
    assert measure_aisle(source, EventBrief()).width_m == 10
    assert measure_aisle(source, EventBrief(room_id="unknown")).width_m is None


def test_a_closed_or_unconfirmed_entrance_is_not_a_verified_route():
    source = cafe()
    states = [DoorState(opening_id="entrance", passable=False)]
    source.doc = source.doc.model_copy(update={"door_states": states})
    assert measure_aisle(source, EventBrief()).width_m is None
    source.doc = source.doc.model_copy(update={"door_states": []})
    door = source.geometry.floors[0].openings[0]
    set_floor(source, openings=[door.model_copy(update={"photo_candidate": True})])
    assert measure_aisle(source, EventBrief(route_to="counter")).width_m is None
