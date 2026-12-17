"""Wall decorations must agree with the actual fitted apertures of the draft."""
from dataclasses import replace

import numpy as np
import pytest
from edt_api import place_segmentation as labels
from edt_api.place_drafts import PlaceDraft
from edt_api.place_structure import Span, fit
from edt_api.place_wall_decor import wall_accents, wall_placement
from edt_domain.geometry import footprint_polygon
from shapely.geometry import Polygon

_SPAN = Span("window", (.35, .2, .65, .6), 2, 1., .6, .2, .12)


def _curtain_scene():
    mask = np.zeros((300, 300), np.uint8)
    mask[60:180, 105:195] = labels.WINDOW
    mask[50:210, 80:105] = mask[52:190, 195:223] = labels.CURTAIN
    rgb = np.full((300, 300, 3), [221, 204, 187], np.uint8)
    return mask, rgb


def _floor(span):
    floor = PlaceDraft(name="방", category="cafe", width_m=10, depth_m=8).generate()[0].floors[0]
    opening = fit(floor.spaces[0], (span,))[0][0]
    return floor.model_copy(update={"openings": [*floor.openings, opening]})


@pytest.mark.parametrize("edge,angle", [(1, 270), (2, 0), (3, 90)])
def test_pair_uses_fitted_glass_center_and_faces_into_room(edge, angle):
    span = replace(_SPAN, edge=edge)
    floor = _floor(span)
    window = floor.openings[-1]
    cue, = wall_accents(*_curtain_scene(), [span])
    assert cue.color == "#ddccbb" and cue.preset == "linen_curtain"
    fp, base, height = wall_placement(floor, cue)
    assert fp.rotation_deg == angle
    assert Polygon(floor.spaces[0].boundary).contains(footprint_polygon(fp))
    assert fp.size[0] == pytest.approx(window.width_m+.2)
    along = {1: fp.center[1], 2: 10-fp.center[0], 3: 8-fp.center[1]}[edge]
    assert along == pytest.approx(window.offset_m+window.width_m/2)
    assert base < window.sill_m and window.sill_m+window.height_m < base+height < 3.


def test_curtains_need_two_supported_panels_and_matching_window():
    mask, rgb = _curtain_scene()
    cue, = wall_accents(mask, rgb, [_SPAN])
    floor = _floor(_SPAN)
    assert wall_placement(floor, replace(cue, window_edge=1)) is None
    assert wall_placement(floor, replace(cue, bounds=(.05, .2, .35, .6))) is None
    assert wall_placement(floor.model_copy(update={"openings": []}), cue) is None
    assert not wall_accents(mask, rgb, [replace(_SPAN, kind="door")])
    assert not wall_accents(mask, rgb, [])
    assert not wall_accents(np.where(mask == labels.WINDOW, labels.WALL, mask), rgb, [_SPAN])
    rgb[mask == labels.CURTAIN] = [156, 102, 57]  # rigid wooden uprights on either side
    assert not wall_accents(mask, rgb, [_SPAN])
    rgb[:] = 220
    mask[:, 195:] = labels.WALL
    assert not wall_accents(mask, rgb, [_SPAN])


def test_nearby_door_or_low_clearance_prevents_curtains():
    cue, = wall_accents(*_curtain_scene(), [_SPAN])
    floor = _floor(_SPAN)
    room = floor.spaces[0].model_copy(update={"clear_height_m": 2.1})
    assert wall_placement(floor.model_copy(update={"spaces": [room]}), cue) is None
    main, window = floor.openings
    door = main.model_copy(update={"edge_index": 2, "offset_m": window.offset_m+window.width_m+.12})
    assert wall_placement(floor.model_copy(update={"openings": [door, window]}), cue) is None


def test_sconce_needs_luminous_core_and_wall_on_all_sides():
    mask = np.zeros((300, 300), np.uint8)
    mask[95:117, 147:157] = labels.LAMP
    rgb = np.full((300, 300, 3), 110, np.uint8)
    assert not wall_accents(mask, rgb, [])
    rgb[mask == labels.LAMP] = [250, 221, 194]
    cue, = wall_accents(mask, rgb, [])
    assert cue.preset == "wall_sconce"
    floor = _floor(_SPAN)
    assert wall_placement(floor, cue) is None  # no lamp across a window
    fp, base, height = wall_placement(floor, replace(cue, x=.28))
    assert fp.center == pytest.approx((3.02, 7.9))
    assert 1.4 <= base < base+height <= 3.
    mask[:95] = labels.CEILING
    assert not wall_accents(mask, rgb, [])
