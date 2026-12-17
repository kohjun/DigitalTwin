"""A place hint must yield an editable sketch without manufacturing measurements."""

import json
from pathlib import Path
from typing import get_args

import pytest
from edt_api.place_drafts import Category, PlaceDraft
from edt_domain.compiler import compile_space
from edt_domain.layout_report import validate_layout
from edt_domain.mesh import build_glb
from edt_domain.quality import EditorState, assess
from edt_domain.schema import LayoutDoc, VenueGeometry
from edt_domain.walkthrough import build_walkthrough
from pydantic import ValidationError


def draft(**values):
    return PlaceDraft(**{"name": "공간 테스트", "category": "cafe", "width_m": 9, "depth_m": 7, **values})


@pytest.mark.parametrize("category", get_args(Category))
@pytest.mark.parametrize("width,depth", [
    (4, 4), (4, 80), (80, 4), (80, 80), (4.01, 6), (5.8, 4.5), (10, 5.6), (12.8, 9.2),
    (16.49, 15.78),
])
def test_draft_is_walkable_and_has_accessible_seats(category, width, depth):
    body = draft(category=category, width_m=width, depth_m=depth)
    venue, layout = body.generate()
    assert body.generate() == (venue, layout)
    assert len({o.id for o in layout.objects}) == len(layout.objects)
    room = venue.floors[0].spaces[0]
    assert room.is_outdoor == (category == "outdoor")
    assert room.boundary == [(0, 0), (width, 0), (width, depth), (0, depth)]
    entry = venue.floors[0].openings[0]
    assert entry.source == room.source == "estimated"
    assert entry.edge_index == 0 and "main_entrance" in entry.roles
    space = compile_space(venue, layout)
    assert space.walkable is not None and not space.issues
    report = validate_layout(venue, layout)
    assert not report.blocked and not report.issues
    assert report.seat_access.reachable == sum(o.seat_count for o in layout.objects) > 0
    assert report.aisle_paths[0].meets_minimum
    assert build_walkthrough(venue, layout).spawn is not None


def test_default_cafe_keeps_the_counter_approach_open_between_seating_groups():
    venue, layout = draft(width_m=10, depth_m=8).generate()
    presets = [obj.model_preset for obj in layout.objects]
    assert presets.count("table_party") == 6
    assert presets.count("chair_wood") == 12
    assert presets.count("plant_tall") == 2
    counter, = (obj for obj in layout.objects if obj.model_preset == "bar_counter_oak")
    assert layout.aisle_paths[0].points[-1][1] < counter.footprint.center[1]
    report = validate_layout(venue, layout)
    assert not report.issues and not report.blocked
    assert report.seat_access.reachable == 12
    assert report.aisle_paths[0].meets_minimum
    assert build_walkthrough(venue, layout).spawn is not None


def test_all_place_styles_use_published_presets_and_support_round_trip():
    path = Path(__file__).resolve().parents[2] / "web/public/assets/props/catalog.json"
    presets = {p for entry in json.loads(path.read_text("utf8"))["entries"]
               if entry["enabled"] for p in entry["presets"]}
    styles = set()
    for category in get_args(Category):
        venue, layout = draft(category=category, width_m=12, depth_m=10).generate()
        assert VenueGeometry.model_validate_json(venue.model_dump_json()) == venue
        assert LayoutDoc.model_validate_json(layout.model_dump_json()) == layout
        assert build_glb(venue).startswith(b"glTF")
        style = frozenset(o.model_preset for o in layout.objects)
        assert style <= presets
        styles.add(style)
    assert len(styles) == len(get_args(Category))


def test_place_inputs_stay_separate_from_estimated_geometry():
    body = draft(name="  세미나실  ", floor_label=" 3층 ", address="현장 주소", source_label="지도",
                 latitude=37.55, longitude=126.98)
    assert body.name == "세미나실" and body.venue_type == "카페"
    venue, layout = body.generate()
    assert venue.floors[0].name == "3층"
    assert (venue, layout) == draft(name="세미나실", floor_label="3층").generate()
    quality, _ = assess(venue, [], EditorState())
    assert quality.tier is None


@pytest.mark.parametrize("invalid", [
    {"name": "   "}, {"address": "x\x00y"}, {"source_label": "x" * 101}, {"category": "wrong"},
    {"width_m": 3.999}, {"depth_m": 80.01}, {"depth_m": float("nan")}, {"width_m": "10"},
    {"latitude": 0}, {"longitude": 0}, {"latitude": 90.01, "longitude": 120},
    {"latitude": 35, "longitude": -180.01}, {"latitude": True, "longitude": 123},
    {"floor_label": "x" * 41}, {"confirmed": True},
])
def test_reject_invalid_drafts(invalid):
    with pytest.raises(ValidationError):
        draft(**invalid)
