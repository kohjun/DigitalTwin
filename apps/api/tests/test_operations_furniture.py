from pathlib import Path

from edt_api.operations_furniture import furniture_alternative
from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.schema import (
    AislePath,
    LayoutDoc,
    LayoutObject,
    PolygonFootprint,
    RectFootprint,
    VenueGeometry,
)
from shapely.geometry import LineString

HALL = Path(__file__).resolve().parents[3] / "fixtures/venues/sample_hall"
VENUE = VenueGeometry.model_validate_json((HALL / "venue.json").read_bytes())


def table(center):
    return LayoutObject(id="table", type="table", label="이동식 탁자", height_m=0.8,
                        footprint=RectFootprint(shape="rect", center=center, size=(1.2, 0.6)))


def test_relocation_preserves_source_inventory_and_improves_clearance():
    route = AislePath(id="route", label="입장 통로", points=[(3, 10), (15, 10)])
    layout = LayoutDoc(schema_version="1.0", objects=[table((9, 11))], aisle_paths=[route])
    snapshot = layout.model_dump()
    candidate, detail = furniture_alternative(layout, VENUE)
    assert candidate is not None, detail
    assert layout.model_dump() == snapshot
    assert furniture_alternative(layout, VENUE) == (candidate, detail)
    moved = candidate.objects[0]
    assert moved.footprint.center != layout.objects[0].footprint.center
    restored = moved.model_copy(update={"footprint": layout.objects[0].footprint})
    assert candidate.model_copy(update={"objects": [restored]}) == layout
    line = LineString(route.points)
    assert footprint_polygon(moved.footprint).distance(line) > footprint_polygon(layout.objects[0].footprint).distance(line)
    assert not validate_layout(VENUE, candidate).blocked
    assert "이동식 탁자" in detail


def test_no_candidate_for_empty_or_paired_furniture():
    empty = LayoutDoc(schema_version="1.0")
    assert furniture_alternative(empty, VENUE)[0] is None
    desk = table((5, 9))
    seat = desk.model_copy(update={
        "id": "chair", "type": "chair_row", "seat_count": 1,
        "footprint": RectFootprint(shape="rect", center=(5, 9.75), size=(0.45, 0.45)),
    })
    group = empty.model_copy(update={"objects": [desk, seat]})
    assert furniture_alternative(group, VENUE)[0] is None


def test_imported_table_and_chairs_move_as_one_outline():
    points = [(9, 11), (10, 11), (10, 11.8), (9.5, 11.8), (9.5, 12), (9, 12)]
    group = table((9, 11)).model_copy(update={"footprint": PolygonFootprint(shape="polygon", points=points)})
    route = AislePath(id="route", label="입장 통로", points=[(3, 10), (15, 10)])
    doc = LayoutDoc(schema_version="1.0", objects=[group], aisle_paths=[route])
    candidate, detail = furniture_alternative(doc, VENUE)
    assert candidate is not None, detail
    moved = candidate.objects[0].footprint.points
    offsets = {(round(bx - ax, 3), round(by - ay, 3)) for (ax, ay), (bx, by) in zip(points, moved, strict=True)}
    assert len(offsets) == 1 and offsets != {(0, 0)}
    assert doc.objects[0].footprint.points == points
