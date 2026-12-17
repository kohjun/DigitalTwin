"""Products are editable estimates. Only low, nonblocking floor textiles may underlay furniture."""

import numpy as np
import pytest
from edt_api import place_reconstruction, place_vision
from edt_api.place_decor import Accent, accents, decorate
from edt_api.place_drafts import PlaceDraft
from edt_api.place_sources import Credit, Material
from edt_api.place_structure import Structure
from edt_domain.compiler import compile_space
from edt_domain.layout_report import validate_layout
from edt_domain.schema import LayoutObject, RectFootprint

_DRAFT = PlaceDraft(name="인테리어 실험", category="cafe", width_m=10, depth_m=8)
_LAMP = Accent("pendant_lamp", .29, .08, "#b85844", .005)
_ART = Accent("framed_art", .48, .46, "#7f9555", .04)


def test_suggest_only_supported_lamps_and_pictures():
    mask = np.zeros((320, 320), np.uint8)
    mask[:90] = 5
    mask[15:30, 50:72] = 36
    mask[73:78, 11:13] = 85  # a speck
    mask[110:142, 20:46] = 36  # no ceiling above
    mask[119:170, 120:160] = 22
    mask[80:210, 220:260] = 18  # curtain-like column
    colors = np.full((320, 320, 3), 170, np.uint8)
    suggestions = accents(mask, colors)
    assert [(c.preset, c.color) for c in suggestions] == [
        ("framed_art", "#aaaaaa"), ("pendant_lamp", "#aaaaaa")]


def test_decor_preserves_layout_and_snapshot(monkeypatch, tmp_path):
    image = Material(Credit(kind="photo", title="촬영 예제", author="QA", license="자체 제작"), b"sample", ".jpg")
    scene = place_vision.Scene([place_vision.Detection("table", .27, .45, .9, "#997755")],
                               1, "#bbaa99", "#cccccc", structure=Structure(1, decor=(_LAMP, _LAMP, _ART)))
    monkeypatch.setattr(place_vision, "analyze", lambda *args: scene)
    monkeypatch.setattr(place_reconstruction, "discover", lambda p: place_reconstruction.Discovery([image]))
    store = place_reconstruction.Reconstructions(tmp_path)
    result, key = store.build(_DRAFT)
    assert result.evidence.observed == 1 and result.evidence.decor == ["framed_art", "pendant_lamp"]
    assert store.load(key, result.place) == result
    lamp = result.doc.objects[-1]
    assert lamp.model_preset == "pendant_lamp" and lamp.mount_offset_m == 2.22
    assert lamp.color == _LAMP.color and not lamp.blocks_walking
    assert not validate_layout(result.geometry, result.doc).blocked
    assert not store.build(_DRAFT.model_copy(update={"category": "outdoor"}))[0].evidence.decor


def test_do_not_attach_art_across_window_or_hang_light_in_low_room():
    venue, doc = _DRAFT.generate()
    floor = venue.floors[0]
    window = floor.openings[0].model_copy(update={"edge_index": 2, "kind": "window", "passable": False})
    low = floor.spaces[0].model_copy(update={"clear_height_m": 2.35})
    floor = floor.model_copy(update={"openings": [*floor.openings, window], "spaces": [low]})
    assert not decorate(floor, doc, (_LAMP, _ART))


@pytest.mark.parametrize("changes,blocked", [
    ({}, False), ({"blocks_walking": True}, True), ({"height_m": .11}, True),
    ({"mount_offset_m": .1}, True), ({"model_asset_id": "custom"}, True),
    ({"model_preset": "prop"}, True),
])
def test_only_flat_floor_rug_can_sit_under_furniture(changes, blocked):
    venue, doc = _DRAFT.generate()
    table = next(o for o in doc.objects if o.type == "table")
    rug = LayoutObject(id="rug", type="prop", label="러그", model_preset="woven_rug", blocks_walking=False,
                       height_m=.018, footprint=RectFootprint(shape="rect", center=table.footprint.center, size=(1., 1.)))
    proposal = doc.model_copy(update={"objects": [table, rug.model_copy(update=changes)]})
    compiled = compile_space(venue, proposal)
    assert any(i.code == "L-02" for i in compiled.errors) == blocked
    two = doc.model_copy(update={"objects": [rug, rug.model_copy(update={"id": "another"})]})
    assert any(i.code == "L-02" for i in compile_space(venue, two).errors)
