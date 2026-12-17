"""Authored drawings with concave walls, separate rooms, doorways and solid fixtures."""
import io

import ezdxf
import pytest
from edt_api.design_examples import example_documents
from edt_api.installation_dxf import installation_dxf
from edt_api.place_drafts import PlaceDraft
from edt_api.place_plan import _dxf, _read, analyze_plan
from edt_api.place_scene import compose
from edt_domain.compiler import compile_space
from edt_domain.layout_report import validate_layout
from PIL import Image, ImageDraw
from shapely.geometry import Polygon


def _data(doc):
    stream = io.StringIO()
    doc.write(stream)
    return stream.getvalue().encode()


def _box(cad, x, y, width, depth, layer="ROOM"):
    cad.add_lwpolyline([(x, y), (x+width, y), (x+width, y+depth), (x, y+depth)],
                       close=True, dxfattribs={"layer": layer})


def test_metric_drawing_keeps_footprints_ceiling_and_stair_clues_without_opening_windows():
    doc = ezdxf.new("R2010", units=4)
    cad = doc.modelspace()
    _box(cad, -1000, 1000, 12000, 8000)
    cad.add_line((1000, 1000), (2100, 1000), dxfattribs={"layer": "출입문"})
    cad.add_line((4000, 1000), (7000, 1000), dxfattribs={"layer": "창문"})
    cad.add_line((7000, 1000), (4000, 1000), dxfattribs={"layer": "WINDOW"})
    cad.add_text("천장고 = 3250")
    cad.add_text("외벽 두께 20cm")
    _box(cad, 7500, 6200, 1100, 2500, "계단")
    _box(cad, 4000, 2600, 730, 1810, "테이블")
    cad.add_circle((1400, 6300), 550, dxfattribs={"layer": "TABLE"})
    cad.add_circle((200, 3400), 250, dxfattribs={"layer": "COLUMN"})
    plan = _dxf(_data(doc), 10, 10)
    assert plan.windows == [(0, 0, 5., 3.)]
    assert plan.stairs == [(9.05, 6.45, 2.5, 1.1, 90.)]
    place = PlaceDraft(name="도면 검증", category="hall", width_m=12., depth_m=8.)
    _, geometry, layout, observed = compose(place, plan, None)
    floor = geometry.floors[0]
    assert floor.spaces[0].ceiling_m == floor.spaces[0].clear_height_m == 3.25
    assert floor.wall_thickness_m == .2
    assert floor.columns[0].footprint.radius_m == .25
    entrance, window = floor.openings
    assert entrance.width_m == 1.1 and entrance.passable
    assert window.kind == "window" and not window.passable and not window.connects_to
    assert [p.opening_id for p in compile_space(geometry, layout).portals] == [entrance.id]
    assert observed == 2
    table, round_table = layout.objects
    assert table.footprint.center == (5.365, 2.505)
    assert table.footprint.size == (1.81, .73) and table.footprint.rotation_deg == 90
    assert round_table.model_preset == "table_round" and round_table.footprint.radius_m == .55


def test_estimated_entry_avoids_window_and_conflicting_dimensions_stay_unknown():
    doc = ezdxf.new("R2010", units=6)
    cad = doc.modelspace()
    _box(cad, 0, 0, 9, 6)
    cad.add_line((3, 0), (6, 0), dxfattribs={"layer": "창문"})
    cad.add_text("층고 4.1m")
    cad.add_text("CH: 2.8M")
    cad.add_text("천정고 3150MM")
    cad.add_text("외벽 두께 2.1m")
    plan = _dxf(_data(doc), 9, 6)
    assert not plan.door_detected and plan.edge_index != 0
    assert plan.windows == [(0, 0, 3, 3)]
    assert plan.ceiling_m is None and plan.wall_thickness_m is None


def test_estimated_entrance_does_not_reopen_closed_door_or_interpret_text_as_a_door():
    doc = ezdxf.new("R2010", units=6)
    cad = doc.modelspace()
    _box(cad, 0, 0, 9, 6)
    cad.add_line((3, 0), (6, 0), dxfattribs={"layer": "DOOR-CLOSED"})
    cad.add_line((0, 1), (0, 4), dxfattribs={"layer": "문자"})
    plan = _dxf(_data(doc), 9, 6)
    assert not plan.door_detected and plan.edge_index != 0 and not plan.windows


def test_external_window_is_addressed_after_room_reorder_and_interior_window_is_not_a_door():
    doc = ezdxf.new("R2010", units=6)
    cad = doc.modelspace()
    _box(cad, 5, 0, 5, 6)
    _box(cad, 0, 0, 5, 6)
    for a, b, layer in [((5, 3), (5, 4), "창문"), ((10, 1), (10, 3), "WINDOW"),
                        ((1, 0), (2, 0), "DOOR"), ((5, 1), (5, 2), "DOOR")]:
        cad.add_line(a, b, dxfattribs={"layer": layer})
    plan = _dxf(_data(doc), 10, 6)
    assert plan.windows == [(1, 1, 1., 2.)]
    assert len(plan.connections) == 1


@pytest.mark.parametrize(("side", "expected"), [(.18, .18), (.22, None)])
def test_wall_bands_must_agree_and_stair_footprint_must_be_inside(side, expected):
    doc = ezdxf.new("R2010", units=6)
    cad = doc.modelspace()
    _box(cad, 0, 0, 10, 6)
    _box(cad, 0, 6, 10, .18, "WALL")
    _box(cad, 10, 0, side, 6, "WALL")
    _box(cad, 2, 3, 2, .12, "PARTITION")
    _box(cad, 8, 4, 3, 1, "STAIR")
    _box(cad, 9.5, 1, .4, 1.2, "COLUMN")
    plan = _dxf(_data(doc), 10, 6)
    assert plan.wall_thickness_m == expected
    assert plan.partitions == [(3., 3.06, 2., .12, 0.)] and not plan.stairs
    assert plan.columns == [(9.7, 1.6, 1.2, .4)] and plan.column_shapes == {0: ("rect", 90.)}


def test_connected_dxf_orders_by_entrance_and_skips_closed_or_unrelated_rooms():
    doc = ezdxf.new("R2010", units=6)
    cad = doc.modelspace()
    _box(cad, 5, 0, 6, 4)
    _box(cad, 0, 0, 5, 4)
    _box(cad, 0, 4, 5, 4)
    _box(cad, 5, 4, 6, 4)
    _box(cad, 20, 0, 7, 4)
    for a, b in [((2, 0), (3, 0)), ((5, 1), (5, 2.4)), ((2, 4), (3, 4))]:
        cad.add_line(a, b, dxfattribs={"layer": "DOOR-OPEN"})
    cad.add_line((9, 4), (10, 4), dxfattribs={"layer": "DOOR-CLOSED"})
    _box(cad, 1, 6, .4, .4, "COLUMN")
    _box(cad, 7, 2, 3, .15, "PARTITION")
    _box(cad, 8, 6, .5, .5, "CHAIR")
    _box(cad, 4, 5, .5, .5, "CHAIR")
    plan = _dxf(_data(doc), 12, 9)
    assert Polygon(plan.boundary).area == 64
    assert [Polygon(r).area for r in plan.rooms] == [20, 24, 20]
    assert all(Polygon(r).exterior.is_ccw for r in plan.rooms)
    assert plan.connections == [(1, 0, 3, 1.6, 1.4), (0, 2, 2, 2, 1)]
    assert (plan.edge_index, plan.offset_m, plan.door_width_m) == (0, 2, 1)
    assert plan.columns == [(1.2, 6.2, .4, .4)]
    assert plan.partitions == [(8.5, 2.075, 3., .15, 0.)]
    assert [p.x for p in plan.items] == [4.25]


@pytest.mark.parametrize("door_layer", ["DOOR", None, "DOOR-CLOSED"])
def test_inside_wall_with_gap_splits_concave_courtyard_only_when_passable(door_layer):
    doc = ezdxf.new("R2010", units=6)
    cad = doc.modelspace()
    cad.add_lwpolyline([(0, 0), (12, 0), (12, 9), (9, 9), (9, 4), (3, 4), (3, 9), (0, 9)],
                       close=True, dxfattribs={"layer": "BOUNDARY"})
    for a, b in [((6, 0), (6, 1)), ((6, 2.2), (6, 4)), ((1, 3), (2.5, 3))]:
        cad.add_line(a, b, dxfattribs={"layer": "PARTITION"})
    if door_layer:
        cad.add_line((6, 1), (6, 2.2), dxfattribs={"layer": door_layer})
    plan = _dxf(_data(doc), 12, 9)
    if door_layer == "DOOR-CLOSED":
        assert not plan.connections
        return
    assert len(plan.rooms) == 2 and len(plan.connections) == 1
    assert plan.connections[0][-1] == 1.2 and not plan.door_detected
    assert Polygon(plan.boundary).area == 78
    assert plan.partitions == [(1.75, 3., 1.5, .12, 0.)]


def test_public_import_recovers_both_rooms_on_opposite_sides_of_a_16cm_wall():
    geometry, layout = example_documents("two-room-home")
    drawing = installation_dxf(geometry.floors[0], layout, validate_layout(geometry, layout), "예제", 1)
    plan = analyze_plan(drawing.body, ".dxf", 16, 8)
    assert plan.connections == [(0, 1, 1, .7, .88)]
    assert Polygon(plan.rooms[0]).bounds == (0, 0, 5.48, 5)
    assert Polygon(plan.rooms[1]).bounds == (5.48, 0, 9.16, 5)
    assert len(plan.items) == 6 and any(p.kind == "bed" for p in plan.items)


@pytest.mark.parametrize("kind", ["png", "pdf"])
def test_scanned_plan_links_only_at_a_wall_gap_and_separates_solid_marks(kind):
    image = Image.new("L", (940, 640), 255)
    pen = ImageDraw.Draw(image)
    pen.line([(220, 620), (920, 620), (920, 20), (20, 20), (20, 620), (120, 620)], fill=0, width=9)
    pen.line([(520, 20), (520, 320)], fill=0, width=9)
    pen.line([(520, 420), (520, 620)], fill=0, width=9)
    pen.rectangle((180, 120, 320, 132), fill=0)
    pen.rectangle((650, 250, 690, 290), fill=0)
    pen.rectangle((710, 490, 810, 570), outline=0, width=5)
    payload = io.BytesIO()
    image.save(payload, format=kind)
    plan = _read(payload.getvalue(), kind, 9, 6)
    assert len(plan.rooms) == 2 and len(plan.connections) == 1 and plan.door_detected
    assert plan.connections[0] == pytest.approx((0, 1, 1, 2, 1), abs=.05)
    assert len(plan.items) == 1 and plan.items[0].kind == "table"
    assert plan.columns[0] == pytest.approx((6.5, 3.5, .4, .4), abs=.05)
    assert plan.partitions[0] == pytest.approx((2.3, 5, 1.4, .13, 0), abs=.05)
