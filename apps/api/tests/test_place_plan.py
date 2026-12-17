"""Authored plans only. No customer plans, downloaded files or shared storage."""

import io

import ezdxf
import pytest
from edt_api import floorplan, place_plan
from edt_api.design_examples import example_documents, hall_source_dxf
from edt_api.installation_dxf import installation_dxf
from edt_api.place_plan import PlanItem, analyze_plan
from edt_domain.layout_report import validate_layout
from PIL import Image, ImageDraw
from shapely.geometry import Polygon

from apps.api.tests.test_venues import hall_dxf, vector_pdf


def _data(drawing):
    stream = io.StringIO()
    drawing.write(stream)
    return stream.getvalue().encode()


def _drawing(kind="PNG", transparent=False):
    image = Image.new("RGBA" if transparent else "RGB", (840, 620), (0, 0, 0, 0) if transparent else "white")
    pen = ImageDraw.Draw(image)
    pen.line([(250, 590), (820, 590), (820, 310), (490, 310), (490, 30), (20, 30),
              (20, 590), (130, 590)], fill="black", width=7)
    pen.rectangle((170, 130, 320, 210), outline="black", width=4)
    pen.rectangle((190, 225, 235, 270), outline="black", width=4)
    data = io.BytesIO()
    image.save(data, format=kind)
    return data.getvalue()


def test_builtin_drawing_centimetres_uses_actual_door_and_column():
    plan = analyze_plan(hall_source_dxf(), ".DXF", 18, 12)
    assert plan.scaled and plan.door_detected
    assert plan.boundary == [(0, 0), (12, 0), (12, 8), (0, 8)]
    assert (plan.edge_index, plan.offset_m, plan.door_width_m) == (0, 2, 1.6)
    assert plan.columns == [(9.1, 5.5, .4, .4)]
    assert plan.items == []


def test_wall_network_millimetres_with_three_door_blocks(tmp_path):
    path = tmp_path / "example.dxf"
    hall_dxf(path)
    plan = place_plan._read(path.read_bytes(), "dxf", 6, 5)
    shape = Polygon(plan.boundary)
    assert shape.is_valid and shape.exterior.is_ccw
    assert shape.bounds == (0, 0, 39.55, 29.55) and shape.area < shape.envelope.area
    assert plan.scaled and plan.door_detected and plan.door_width_m == 2.4
    assert plan.items == [PlanItem("table", 10.6, 5.25, 0, (1.8, .8))]
    assert sorted(plan.columns) == [(15.7, 9.85, .6, .6), (23.7, 9.85, .6, .6)]


@pytest.mark.parametrize(("slug", "kinds", "entry"), [
    ("hotel-banquet", {"chair": 12, "table": 2}, (0, 2, 1.8)),
    ("two-room-home", {"chair": 2, "table": 1, "sofa": 1, "plant": 1}, (0, 1.2, .95)),
])
def test_installer_drawing_keeps_the_main_room_items_and_external_entrance(slug, kinds, entry):
    geometry, layout = example_documents(slug)
    drawing = installation_dxf(geometry.floors[0], layout, validate_layout(geometry, layout), "예제", 1)
    plan = place_plan._read(drawing.body, "dxf", 16, 8)
    assert plan.boundary == geometry.floors[0].spaces[0].boundary
    assert (plan.edge_index, plan.offset_m, plan.door_width_m) == entry
    assert len(plan.items) == sum(kinds.values())
    for kind, expected in kinds.items():
        assert sum(item.kind == kind for item in plan.items) == expected
    if slug == "two-room-home":
        assert [item.angle for item in plan.items if item.kind == "chair"] == [180, 0]


@pytest.mark.parametrize("units", [0, 1, 2, 4, 5, 6])
def test_dxf_corners_are_normalized_and_items_in_notch_are_excluded(units):
    factor = floorplan.UNIT_TO_M.get(units, .1)
    doc = ezdxf.new("R2010", units=units)
    drawing = doc.modelspace()

    def point(x, y):
        return (x-150)/factor, (y+90)/factor

    ring = [(0, 0), (0, 6), (5, 6), (5, 3), (8, 3), (8, 0)]
    drawing.add_lwpolyline([point(*p) for p in ring], close=True)
    drawing.add_line(point(0, 1), point(0, 2), dxfattribs={"layer": "A-DOOR"})
    drawing.add_circle(point(1, 3), .7/factor, dxfattribs={"layer": "TABLE"})
    drawing.add_circle(point(7, 5), .2/factor, dxfattribs={"layer": "PLANT"})
    doc.blocks.new("SOFA")
    drawing.add_blockref("SOFA", point(3, 4), dxfattribs={"rotation": 90})
    plan = place_plan._read(_data(doc), "dxf", 8, 6)
    assert plan.scaled == bool(units)
    assert plan.boundary == [ring[0], *reversed(ring[1:])]
    assert (plan.edge_index, plan.offset_m, plan.door_width_m) == (5, 4, 1)
    assert plan.items == [PlanItem("table", 1, 3, 0, (1.4, 1.4) if units else None, True),
                          PlanItem("sofa", 3, 4, 90)]


def test_vector_pdf_scale_and_unscaled_fallback():
    scaled = analyze_plan(vector_pdf(), "pdf", 8, 9)
    assert scaled.scaled and not scaled.door_detected
    assert scaled.boundary == [(0, 0), (20, 0), (20, 15), (0, 15)]
    unscaled = place_plan._read(vector_pdf(None), "pdf", 8, 9)
    assert not unscaled.scaled and unscaled.boundary[2] == (8, 9)


def test_automatic_estimate_keeps_drawing_aspect_even_for_a_different_template():
    plan = place_plan._read(vector_pdf(None), "pdf", 8, 9, estimate_size=True)
    assert not plan.scaled
    w, h = plan.boundary[2]
    assert w / h == pytest.approx(4/3, abs=.001)
    assert w * h == pytest.approx(72, abs=.01)
    scaled = place_plan._read(vector_pdf(), "pdf", 8, 9, estimate_size=True)
    assert scaled.scaled and scaled.boundary[2] == (20, 15)


@pytest.mark.parametrize("kind", ["PNG", "JPEG", "PDF"])
def test_scanned_l_shape_and_opening_return_bottom_left_coordinates(kind):
    data = _drawing(kind, kind == "PNG")
    plan = analyze_plan(data, "png", 8, 5.6) if kind == "PNG" else place_plan._read(data, kind.lower(), 8, 5.6)
    assert not plan.scaled
    shape = Polygon(plan.boundary)
    assert shape.is_valid and shape.exterior.is_ccw and shape.bounds == (0, 0, 8, 5.6)
    assert shape.area == pytest.approx(35.56, abs=.6)
    assert plan.door_detected and plan.edge_index == 0
    assert plan.offset_m == pytest.approx(1.1, abs=.05)
    assert plan.door_width_m == pytest.approx(1.2, abs=.05)
    assert [item.kind for item in plan.items] == ["table", "chair"]
    assert (plan.items[0].x, plan.items[0].y) == pytest.approx((2.25, 4.2), abs=.05)


def test_format_size_complexity_and_parser_failure(monkeypatch):
    assert analyze_plan(b"not a pdf", "pdf", 10, 7) is None
    assert analyze_plan(b"x", "exe", 10, 7) is None
    assert analyze_plan(b"x" * (place_plan._MAX_FILE+1), "jpg", 10, 7) is None
    assert analyze_plan(b"x", "jpg", float("nan"), 10) is None
    assert place_plan._dxf(b"\n"*300_001, 10, 8) is None
    assert place_plan._raster(Image.new("L", (200, 200), 255), 10, 8) is None
    monkeypatch.setattr(place_plan, "_PIXELS", 100)
    assert place_plan._read(_drawing(), "png", 10, 7) is None

    def timeout(*args, **kwargs):
        raise floorplan.ParseFailed("파일 처리 시간이 초과되었습니다")

    monkeypatch.setattr(floorplan, "run_limited", timeout)
    assert analyze_plan(b"%PDF-", "pdf", 10, 7) is None
