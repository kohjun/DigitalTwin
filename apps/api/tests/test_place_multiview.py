"""Procedural textures test actual SIFT alignment without a network or model download."""
from dataclasses import replace
from random import Random

import numpy as np
import pytest
from edt_api.place_decor import Accent
from edt_api.place_multiview import fuse
from edt_api.place_structure import Span, Structure
from edt_api.place_vision import Detection, Scene


def _texture(seed=25):
    return np.frombuffer(Random(seed).randbytes(320 * 760), dtype=np.uint8).reshape(320, 760)


def _item(kind, x):
    return Detection(kind, x, .45, .8, "#987654", (x - .05, .36, x + .05, .76))


def _views():
    panorama = _texture()
    # The shared chair is at column 264 in both 400px crops. One piece of
    # furniture at each end is only visible from one angle.
    left = Scene([_item("table", .24), _item("chair", .66)], 1, "#CCCCCC", "#BBAA99",
                 gray=panorama[:, :400])
    right = Scene([_item("chair", .26), _item("plant", .80)], 1, "#BBBBBB", "#AA9988",
                  gray=panorama[:, 160:560])
    return left, right


def test_registered_crops_consolidate_a_chair_and_widen_the_estimated_floor():
    left, right = _views()
    result = fuse([left, right], base_aspect=1.25)
    assert result.views == 2 and result.used == (0, 1) and result.landmarks >= 24 and result.repeated == 1
    assert [o.kind for o in result.scene.items] == ["table", "chair", "plant"]
    table, chair, plant = result.scene.items
    assert 0 < table.x < chair.x < plant.x < 1 and chair.y == pytest.approx(.45, abs=.001)
    assert 1.25 < result.scene.aspect <= 1.69
    assert result.scene.gray is None and not result.scene.alternatives
    assert result.scene.frame_count == 2


def test_secondary_view_rug_and_curtain_follow_final_floor_and_window():
    left, right = _views()
    pane = Span("window", (.52, .23, .78, .65), 1, .7, .52, .12, .12)
    # The second view sees more fabric but less glass. The larger corrected
    # window from the first view is the one that will actually be installed.
    other = replace(pane, bounds=(.15, .25, .37, .61), edge=2, support=.06)
    curtain = Accent("linen_curtain", .26, .43, "#d4ceca", .05, other.bounds, 2)
    rug = Accent("woven_rug", .32, .81, "#ba7435", .045, (.19, .72, .45, .9))
    left = replace(left, structure=Structure(1, (pane,)))
    right = replace(right, structure=Structure(1, (other,), decor=(curtain, rug)))
    scene = fuse([left, right]).scene
    assert len(scene.structure.spans) == 1
    merged = scene.structure.spans[0]
    assert merged.views == 2
    curtain, rug = scene.structure.decor
    assert curtain.window_edge == merged.edge == 1
    assert curtain.bounds == merged.bounds
    assert curtain.x == pytest.approx((merged.bounds[0]+merged.bounds[2])/2)
    width = 1.2 + .025
    assert rug.bounds == pytest.approx((.59/width, .72, .85/width, .9), abs=.002)
    assert rug.x == pytest.approx(.72/width, abs=.002)


def test_unmatched_or_ambiguous_windows_never_acquire_a_curtain():
    left, _ = _views()
    panes = (Span("window", (.2, .2, .38, .65), 2, .7, .52, .12, .08),
             Span("window", (.44, .2, .62, .65), 2, .7, .52, .12, .08))
    cue = Accent("linen_curtain", .41, .43, "#d4ceca", .05, (.2, .2, .62, .65), 2)
    for spans in (panes, ()):
        view = replace(left, structure=Structure(1, spans, decor=(cue,)))
        assert not fuse([view]).scene.structure.decor


def test_reencoded_and_disconnected_sources_never_inflate_the_counts():
    left, right = _views()
    copy = replace(left, gray=left.gray.copy())
    unrelated = replace(right, gray=_texture(54)[:, :400])
    result = fuse([left, right, copy, unrelated])
    assert result.used == (0, 1) and result.views == 2
    assert result.scene.frame_count == 4
    assert len(result.scene.items) == 3 and result.repeated == 1


def test_aligned_clip_frames_share_one_source_and_preserve_calibration():
    left, right = _views()
    video = replace(left, frame_count=6, alternatives=(right,), aspect=1.6)
    result = fuse([video], base_aspect=1.25)
    assert result.used == (0,) and result.views == 2 and result.repeated == 1
    assert result.scene.frame_count == 6 and result.scene.aspect == 1.6


def test_logo_only_mirror_and_featureless_images_cannot_be_registered():
    left, right = _views()
    unrelated = _texture(12)[:, :400].copy()
    unrelated[52:90, 0:125] = left.gray[52:90, 220:345]
    for pixels in (unrelated, left.gray[:, ::-1], np.zeros_like(left.gray), left.gray.copy(), None):
        result = fuse([left, replace(right, gray=pixels)])
        assert result.used == (0,) and result.views == 1 and not result.landmarks and not result.repeated
        assert result.scene.items == left.items


def test_multiple_chairs_in_one_view_are_preserved_without_summing_repeats():
    left, right = _views()
    a = replace(left, items=[_item("chair", .63), _item("chair", .78)])
    b = replace(right, items=[_item("chair", .23), _item("chair", .38)])
    result = fuse([a, b], base_aspect=1.25)
    assert result.views == 2 and result.repeated == 2 and len(result.scene.items) == 2
    assert result.scene.aspect is None


@pytest.mark.parametrize("centres", [(.272, .227), (.227, .272)])
def test_adjacent_chairs_match_once_each_in_either_detection_order(centres):
    # After the .4-wide pan, both detections are nearer the first chair.
    # Only the one at .672 is also a plausible match for the second.
    left, right = _views()
    a = replace(left, items=[_item("chair", .63), _item("chair", .716)])
    b = replace(right, items=[_item("chair", x) for x in centres])
    result = fuse([a, b])
    assert result.repeated == 2
    assert [item.x for item in result.scene.items] == pytest.approx([.62925, .705], abs=.001)


def test_partially_occluded_chair_still_counts_once():
    left, right = _views()
    visible = replace(_item("chair", .66), bounds=(.59, .48, .73, 1.))
    occluded = replace(_item("chair", .27), bounds=(.23, .50, .31, .87), y=.52)
    result = fuse([replace(left, items=[visible]), replace(right, items=[occluded])])
    assert result.views == 2 and result.repeated == 1 and len(result.scene.items) == 1
    assert .66 < result.scene.items[0].x < .67


def test_bridge_preserves_distinct_frames_but_not_an_indirect_copy():
    # Outer views overlap by only 13%, below the direct registration threshold.
    panorama = _texture()
    views = [Scene([_item("chair", .5)], 1, "#ffffff", "#111111", gray=panorama[:, x:x+400])
             for x in (0, 174, 348, 0)]
    result = fuse(views)
    # Secondary source order depends on the number of inliers in each view.
    assert result.views == 3 and result.used[0] == 0 and set(result.used) == {0, 1, 2}
    assert len(result.scene.items) == 3 and result.repeated == 0
    assert result.scene.frame_count == 4


def test_empty_views_and_missing_descriptors():
    with pytest.raises(ValueError, match="장면"):
        fuse([])
    plain = Scene([], 1, "#ccbb99", "#884422")
    best = replace(plain, items=[_item("table", .5)])
    result = fuse([plain, best])
    assert result.used == (1,) and result.scene.items == best.items
