"""Rugs need a visible outline and must not change how people can walk."""
from dataclasses import replace

import numpy as np
import pytest
from edt_api import place_segmentation as labels
from edt_api.place_decor import accents, decorate
from edt_api.place_drafts import PlaceDraft
from edt_api.place_rugs import rug_accents, rug_placement
from edt_domain.compiler import compile_space
from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.schema import LayoutObject, RectFootprint

_DRAFT = PlaceDraft(name="러그 예제", category="cafe", width_m=10, depth_m=8)


def _view():
    mask = np.full((200, 300), labels.WALL, np.uint8)
    mask[83:] = labels.FLOOR
    for row in range(118, 154):
        # A rug receding away from the viewer, partly obscured by a table.
        taper = (154 - row) // 3
        mask[row, 42 + taper:120 - taper] = labels.RUG
    mask[118:140, 71:86] = labels.OTHER
    colors = np.zeros((*mask.shape, 3), np.uint8)
    colors[mask == labels.RUG] = (173, 101, 62)
    return mask, colors


def test_floor_support_and_perspective():
    cue, = rug_accents(*_view())
    assert cue.color == "#ad653e" and cue.preset == "woven_rug"
    assert cue.bounds == pytest.approx((.14, .59, .4, .77))
    floor = _DRAFT.generate()[0].floors[0]
    fp, base, height = rug_placement(floor, cue)
    assert (base, height) == (0, .018)
    assert fp.center[0] == pytest.approx(2.93)
    close = replace(cue, y=.82, bounds=(.14, .73, .4, .91))
    near, _, _ = rug_placement(floor, close)
    assert near.center[1] < fp.center[1] and near.size[0] < fp.size[0]


@pytest.mark.parametrize("problem", ["carpet", "wall", "cropped", "speck", "hidden_side", "no_floor"])
def test_skip_partial_unbounded_and_unsupported_textiles(problem):
    mask, rgb = _view()
    mask[mask == labels.RUG] = labels.FLOOR
    if problem == "carpet":
        mask[87:194, 12:288] = labels.RUG
    elif problem == "wall":
        mask[28:80, 45:142] = labels.RUG
    elif problem == "cropped":
        mask[148:, 40:120] = labels.RUG
    elif problem == "speck":
        mask[152:155, 80:84] = labels.RUG
    else:
        mask[100:163, :65] = labels.OTHER
        mask[118:154, 65:160] = labels.RUG
        if problem == "no_floor":
            mask[mask == labels.FLOOR] = labels.OTHER
    assert not rug_accents(mask, rgb)


def test_skip_door_apron_outdoor_and_invalid_transfers():
    cue, = rug_accents(*_view())
    indoor = _DRAFT.generate()[0].floors[0]
    outdoor = _DRAFT.model_copy(update={"category": "outdoor"}).generate()[0].floors[0]
    assert not rug_placement(outdoor, cue)
    assert not rug_placement(indoor, replace(cue, bounds=None))
    assert not rug_placement(indoor, replace(cue, bounds=(-.1, .58, .6, .8)))
    apron = replace(cue, x=.5, y=.88, bounds=(.36, .78, .64, .98))
    assert not rug_placement(indoor, apron)


def test_decorate_places_one_nonblocking_rug_under_an_existing_table():
    cue, = accents(*_view())
    venue, doc = _DRAFT.generate()
    table = LayoutObject(id="table", type="table", label="원목 탁자", model_preset="table_party",
                         height_m=.75, footprint=RectFootprint(shape="rect", center=(3, 4.5), size=(1., .7)))
    doc = doc.model_copy(update={"objects": [table]})
    rug, = decorate(venue.floors[0], doc, (cue, cue))
    assert rug.model_preset == "woven_rug" and not rug.blocks_walking
    assert footprint_polygon(rug.footprint).covers(footprint_polygon(table.footprint))
    proposal = doc.model_copy(update={"objects": [table, rug]})
    assert not validate_layout(venue, proposal).blocked
    assert compile_space(venue, proposal).walkable.equals(compile_space(venue, doc).walkable)
