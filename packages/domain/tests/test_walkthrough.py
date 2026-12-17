import json
from pathlib import Path

import pytest
from edt_domain.compiler import CompileError, compile_space
from edt_domain.schema import DoorState, LayoutDoc, VenueGeometry
from edt_domain.walkthrough import build_walkthrough, geometry_digest
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union

ROOT = Path(__file__).parents[3]
CASE = ROOT / "fixtures" / "venues" / "sample_hall"
WALL_CUT_M = 0.2 + 0.02 + 0.01  # 외부 문 구멍은 벽 두께 + 여유까지만 남깁니다


def load(name, model):
    return model.model_validate(json.loads((CASE / name).read_text(encoding="utf-8")))


@pytest.fixture
def venue():
    return load("venue.json", VenueGeometry)


@pytest.fixture
def layout():
    return load("layout.json", LayoutDoc)


def region_of(doc):
    return unary_union([Polygon(p.outer, p.holes) for p in doc.polygons])


def with_floor(venue, **changes):
    return venue.model_copy(update={"floors": [venue.floors[0].model_copy(update=changes)]})


def test_collision_rings_are_the_indoor_part_of_the_walkable_area(venue):
    doc = build_walkthrough(venue)
    region = region_of(doc)
    assert region.is_valid
    assert doc.segment_count == sum(len(p.outer) + sum(len(h) for h in p.holes) for p in doc.polygons)
    assert region.area == pytest.approx(doc.area_m2, abs=0.05)
    # compile_space의 바깥 완충 구역(문 밖 2m)은 잘려 나갑니다
    assert doc.area_m2 < doc.walkable_area_m2
    minx, _, maxx, _ = region.bounds
    assert minx >= -4.0 - WALL_CUT_M and maxx <= 20.0 + WALL_CUT_M
    assert (doc.bounds.min, doc.bounds.max) == ((-4.0, 0.0), (20.0, 15.0))


def test_lobby_and_hall_stay_connected_through_the_door_gap(venue):
    assert len(build_walkthrough(venue).polygons) == 1


def test_fixed_columns_and_zones_are_holes(venue):
    doc = build_walkthrough(venue)
    region = region_of(doc)
    for column in venue.floors[0].columns:
        assert not region.contains(Point(column.footprint.center))
    assert sum(len(p.holes) for p in doc.polygons) >= 1


def test_spawn_walks_past_the_small_lobby_into_the_hall(venue):
    doc = build_walkthrough(venue)
    spawn = doc.spawn
    assert spawn is not None
    assert spawn.space_id == "sp_hall"
    assert spawn.via == ["op_street", "op_main"]
    point = Point(spawn.pos)
    region = region_of(doc)
    assert region.contains(point)
    assert region.boundary.distance(point) >= 0.5
    assert -90 < spawn.heading_deg < 90  # 문이 홀 서쪽 벽이라 안쪽(+x)을 봅니다
    assert spawn.mean_view_m > 5


def test_blocking_layout_objects_become_holes_and_non_blocking_ones_do_not(venue, layout):
    base = build_walkthrough(venue)
    placed = build_walkthrough(venue, layout)
    assert placed.area_m2 < base.area_m2 - 10
    assert placed.segment_count > base.segment_count
    for item in layout.objects:
        assert not region_of(placed).contains(Point(item.footprint.center))
    open_layout = layout.model_copy(update={"objects": [o.model_copy(update={"blocks_walking": False}) for o in layout.objects]})
    assert build_walkthrough(venue, open_layout).area_m2 == pytest.approx(base.area_m2, abs=0.01)


def test_closed_door_in_the_layout_cuts_off_the_hall_and_keeps_the_spawn_in_the_lobby(venue):
    """compile_space는 입구에서 닿지 않는 영역을 보행 영역에서 뺍니다. 홀 문이 닫히면 로비만 남습니다."""
    closed = LayoutDoc(schema_version="1.0", door_states=[DoorState(opening_id="op_main", passable=False)])
    doc = build_walkthrough(venue, closed)
    assert len(doc.polygons) == 1
    assert region_of(doc).bounds[2] <= -0.2 + 1e-6
    assert doc.spawn is not None
    assert doc.spawn.space_id == "sp_lobby"
    assert doc.spawn.via == ["op_street"]


def test_layout_validation_errors_do_not_block_the_walkthrough(venue, layout):
    wall_hugger = layout.objects[1].model_copy(update={"footprint": layout.objects[1].footprint.model_copy(update={"center": (19.5, 4.0)})})
    broken = layout.model_copy(update={"objects": [wall_hugger, *layout.objects[2:]]})
    assert any(i.code.startswith("L-") for i in compile_space(venue, broken).errors)
    assert build_walkthrough(venue, broken).polygons


def test_touching_rooms_have_a_partition_and_only_the_open_door_connects_them(venue):
    hall, lobby = venue.floors[0].spaces
    lobby = lobby.model_copy(update={"boundary": [(-4, 6), (0, 6), (0, 9), (-4, 9)]})
    venue = with_floor(venue, spaces=[hall, lobby])
    open_region = region_of(build_walkthrough(venue))
    assert open_region.covers(Point(0, 7.5))
    assert not open_region.covers(Point(0, 6.1))
    closed = LayoutDoc(schema_version="1.0", door_states=[DoorState(opening_id="op_main", passable=False)])
    walk = build_walkthrough(venue, closed)
    assert not region_of(walk).covers(Point(1, 7.5))
    assert [d.opening_id for d in walk.closed_doors] == ["op_main"]


def test_structural_errors_raise(venue):
    with pytest.raises(CompileError):
        build_walkthrough(with_floor(venue, spaces=[], openings=[]))
    hall = venue.floors[0].spaces[0]
    clockwise = hall.model_copy(update={"boundary": list(reversed(hall.boundary))})
    with pytest.raises(CompileError) as error:
        build_walkthrough(with_floor(venue, spaces=[clockwise, *venue.floors[0].spaces[1:]]))
    assert all(i.code.startswith("G-") for i in error.value.issues)


def _reverse_keys(value):
    if isinstance(value, dict):
        return {k: _reverse_keys(value[k]) for k in reversed(list(value))}
    if isinstance(value, list):
        return [_reverse_keys(v) for v in value]
    return value


def _hall(venue, **changes):
    floor = venue.floors[0]
    hall = floor.spaces[0].model_copy(update=changes)
    return with_floor(venue, spaces=[hall, *floor.spaces[1:]])


def test_geometry_digest_ignores_key_order_number_spelling_float_noise_and_names(venue):
    base = geometry_digest(venue)
    assert len(base) == 64
    reordered = VenueGeometry.model_validate(json.loads(json.dumps(_reverse_keys(venue.model_dump(mode="json")))))
    assert geometry_digest(reordered) == base
    hall = venue.floors[0].spaces[0]
    as_floats = [(float(x), float(y)) for x, y in hall.boundary]
    assert geometry_digest(_hall(venue, boundary=as_floats)) == base
    noisy = [(x + 0.00002, y - 0.00003) for x, y in as_floats]
    assert geometry_digest(_hall(venue, boundary=noisy)) == base
    assert geometry_digest(_hall(venue, name="이름만 바꾼 홀")) == base


def test_geometry_digest_changes_with_real_geometry_edits(venue):
    base = geometry_digest(venue)
    hall = venue.floors[0].spaces[0]
    moved = [(x + 0.002 if x == 20 else x, y) for x, y in hall.boundary]
    assert geometry_digest(_hall(venue, boundary=moved)) != base
    assert geometry_digest(_hall(venue, ceiling_m=hall.ceiling_m + 0.01)) != base


def test_document_is_json_ready_for_the_web_viewer(venue, layout):
    data = build_walkthrough(venue, layout).model_dump(mode="json")
    assert set(data) == {"schema_version", "polygons", "segment_count", "area_m2", "walkable_area_m2", "spawn", "bounds", "geometry_sha256"}
    ring = data["polygons"][0]["outer"]
    assert ring[0] != ring[-1]  # 고리를 닫지 않습니다(뷰어가 마지막→처음 선분을 이음)
    assert all(len(p) == 2 for p in ring)
