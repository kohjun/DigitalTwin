"""Event plans are real furniture arrangements, not just different option labels."""

import pytest
from edt_api.place_drafts import PlaceDraft
from edt_api.place_event_layouts import generate_layouts
from edt_api.place_event_models import EventBrief
from edt_api.place_event_routes import measure_aisle, with_event_route
from edt_api.place_reconstruction import Evidence, Snapshot
from edt_domain.layout_report import validate_layout
from edt_domain.schema import Opening


def site(category="cafe", width=10, depth=8):
    place = PlaceDraft(name="검증 공간", category=category, width_m=width, depth_m=depth)
    geometry, doc = place.generate()
    return Snapshot(place=place, geometry=geometry, doc=doc, evidence=Evidence(status="skipped"))


@pytest.mark.parametrize("width", [1.2, 2.5])
def test_lecture_keeps_counter_and_changes_layouts_deterministically(width):
    source = site()
    before = source.model_dump_json()
    brief = EventBrief(purpose="lecture", attendees=20, seats=16, aisle_m=width, route_to="counter")
    routed = with_event_route(source, brief)
    options = list(generate_layouts(routed, brief))[:3]
    assert len(options) == 3
    assert options == list(generate_layouts(routed, brief))[:3]
    assert len({frozenset(o.footprint.center for o in c.doc.objects if o.seat_count)
                for _, c in options}) == 3
    for _, candidate in options:
        assert source.doc.objects[0] in candidate.doc.objects
        report = validate_layout(candidate.geometry, candidate.doc)
        assert not report.blocked and report.seat_access.reachable == 16
        assert measure_aisle(candidate, brief, report).width_m >= width
    assert source.model_dump_json() == before


@pytest.mark.parametrize(("purpose", "seats", "preset"), [
    ("workshop", 13, "table_party"), ("banquet", 16, "banquet_round"),
    ("networking", 0, "table_high_round"),
])
def test_distinct_purpose_furniture_and_exact_seating(purpose, seats, preset):
    source = site("hall")
    brief = EventBrief(purpose=purpose, attendees=20, seats=seats, aisle_m=1.2)
    options = list(generate_layouts(source, brief))[:3]
    assert len(options) == 3
    assert any(item.model_preset == preset for item in options[0][1].doc.objects)
    for _, candidate in options:
        report = validate_layout(candidate.geometry, candidate.doc)
        assert not report.blocked
        assert len({o.id for o in candidate.doc.objects}) == len(candidate.doc.objects)
        assert sum(o.seat_count or 0 for o in candidate.doc.objects) == seats
        assert (report.seat_access.reachable if report.seat_access else 0) == seats


def test_reserved_seat_approaches_and_frozen_objects_survive_refurnishing():
    source = site("party")
    pinned = next(o for o in source.doc.objects if o.type == "table")
    brief = EventBrief(purpose="lecture", attendees=20, seats=16, aisle_m=1.2, fixed_ids=[pinned.id])
    options = list(generate_layouts(source, brief))
    assert len(options) >= 2
    for _, candidate in options:
        assert pinned in candidate.doc.objects
        assert validate_layout(source.geometry, candidate.doc).seat_access.reachable == 16


def test_measured_window_preference_selects_nearer_seats():
    source = site()
    source.geometry.floors[0].openings.append(Opening(
        id="west", space_id="main", kind="window", source="measured", passable=False,
        edge_index=3, offset_m=1, width_m=6, height_m=1.5,
    ))
    brief = EventBrief(purpose="lecture", attendees=12, seats=12, aisle_m=1.2)

    def near_window(prefer):
        _, plan = next(generate_layouts(source, brief.model_copy(update={"prefer_window": prefer})))
        return sum(o.footprint.center[0] <= 1.5 for o in plan.doc.objects if o.seat_count)

    assert near_window(True) > near_window(False)


def test_insufficient_room_does_not_lower_the_requested_seats_or_width():
    source = site("studio", 4, 4)
    for seats, width in [(60, 1.2), (10, 5)]:
        brief = EventBrief(purpose="lecture", attendees=seats, seats=seats, aisle_m=width)
        assert not list(generate_layouts(source, brief))
