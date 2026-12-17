"""The project adapter may use an installed Joinus bundle, never committed client files."""

import uuid
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from edt_api.joinus import (
    ROOT,
    SOURCE,
    Conditions,
    JoinusSave,
    _check_collisions,
    _locked_demand,
    build_layout,
    demand,
    furniture,
    venue_source,
)
from edt_domain.layout_report import validate_layout
from fastapi import HTTPException
from pydantic import ValidationError


def test_joinus_demand_and_limits():
    for guests, interval, end in [(1, 1, "18:01"), (64, 2, "18:03"), (200, 10, "18:34")]:
        c = Conditions(guests=guests, interval=interval, seats=0)
        plan = demand(c)
        assert plan.arrival.bins[0].end == end
        assert plan.arrival.bins[0].count == plan.departure.bins[0].count == guests
        assert plan.itinerary.prefix == ["reception_1"]
        assert plan.profiles[0].visit_probability == {"food_bar": 0.85}
    for extra in (
        {"desks": 0},
        {"bar": 4},
        {"seats": 65},
        {"guests": 201},
        {"interval": 0},
        {"guests": True},
        {"bar": "2"},
    ):
        with pytest.raises(ValidationError):
            JoinusSave(design=[], event={"guests": 64, "interval": 2, "seats": 0, **extra})
    with pytest.raises(ValidationError, match="버전 0"):
        JoinusSave(design=[], event=c, revision=7)


def test_joinus_demand_drift_rejected_without_overwriting_external_changes():
    c = Conditions(guests=64, interval=2, seats=32)
    db = Mock()
    layout = SimpleNamespace(event_id=uuid.uuid4())
    head = SimpleNamespace(actor={"joinus": {"event": c.model_dump()}})
    row = SimpleNamespace(doc=demand(c).model_dump(mode="json"))
    db.scalar.return_value = row
    assert _locked_demand(db, layout, head) is row
    assert "FOR UPDATE" in str(db.scalar.call_args.args[0])
    # Participant count alone is insufficient. A changed arrival window also changes the queue.
    row.doc = demand(c.model_copy(update={"interval": 5})).model_dump(mode="json")
    for value in (row, None):
        db.scalar.return_value = value
        with pytest.raises(HTTPException) as conflict:
            _locked_demand(db, layout, head)
        assert conflict.value.status_code == 409
    assert row.doc["arrival"]["bins"][0]["end"] == "18:06"


def test_joinus_collision_rules_allow_initial_tuck_but_not_new_overlaps():
    original = {"table": (4, 4, 0, [2, 1]), "chair": (4, 4.6, 0, [0.5, 0.5])}
    moved = {"table": (5, 4, 90, [2, 1]), "chair": (4.4, 4, 90, [0.5, 0.5])}
    _check_collisions(moved, original, set(moved), set())
    _check_collisions({"table": moved["table"]}, original, set(moved), set())
    with pytest.raises(ValueError, match="겹칩니다"):
        _check_collisions(moved, original, set(moved), {"chair"})
    with pytest.raises(ValueError, match="겹칩니다"):
        _check_collisions({**moved, "chair": (5, 4, 90, [0.5, 0.5])}, original, set(moved), set())
    with pytest.raises(ValueError, match="겹칩니다"):
        _check_collisions({**moved, "new": moved["chair"]}, original, {"new"}, {"new"})


def test_joinus_copy_overlap_only_between_different_originals():
    original = {"table": (4, 4, 0, [2, 1]), "chair": (4, 4.6, 0, [0.5, 0.5])}
    copies = {"a": (5, 4, 90, [2, 1]), "b": (4.405, 4, 90, [0.5, 0.5])}
    sources = {"a": "table", "b": "chair"}
    _check_collisions(copies, original, set(copies), set(), sources)
    with pytest.raises(ValueError, match="겹칩니다"):
        _check_collisions({**copies, "b": (4.42, 4, 90, [0.5, 0.5])}, original, set(copies), set(), sources)
    with pytest.raises(ValueError, match="겹칩니다"):
        _check_collisions(copies, original, set(copies), set(), {"a": "chair", "b": "chair"})
    with pytest.raises(ValueError, match="겹칩니다"):
        _check_collisions(
            {"a": original["table"], "chair": original["chair"]}, original, {"a"}, set(), sources
        )


@pytest.mark.skipif(not (ROOT / "room_props.glb").is_file(), reason="local Joinus bundle required")
def test_joinus_copy_uses_original_geometry_even_if_original_is_removed():
    items, _ = furniture([])
    source = "prop_table_2"
    x, y, angle, size = items[source]
    key = "new_" + str(uuid.uuid4())
    copy = {"id": key, "sourceId": source, "x": x, "y": y, "angle": angle}
    # Remove all other furniture so the original table's tucked chairs don't block its copy.
    deleted = [{"id": item, "deleted": True} for item in items]
    for design in ([*deleted, copy], [copy, *deleted]):
        saved, changed = furniture(design)
        assert saved == {key: (x, y, angle, size)}
        assert changed == set(items) | {key}
    for overrides in (
        {"id": source},
        {"sourceId": key},
        {"sourceId": "prop_chandelier"},
        {"sourceId": "../prop_table_2"},
        {"sourceId": []},
        {"sourceId": None},
        {"catalogId": "cafe_chair_wood"},
        {"catalogId": None},
    ):
        with pytest.raises(ValueError, match="원본 가구|카탈로그"):
            furniture([{**copy, **overrides}])
    with pytest.raises(ValueError, match="원본 가구"):
        furniture([copy, {**copy, "id": "new_" + str(uuid.uuid4()), "sourceId": key}])


@pytest.mark.skipif(
    not SOURCE.is_file() or not (ROOT / "room_props.glb").is_file(), reason="local Joinus bundle required"
)
def test_joinus_actual_layout_and_service_capacity():
    venue, _, _, quality = venue_source()
    assert quality.tier == "standard"
    body = JoinusSave(design=[], event=Conditions(guests=64, interval=2, seats=64, desks=1, bar=3))
    layout, notes = build_layout(venue, body)
    assert not [i for i in validate_layout(venue, layout).issues if i.severity == "error"]
    reception, bar = layout.objects[:2]
    assert reception.service.units == 1 and bar.service.units == 3 and len(layout.staff) == 4
    assert reception.service.queue.on_full == "wait_outside"
    assert bar.service.queue.on_full == "balk"
    assert any("도면 밖" in n for n in notes)
    duplicate = [
        {"id": "new_" + str(uuid.uuid4()), "x": 10, "y": 6, "angle": 0, "catalogId": "cafe_chair_wood"}
        for _ in range(2)
    ]
    with pytest.raises(ValueError, match="겹칩니다"):
        furniture(duplicate)
    deleted = {"id": "prop_table_2", "deleted": True}
    assert "prop_table_2" not in furniture([deleted])[0]
    for design in (
        [deleted, deleted],
        {"items": [], "look": {}},
        [{"id": "prop_table_2", "x": 0, "y": 0, "angle": 0}],
    ):
        with pytest.raises(ValueError):
            furniture(design)
