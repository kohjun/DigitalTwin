"""배치 검증 규칙의 골든 시험. 규칙표는 docs/02-architecture.md 7절입니다."""

import json
import time
from pathlib import Path

import pytest
from edt_domain.commands import (
    AddObject,
    CommandError,
    DeleteObject,
    MoveObject,
    ResizeObject,
    RestoreRevision,
    RotateObject,
    SetMinAisle,
    UpdateObject,
    UpdateService,
    apply_commands,
)
from edt_domain.layout_report import validate_layout
from edt_domain.schema import DoorState, LayoutDoc, LayoutObject, VenueGeometry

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


def codes(report):
    return {i.code for i in report.issues}


def severity(report, code):
    return {i.severity for i in report.issues if i.code == code}


def test_empty_layout_is_clean(venue, empty):
    report = validate_layout(venue, empty)
    assert report.issues == []
    assert report.blocked is False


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
