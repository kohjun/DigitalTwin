"""Conversational tools operate on disposable snapshots, without a saved venue."""
import math

import pytest
from edt_api.place_actions import DraftAction, apply_action, object_kind
from edt_api.place_alignment import orientation, transform_level
from edt_api.place_drafts import PlaceDraft
from edt_api.place_plan import Plan, PlanItem
from edt_api.place_reconstruction import Evidence, Snapshot
from edt_api.place_scene import compose
from edt_api.place_vision import Detection, Scene
from edt_domain.layout_report import validate_layout
from fastapi import HTTPException
from pydantic import ValidationError


def draft(category="cafe", width=10, depth=8, *, plan=None, scene=None):
    place = PlaceDraft(name="대화형 매장", category=category, width_m=width, depth_m=depth)
    if plan or scene:
        place, geometry, doc, _ = compose(place, plan, scene)
    else:
        geometry, doc = place.generate()
    return Snapshot(place=place, geometry=geometry, doc=doc,
                    evidence=Evidence(status="applied" if plan or scene else "missing"))


def act(s, op, **kwargs):
    return apply_action(s, DraftAction(op=op, **kwargs))


def test_level_orientation_and_manual_scale_keep_anchors_and_objects():
    base = draft()
    before = base.model_dump()
    rotated = transform_level(base, 90, 1)
    assert (rotated.place.width_m, rotated.place.depth_m) == (8, 10)
    assert orientation(base, [rotated.geometry.floors[0].spaces[0].boundary]) == 90
    assert orientation(base, [base.geometry.floors[0].spaces[0].boundary]) == 0
    assert base.model_dump() == before
    original = base.doc.objects[0].footprint
    assert rotated.doc.objects[0].footprint.center == pytest.approx((8-original.center[1], original.center[0]))
    restored = transform_level(rotated, 270, 1)
    assert restored.geometry.floors[0].spaces == base.geometry.floors[0].spaces
    assert restored.doc.objects[0].footprint.center == pytest.approx(original.center)
    assert restored.doc.tour == base.doc.tour
    larger = transform_level(base, 0, 1.2)
    assert larger.place.width_m == 12
    assert larger.geometry.floors[0].openings[0].width_m == pytest.approx(base.geometry.floors[0].openings[0].width_m*1.2)
    with pytest.raises(HTTPException):
        transform_level(draft(width=4), 0, .5)


def test_reserved_landings_exclude_automatic_furniture_and_drag():
    source = draft()
    chair = act(source, "add", kind="chair")
    obj = next(o for o in chair.doc.objects if not any(o.id == p.id for p in source.doc.objects))
    x, y = obj.footprint.center
    reserved = [[(x-.3, y-.3), (x+.3, y-.3), (x+.3, y+.3), (x-.3, y+.3)]]
    alternate = apply_action(source, DraftAction(op="add", kind="chair"), reserved)
    moved = next(o for o in alternate.doc.objects if o.id == obj.id)
    a, b = moved.footprint.center
    assert (a, b) != (x, y)
    with pytest.raises(HTTPException):
        apply_action(alternate, DraftAction(op="move", object_id=obj.id, dx_m=x-a, dy_m=y-b), reserved)


def test_edits_compose_and_round_trip_without_changing_source():
    base = draft("studio", 14, 12)
    raw = base.model_dump_json()
    s = act(base, "add", kind="table")
    item = s.doc.objects[-1]
    x, y = item.footprint.center
    moved = act(s, "move", kind="table", dx_m=.75, dy_m=-1)
    assert moved.doc.objects[-1].footprint.center == pytest.approx((x + .75, y - 1))
    rotated = act(moved, "rotate", object_id=item.id, rotation_deg=-90)
    assert rotated.doc.objects[-1].footprint.rotation_deg == 270
    assert act(Snapshot.model_validate_json(rotated.model_dump_json()), "remove", object_id=item.id) == base
    assert s.doc.objects[-1] == item
    assert raw == base.model_dump_json()


@pytest.mark.parametrize("kind", ["chair", "table", "sofa", "bench", "bed", "tv", "plant", "bookcase"])
def test_add_and_remove_kinds(kind):
    base = draft("studio", 14, 12)
    s = act(base, "add", kind=kind, count=2)
    assert [object_kind(o) for o in s.doc.objects[-2:]] == [kind, kind]
    assert len({o.id for o in s.doc.objects}) == len(s.doc.objects)
    assert act(s, "remove", kind=kind, count=2) == base


@pytest.mark.parametrize(("category", "w", "d"), [
    ("cafe", 10, 8), ("restaurant", 12, 9), ("hall", 15, 10), ("reading", 10, 8),
    ("party", 10, 8), ("studio", 10, 8), ("outdoor", 10, 8),
])
def test_three_distinct_alternatives_preserve_inventory_and_access(category, w, d):
    base = draft(category, w, d)
    before = base.model_dump_json()
    variants = [act(base, "alternative", style=style) for style in ("social", "open", "rows")]
    assert len({s.doc.model_dump_json() for s in [base, *variants]}) == 4
    for s in variants:
        assert s.geometry == base.geometry and s.doc.tour == base.doc.tour
        assert s.doc.aisle_paths == base.doc.aisle_paths
        for old, obj in zip(base.doc.objects, s.doc.objects, strict=True):
            assert old.model_copy(update={"footprint": obj.footprint}) == obj
            if object_kind(old) in (None, "plant"):
                assert old == obj
        report = validate_layout(s.geometry, s.doc)
        assert not report.blocked and all(p.meets_minimum for p in report.aisle_paths)
        assert report.seat_access and report.seat_access.blocked == 0
    if category in ("cafe", "restaurant", "hall", "reading"):
        def distance_to_aisle(s):
            return sum(abs(o.footprint.center[0]-w/2) for o in s.doc.objects if object_kind(o) == "table")
        assert distance_to_aisle(variants[0]) < distance_to_aisle(variants[1])
    assert before == base.model_dump_json()


def test_photo_group_keeps_color_offset_and_decor():
    scene = Scene(items=[Detection("table", .25, .45, .99, "#aabbcc"),
                         Detection("chair", .25, .58, .9, "#112233")],
                  frame_count=2, wall_color="#ededed", floor_color="#cabbbb")
    source = draft(scene=scene)
    table, chair = source.doc.objects
    decor = table.model_copy(update={"id": "decor_lamp", "model_preset": "pendant_lamp",
                                     "blocks_walking": False, "mount_offset_m": 2.1, "height_m": .2})
    source.doc.objects.append(decor)
    changed = act(source, "arrange", style="open")
    assert act(source, "arrange", style="open") == changed
    new_table, new_chair, new_decor = changed.doc.objects
    assert changed.doc.appearance == source.doc.appearance and new_decor == decor
    assert new_table.color == table.color and new_chair.color == chair.color
    assert math.dist(new_table.footprint.center, new_chair.footprint.center) == pytest.approx(
        math.dist(table.footprint.center, chair.footprint.center))
    with pytest.raises(HTTPException):
        act(source, "remove", object_id=decor.id)


def test_column_and_internal_passage_survive_multi_room_plan():
    source = draft(plan=Plan(
        boundary=[(0, 0), (10, 0), (10, 8), (0, 8)], edge_index=0, offset_m=1.5,
        door_width_m=1.2, scaled=True, door_detected=True, columns=[(2, 6, .5, .5)],
        items=[PlanItem("table", 2, 4, 0), PlanItem("sofa", 8, 4, 0)],
        rooms=[[(0, 0), (5, 0), (5, 8), (0, 8)], [(5, 0), (10, 0), (10, 8), (5, 8)]],
        connections=[(0, 1, 1, 3.4, 1.2)],
    ))
    changed = act(source, "arrange", style="social")
    assert source.geometry == changed.geometry
    assert changed.doc.objects[0].footprint.center[0] < 5 < changed.doc.objects[1].footprint.center[0]
    for dx, dy in [(0, 2), (2, 0), (0, -3.3)]:
        with pytest.raises(HTTPException, match="출입구"):
            act(source, "move", kind="table", dx_m=dx, dy_m=dy)


def test_failures_do_not_partially_modify_draft():
    base = draft()
    raw = base.model_dump_json()
    for op, args in [
        ("add", {}), ("add", {"kind": "bed", "count": 24}),
        ("move", {"kind": "chair", "dx_m": 80}), ("move", {"kind": "chair", "dy_m": -.66}),
        ("remove", {"object_id": base.doc.objects[0].id}), ("remove", {"kind": "tv"}),
        ("remove", {"kind": "table", "count": 24}), ("rotate", {"kind": "chair", "rotation_deg": 360}),
    ]:
        with pytest.raises(HTTPException) as info:
            act(base, op, **args)
        assert info.value.status_code == 422 and info.value.detail
        assert raw == base.model_dump_json()
    assert act(base, "add", kind="chair").doc.objects[-1].id == "agent_chair_1"


@pytest.mark.parametrize("args", [{"count": 0}, {"count": 25}, {"rotation_deg": float("nan")},
                                  {"dx_m": float("inf")}, {"unknown": "text"}, {"object_id": " "}])
def test_invalid_tool_arguments(args):
    with pytest.raises(ValidationError):
        DraftAction(op="move", **args)
