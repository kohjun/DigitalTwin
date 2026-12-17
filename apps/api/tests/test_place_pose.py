"""Reproject known 3D landmarks into two pinhole cameras with independent intrinsics."""
import cv2 as cv
import numpy as np
import pytest
from edt_api.place_pose import estimate_pose

_SOURCE = np.array([[.71, 0., .51], [0., .91, .5], [0., 0., 1.]])
_TARGET = np.array([[.84, 0., .5], [0., 1.07, .49], [0., 0., 1.]])
_R = cv.Rodrigues(np.array([.026, .15, -.015]))[0]
_T = np.array([-.81, .03, .12])


def _image(xyz, k):
    uv = xyz @ k.T
    return uv[:, :2] / uv[:, 2:]


def _pair(translation=_T, plane=False):
    rng = np.random.default_rng(1418)
    xyz = rng.uniform([-2., -1.5, 3.], [2., 1.5, 8.5], (180, 3))
    if plane:
        xyz[:, 2] = 6 + xyz[:, 0] * .2
    moved = xyz @ _R.T + translation
    first, second = _image(xyz, _SOURCE), _image(moved, _TARGET)
    visible = (np.abs(np.column_stack([first, second]) - .5) < .48).all(axis=1)
    return first[visible], second[visible], moved[visible]


def test_unit_baseline_and_target_frame_preserve_the_row_order():
    a, b, xyz = _pair()
    pose = estimate_pose(a, b, _SOURCE, _TARGET)
    assert pose is not None and len(pose.points) > .95*len(xyz)
    assert pose.translation.shape == (3,)
    assert pose.rotation == pytest.approx(_R, abs=1e-6)
    assert pose.translation == pytest.approx(_T / np.linalg.norm(_T), abs=1e-6)
    assert pose.error_px < .001 and 5 < pose.parallax_deg < 12
    assert (pose.points[:, 2] > 0).all()
    assert _image(pose.points, _TARGET) == pytest.approx(pose.target, abs=1e-6)
    assert _image((pose.points-pose.translation) @ pose.rotation, _SOURCE) == pytest.approx(
        pose.source, abs=1e-6)
    # An external baseline in metres restores the true metric positions.
    expected = {tuple(x): y for x, y in zip(a, xyz, strict=True)}
    known = np.array([expected[tuple(x)] for x in pose.source])
    assert pose.points * np.linalg.norm(_T) == pytest.approx(known, abs=1e-5)


def test_noisy_mismatches_do_not_shift_the_camera_or_depth():
    a, b, xyz = _pair()
    rng = np.random.default_rng(916)
    n = len(a)//3
    b[:n] = rng.random((n, 2))
    a += rng.normal(0, .00065, a.shape)
    b += rng.normal(0, .00065, b.shape)
    pose = estimate_pose(a, b, _SOURCE, _TARGET)
    assert pose is not None and len(pose.points) > len(a)*.55
    assert np.linalg.norm(pose.rotation-_R) < .017
    assert np.linalg.norm(pose.translation - _T/np.linalg.norm(_T)) < .025
    assert pose.error_px < 1
    expected = {tuple(x): y for x, y in zip(a, xyz, strict=True)}
    known = np.array([expected[tuple(x)] for x in pose.source])
    distances = np.linalg.norm(known - pose.points*np.linalg.norm(_T), axis=1)
    assert np.median(distances) < .18


@pytest.mark.parametrize("case", ["rotation", "planar", "tiny", "random", "narrow", "few", "invalid"])
def test_no_geometry_for_degenerate_or_unreliable_pairs(case):
    translation = _T * {"rotation": 0, "tiny": .025}.get(case, 1)
    a, b, _ = _pair(translation, plane=case == "planar")
    rng = np.random.default_rng(226)
    a += rng.normal(0, .0007, a.shape)
    b += rng.normal(0, .0007, b.shape)
    if case == "random":
        rng.shuffle(b)
    elif case == "narrow":
        chosen = abs(a[:, 0]-.5) < .05
        a, b = a[chosen], b[chosen]
    elif case == "few":
        a, b = a[:12], b[:12]
    elif case == "invalid":
        b[0, 1] = np.nan
    assert estimate_pose(a, b, _SOURCE, _TARGET) is None


def test_reject_extreme_baseline_outside_neighbouring_view_assumption():
    xyz = np.random.default_rng(813).uniform([-2., -1.55, 3.], [2., 1.55, 8.], (180, 3))
    rotation = cv.Rodrigues(np.array([.02, .55, 0.]))[0]
    a = _image(xyz, _SOURCE)
    b = _image(xyz @ rotation.T + [-3.3, .04, .1], _TARGET)
    visible = (np.abs(np.column_stack([a, b])-.5) < .48).all(axis=1)
    assert visible.sum() >= 100
    assert estimate_pose(a[visible], b[visible], _SOURCE, _TARGET) is None


def test_reject_bad_calibration_and_mismatched_tracks():
    a, b, _ = _pair()
    assert estimate_pose(a, b, _SOURCE, np.zeros((3, 3))) is None
    assert estimate_pose(a[:-1], b, _SOURCE, _TARGET) is None
