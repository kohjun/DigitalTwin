"""Known-scale floor contacts in a 6 x 8 m pinhole scene, without detector weights."""

from dataclasses import replace

import numpy as np
import pytest
from edt_api import place_multiview as multiview
from edt_api import place_segmentation as labels
from edt_api.place_camera import calibrate
from edt_api.place_drafts import PlaceDraft
from edt_api.place_ground import visible_floor
from edt_api.place_reconstruction import Evidence, Snapshot
from edt_api.place_resize import RoomScale
from edt_api.place_scene import _targets, compose
from edt_api.place_structure import Structure
from edt_api.place_vision import Detection, Scene

# Both cameras face +Z from the front wall at 1.5 m above the ground.
_F = 24 * 800 / np.hypot(36, 24)
_FX, _FY = _F / 640, _F / 480
_HEIGHT, _BASELINE = 1.5, .65
# Plan coordinates measured from the front left corner.
_FURNITURE = {"table": (2.4, 4.8), "chair": (1.6, 4.2), "plant": (5.1, 7.), "bench": (4., 3.5)}


def _project(xyz, cx):
    rays = xyz - [cx, 0., 0.]
    return .5 + rays[:, :2] * [_FX, _FY] / rays[:, 2:]


def _scene(cx):
    v, u = (np.indices((512, 512)) + .5) / 512
    z = _HEIGHT * _FY / (v - .5)
    x = cx + (u - .5) * z / _FX
    floor = (v > .5) & (z <= 8) & (abs(x) <= 3)
    structure = Structure(1, labels=np.where(floor, labels.FLOOR, labels.WALL).astype(np.uint8))
    items = []
    for kind, (x, z) in _FURNITURE.items():
        # Each view contributes an exclusive object as well as two repeated detections.
        if kind == ("bench" if cx else "plant"):
            continue
        u, bottom = _project(np.array([[x - 3, _HEIGHT, z]]), cx)[0]
        half = .3 * _FX / z
        bounds = (u - half, bottom - .8 * _FY / z, u + half, bottom)
        # The same level-camera depth cue used without the optional depth model.
        items.append(Detection(kind, u, 1.8 * (1 - bottom), .85, "#aabbcc", bounds))
    return Scene(items, 1, "#cccccc", "#887766", structure=structure,
                 gray=np.zeros((480, 640), dtype=np.uint8), focal_35mm=24)


def _views(monkeypatch, centres):
    rng = np.random.default_rng(813)
    xyz = rng.uniform([-2.85, -1.4, 2.9], [2.85, .35, 7.95], (400, 3))
    xyz[:220, 1] = _HEIGHT
    scenes = [_scene(cx) for cx in centres]
    tracks = [_project(xyz, cx) + rng.normal(0, .0001, (len(xyz), 2)) for cx in centres]
    visible = (abs(np.column_stack(tracks) - .5) < .49).all(axis=1)
    descriptors = rng.random((visible.sum(), 128), dtype=np.float32)
    # Mock feature extraction only. Exercise matching, robust geometry, fusion and positioning.
    features = {id(view.gray): multiview._Features(np.float32(uv[visible]), descriptors)
                for view, uv in zip(scenes, tracks, strict=True)}
    monkeypatch.setattr(multiview, "_features", lambda view: features[id(view.gray)])
    return scenes


@pytest.fixture
def interior(monkeypatch):
    return _views(monkeypatch, (0., _BASELINE))


def test_different_baselines_share_floor_coordinates(monkeypatch):
    result = multiview.fuse(_views(monkeypatch, (0., .5, -.85)))
    assert result.floor_aspect and result.views == 3 and result.repeated == 5
    assert sorted(c["floor_delta"][0]*6 for c in result.cameras) == pytest.approx([-.85, .5], abs=.02)
    assert _errors(result.scene).max() < .05


def test_two_independent_views_correct_biased_anchor_boxes(monkeypatch):
    scenes = _views(monkeypatch, (0., .5, -.85))

    def shifted(item):
        if item.kind not in {"chair", "table"}:
            return item
        left, top, right, bottom = item.bounds
        return replace(item, x=item.x+.028, y=item.y-.054, bounds=(left+.028, top, right+.028, bottom+.03))

    scenes[0] = replace(scenes[0], items=[shifted(item) for item in scenes[0].items])
    result = multiview.fuse(scenes)
    assert result.used[0] == 0 and result.repeated == 5 and len(result.scene.items) == len(_FURNITURE)
    for item in result.scene.items:
        assert item.floor_uv is not None
        error_m = np.linalg.norm(np.multiply(item.floor_uv, (6., 8.)) - _FURNITURE[item.kind])
        assert error_m < .04, (item.kind, error_m)


def test_one_dense_wrong_plane_does_not_overrule_two_consistent_views(monkeypatch):
    scenes = _views(monkeypatch, (0., .5, -.85, 1.05))
    links = multiview._links(list(enumerate(scenes)), calibrate_views=True)[0]
    pairs = [(scenes[i], links[i].camera) for i in (1, 2, 3)]
    source, pair = pairs.pop()
    tilted = np.array([0., np.cos(.15), np.sin(.15)])
    bad = replace(pair, floor=replace(pair.floor, normal=tilted, support=999))
    floor = visible_floor(scenes[0], [*pairs, (source, bad)])
    assert floor and floor.aspect == pytest.approx(6/8, abs=.01)
    assert floor.displacement(bad) is None
    assert all(floor.displacement(camera) is not None for _, camera in pairs)


def test_calibrated_seat_rows_keep_a_diagonal_table_and_inward_facings():
    def item(kind, u, v):
        x, y = (5+u*.8-v*.6)/10, (5+u*.6+v*.8)/10
        return Detection(kind, x, y, .9, "#778899", floor_uv=(x, y))

    items = [item("table", 0, 0), *(item("chair", u, v) for v in (.8, -.8) for u in (-.4, .4))]
    view = Scene(items, 1, "#eeeeee", "#999999")
    targets = list(_targets(None, view, 10, 10, False))
    assert [round(t[3] % 360, 1) for t in targets] == [36.9, 36.9, 36.9, 216.9, 216.9]
    # One row does not establish the table axis. The individual contacts
    # still support turning the chair towards the table.
    partial = list(_targets(None, replace(view, items=items[:3]), 10, 10, False))
    assert partial[0][3] == 0 and partial[1][3] == pytest.approx(63.4)


def test_oblique_room_axes_refined_below_one_degree(monkeypatch):
    centres = (0., .5, -.85, 1.05)
    scenes = _views(monkeypatch, centres)
    links = multiview._links(list(enumerate(scenes)), calibrate_views=True)[0]
    # Rotate the boundaries of the 6 x 8 m room around the camera, keeping
    # the same camera poses. Only the segmentation masks change.
    angle = 5.5
    co, si = np.cos(np.radians(angle)), np.sin(np.radians(angle))
    v, u = (np.indices((512, 512)) + .5) / 512
    z = _HEIGHT * _FY / (v - .5)
    for i, cx in enumerate(centres):
        x = cx + (u-.5)*z/_FX
        mask = (v > .5) & (x*si + z*co <= 8) & (abs(x*co - z*si) <= 3)
        structure = Structure(1, labels=np.where(mask, labels.FLOOR, labels.WALL).astype(np.uint8))
        scenes[i] = replace(scenes[i], structure=structure)
    floor = visible_floor(scenes[0], [(scenes[i], links[i].camera) for i in (1, 2, 3)])
    assert floor and floor.angle == pytest.approx(angle, abs=.15)
    assert floor.aspect == pytest.approx(6/8, abs=.005)


def test_final_placement_reroutes_assumed_aisle_around_floor_contacts(monkeypatch):
    from edt_domain.layout_report import validate_layout

    result = multiview.fuse(_views(monkeypatch, (0., .5, -.85)))
    draft = PlaceDraft(name="Camera test", category="cafe", width_m=8, depth_m=6)
    room, geometry, doc, count = compose(draft, None, result.scene)
    assert count == 4
    snapshot = Snapshot(place=room, geometry=geometry, doc=doc, evidence=Evidence(status="applied", floor_contacts=4))
    scale = RoomScale(6, 8, 6/room.width_m, 8/room.depth_m)
    geometry, doc = scale.resize(snapshot)
    report = validate_layout(geometry, doc)
    assert not report.blocked and report.aisle_paths[0].meets_minimum
    for obj in doc.objects[:count]:
        kind = obj.id.split("_")[1]
        assert obj.footprint.center == pytest.approx(_FURNITURE[kind], abs=.04)


def _errors(scene):
    targets = list(_targets(None, scene, 6., 8., False))
    assert sorted(row[0] for row in targets) == sorted(_FURNITURE)
    return np.array([np.linalg.norm(np.array([x, z]) - _FURNITURE[kind])
                     for kind, x, z, *_ in targets])


@pytest.mark.parametrize("reverse", [False, True])
def test_stereo_floor_improves_metric_furniture_positions(interior, reverse):
    views = interior[::-1] if reverse else interior
    before = multiview.fuse(views, calibrate_views=False)
    after = multiview.fuse(views)
    assert before.views == after.views == 2
    assert before.repeated == after.repeated == 2
    assert not before.cameras and not before.floor_aspect
    assert after.floor_aspect and after.scene.aspect == pytest.approx(6 / 8, abs=.02)
    assert all(item.floor_uv for item in after.scene.items)
    assert after.scene.structure.labels is None
    camera, = after.cameras
    assert not camera["assumed_lens"] and camera["floor_matches"] > 100
    assert camera["direction"] == pytest.approx((-1 if reverse else 1, 0, 0), abs=.01)
    dx, dz = camera["floor_delta"]
    assert (dx*6, dz*8) == pytest.approx((-_BASELINE if reverse else _BASELINE, 0), abs=.01)
    assert camera["reprojection_px"] < .2
    baseline, recovered = _errors(before.scene), _errors(after.scene)
    assert recovered.mean() < .1 * baseline.mean()
    # A biased wall direction can fit the same number of seam pixels while
    # pushing the two outer contacts beyond this tolerance.
    assert recovered.max() < .04


def test_missing_focal_metadata_is_marked_and_floor_height_is_relative(interior):
    views = [replace(view, focal_35mm=None) for view in interior]
    forward, reverse = multiview._links(list(enumerate(views)), calibrate_views=True)
    for link in (forward[1], reverse[0]):
        pair = link.camera
        assert pair.assumed and pair.floor is not None
        assert pair.floor.normal == pytest.approx((0., 1., 0.), abs=.005)
        assert pair.floor.height * _BASELINE == pytest.approx(_HEIGHT, abs=.015)


def test_missing_floor_mask_keeps_pose_without_inventing_a_room(interior):
    view, other = interior
    view = replace(view, structure=Structure())
    result = multiview.fuse([view, other])
    camera, = result.cameras
    assert camera["direction"] is not None and not camera["floor_matches"]
    assert "floor_delta" not in camera
    assert not result.floor_aspect and result.scene.aspect is None
    assert all(item.floor_uv is None for item in result.scene.items)


def test_pure_pan_only_reports_rotation(monkeypatch):
    view = _scene(0.)
    rng = np.random.default_rng(15)
    xyz = rng.uniform([-2., -1., 4.5], [1., 1., 7.], (120, 3))
    cos, sin = np.cos(np.radians(13)), np.sin(np.radians(13))
    rotation = np.array([[cos, 0., sin], [0., 1., 0.], [-sin, 0., cos]])
    first, second = _project(xyz, 0.), _project(xyz @ rotation.T, 0.)
    pair = calibrate(view, view, first, second, aligned=(first, second))
    assert pair is not None and pair.yaw == pytest.approx(13)
    assert pair.pose is None and pair.floor is None
    # The same chair at two different horizontal pixels must map to one bearing.
    descriptors = rng.random((len(xyz), 128), dtype=np.float32)
    views = []
    features = {}
    for points in (first, second):
        x = float(points[2, 0])
        item = Detection("chair", x, .4, .9, "#aaaaaa", (x-.04, .4, x+.04, .7))
        scene = replace(view, items=[item], gray=view.gray.copy())
        views.append(scene)
        features[id(scene.gray)] = multiview._Features(np.float32(points), descriptors)
    monkeypatch.setattr(multiview, "_features", lambda scene: features[id(scene.gray)])
    result = multiview.fuse(views)
    assert result.repeated == 1 and result.cameras[0]["direction"] is None
    chair, = result.scene.items
    expected = .5 + np.arctan2(xyz[2, 0], xyz[2, 2])/(2*np.arctan(.5/_FX))
    assert chair.x == pytest.approx(expected, abs=.0001) and chair.floor_uv is None
