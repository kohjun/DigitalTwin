"""Synthetic perspective masks with occlusion from opaque wall faces."""

import numpy as np
import pytest
from edt_api import place_segmentation as labels
from edt_api.place_camera import CameraPair, FloorPlane
from edt_api.place_floor_features import recover_features
from edt_api.place_ground import visible_floor
from edt_api.place_pose import Pose
from edt_api.place_structure import Structure
from edt_api.place_vision import Scene
from shapely.geometry import Polygon

_K = np.array([[.6, 0., .5], [0., .8, .5], [0., 0., 1.]])


def _view(cx, obstacles):
    # Ray distance to the nearest opaque surface along each image column.
    slope = ((np.arange(512)+.5)/512-.5)/_K[0, 0]
    side = np.where(slope < 0, (-2-cx)/slope, (2-cx)/slope)
    depth = np.minimum(side, 5.5)
    label = np.full(512, labels.WALL, np.uint8)
    for a, b, front, back, kind in obstacles:
        l, r = (a-cx)/slope, (b-cx)/slope
        start = np.maximum(front, np.minimum(l, r))
        blocked = (start < np.minimum(back, np.maximum(l, r))) & (start < depth)
        depth[blocked], label[blocked] = start[blocked], kind
    v = (np.arange(512)[:, None]+.5)/512
    mask = np.where(v > .5+_K[1, 1]/depth, labels.FLOOR, label).astype(np.uint8)
    return Scene([], 1, "#cccccc", "#888888", structure=Structure(1, labels=mask))


def views_with_pairs(features, one_view=False):
    pairs = []
    for cx in (-1.25, 1.25):
        other = _view(cx, [] if one_view else features)
        empty = np.empty((0, 2))
        pose = Pose(np.eye(3), np.array([np.sign(cx), 0., 0.]), empty, empty, np.empty((0, 3)), 5., .1)
        plane = FloorPlane(np.array([0., 1., 0.]), 1/abs(cx), 100)
        pairs.append((other, CameraPair(_K, _K, pose.rotation, False, pose, plane)))
    return _view(0, features), pairs


def _reconstruct(*features, one_view=False):
    target, pairs = views_with_pairs(features, one_view)
    floor = visible_floor(target, pairs)
    assert floor is not None and floor.aspect == pytest.approx(4/5.5, abs=.025)
    return recover_features(floor, target, pairs)


@pytest.mark.parametrize("left,right,sides", [(.3, 2., 6), (-2., -.3, 6), (-.55, .55, 8)])
def test_confirmed_returns_preserve_recesses(left, right, sides):
    result = _reconstruct((left, right, 3.65, 5.5, labels.WALL))
    assert len(result.boundary) == sides
    poly = Polygon(result.boundary)
    assert poly.is_valid and poly.exterior.is_ccw
    assert poly.area == pytest.approx(1-(right-left)*(5.5-3.65)/(4*5.5), abs=.015)
    assert not result.columns and not result.partitions


def test_partition_has_visible_floor_behind_it():
    features = _reconstruct((-.7, .7, 3.1, 3.18, labels.WALL))
    assert not features.boundary
    part, = features.partitions
    assert part == pytest.approx((.5, 3.14/5.5, 1.4/4, .08/5.5, 0), abs=.015)


def test_opposite_partition_runs_preserve_open_passage():
    result = _reconstruct((-2., -.45, 3.2, 3.28, labels.WALL), (.45, 2., 3.2, 3.28, labels.WALL))
    assert not result.boundary and not result.columns
    left, right = sorted(result.partitions)
    assert left[0]-left[2]/2 == pytest.approx(0, abs=.001)
    assert right[0]+right[2]/2 == pytest.approx(1, abs=.001)
    assert right[0]-left[0]-(right[2]+left[2])/2 == pytest.approx(.9/4, abs=.01)


def test_unknown_area_alone_never_creates_a_recess():
    result = _reconstruct((.3, 2., 3.65, 5.5, labels.OTHER))
    assert not result.boundary and not result.partitions and not result.columns


def test_contradictory_view_rejects_partition():
    _, pairs = views_with_pairs([(-.7, .7, 3.1, 3.18, labels.WALL)])
    clear = _view(0., [])
    floor = visible_floor(clear, pairs)
    assert floor is not None
    recovered = recover_features(floor, clear, pairs)
    assert not recovered.partitions and not recovered.boundary


def test_observed_column_is_not_a_partition():
    features = _reconstruct((-.45, -.15, 3.3, 3.6, labels.COLUMN))
    assert not features.boundary and not features.partitions
    column, = features.columns
    assert column == pytest.approx((1.7/4, 3.45/5.5, .3/4, .3/5.5), abs=.012)


@pytest.mark.parametrize("kind", [labels.WALL, labels.COLUMN, labels.OTHER])
def test_no_obstacle_from_single_view_or_unclassified_surface(kind):
    result = _reconstruct((.3, 2., 3.65, 5.5, kind), one_view=True)
    assert not result.boundary and not result.partitions and not result.columns
