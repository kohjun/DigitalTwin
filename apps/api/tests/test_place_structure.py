"""Scene masks describe visible surfaces, never guaranteed exits or measurements."""

from dataclasses import replace

import numpy as np
import pytest
from edt_api import place_plan, place_reconstruction, place_segmentation, place_vision
from edt_api.place_drafts import PlaceDraft
from edt_api.place_sources import Credit, Material
from edt_api.place_structure import Span, Structure, consolidate, fit, observe
from edt_domain.commands import CommandError, SetDoorState, apply_commands
from edt_domain.compiler import compile_space
from edt_domain.mesh import build_glb
from edt_domain.schema import DoorState
from PIL import Image

_DRAFT = PlaceDraft(name="사진 실험실", category="cafe", width_m=10, depth_m=8)
_PHOTO = Material(Credit(kind="photo", title="검수", author="QA", license="자체 제작"), b"image", ".jpg")
_WINDOW = Span("window", (.53, .21, .69, .54), 2, .72, .55, .23, .04)


def _mask():
    mask = np.zeros((300, 300), np.uint8)
    mask[:48] = 5
    mask[225:] = 3
    mask[65:160, :66] = 8
    mask[90:225, 175:225] = 14
    return mask


def _image():
    img = Image.new("RGB", (400, 300), "#ddccbb")
    img.paste("#776655", (0, 225, 400, 300))
    return img


def _scene(monkeypatch, mask):
    monkeypatch.setattr(place_segmentation, "segment", lambda image: mask)
    item = place_vision.Detection("chair", .25, .5, .89, "#ccbbaa")
    scene = place_vision.Scene([item], 1, "#eeeeee", "#555555", structure=observe(_image(), None))
    monkeypatch.setattr(place_vision, "analyze", lambda *args: scene)
    return scene


def test_color_and_occluded_window_extend_only_to_visible_glass(monkeypatch):
    mask = _mask()
    mask[183:204, 9:44] = 8
    structure = _scene(monkeypatch, mask).structure
    assert (structure.wall_color, structure.floor_color) == ("#ddccbb", "#776655")
    window, door = structure.spans
    assert window.edge == 3 and door.edge == 2
    assert window.bounds[3] == pytest.approx(.68, abs=.01)
    assert 0 < window.sill < .2


@pytest.mark.parametrize("floor", [False, True])
def test_noise_floating_door_and_unsupported_surface_are_rejected(monkeypatch, floor):
    mask = _mask()
    mask[55:225] = 0
    mask[75:80, 60:69] = 8
    mask[75:165, 144:180] = 14
    if not floor:
        mask[225:] = 255
    assert not _scene(monkeypatch, mask).structure.spans
    assert not _scene(monkeypatch, np.full_like(mask, 8)).structure.views


def test_geometry_and_walkthrough_preserve_the_only_entrance(monkeypatch):
    _scene(monkeypatch, _mask())
    result = place_reconstruction.analyze(_DRAFT, [_PHOTO])
    before, _ = _DRAFT.generate()
    main, *candidates = result.geometry.floors[0].openings
    window, door = sorted(candidates, key=lambda o: o.edge_index, reverse=True)
    assert main == before.floors[0].openings[0]
    assert window.kind == "window" and door.kind == "door"
    assert all(o.photo_candidate and not o.passable and not o.roles and o.connects_to is None
               for o in (window, door))
    assert {(o.kind, o.side) for o in result.evidence.openings} == {("window", "left"), ("door", "rear")}
    assert not result.evidence.door_detected and not result.evidence.scaled
    assert build_glb(result.geometry) != build_glb(before)
    state = DoorState(opening_id=door.id, passable=True, use=["entry", "exit"])
    with pytest.raises(CommandError, match="추정한 문"):
        apply_commands(result.doc, [SetDoorState(op="set_door_state", state=state)], venue=result.geometry)
    for layout in (result.doc, result.doc.model_copy(update={"door_states": [state]})):
        model = compile_space(result.geometry, layout)
        assert not model.errors
        assert [p.opening_id for p in model.portals] == [main.id]
        assert [d.opening_id for d in model.closed_doors] == [door.id]


def test_no_structure_on_plan_outdoor_empty_or_unavailable_model(monkeypatch):
    _scene(monkeypatch, _mask())
    plan = place_plan.Plan([(0., 0.), (10., 0.), (10., 8.), (0., 8.)], 0, 3., 1.6, True, True, [])
    monkeypatch.setattr(place_plan, "analyze_plan", lambda *args: plan)
    file = Material(_PHOTO.credit.model_copy(update={"kind": "plan"}), b"plan", ".dxf")
    measured = place_reconstruction.analyze(_DRAFT, [file, _PHOTO])
    assert measured.evidence.door_detected and measured.evidence.scaled
    assert measured.geometry.floors[0].openings[0].width_m == 1.6
    outdoor = place_reconstruction.analyze(_DRAFT.model_copy(update={"category": "outdoor"}), [_PHOTO])
    _scene(monkeypatch, None)
    absent = place_reconstruction.analyze(_DRAFT, [_PHOTO])
    assert absent.evidence.observed == 1 and not absent.evidence.surface_views
    for result in (outdoor, measured, absent, place_reconstruction.analyze(_DRAFT, [])):
        assert not result.evidence.openings and len(result.geometry.floors[0].openings) == 1


def test_overlapping_candidates_clear_wall_edges_and_support_cannot_double_count():
    spans = consolidate([[_WINDOW], [_WINDOW, _WINDOW]], 0., 1.)
    assert len(spans) == 1 and spans[0].views == 2
    crowded = (*spans, replace(_WINDOW, kind="door"), replace(_WINDOW, edge=3, aspect=7.))
    geometry, _ = _DRAFT.model_copy(update={"width_m": 4., "depth_m": 4.}).generate()
    room = geometry.floors[0].spaces[0]
    placed = fit(room, crowded)
    assert len(placed) == 2
    for o, _ in placed:
        assert .1 <= o.offset_m < o.offset_m+o.width_m <= 3.9
        assert o.sill_m + o.height_m < room.ceiling_m


def test_old_evidence_and_blank_masks_are_compatible():
    old = place_reconstruction.Evidence.model_validate({"status": "applied"})
    assert not old.surface_views and not old.openings
    assert Structure().views == 0
    assert "photo_candidate" not in _DRAFT.generate()[0].model_dump_json()
