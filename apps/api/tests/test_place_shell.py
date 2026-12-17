"""End-to-end geometry on calibrated synthetic masks with known occlusion."""
from dataclasses import replace

import numpy as np
import pytest
from edt_api import place_reconstruction, place_vision
from edt_api.place_coverage import coverage, project_visible
from edt_api.place_drafts import PlaceDraft
from edt_api.place_floor_features import FloorFeatures, recover_features
from edt_api.place_ground import visible_floor
from edt_api.place_reconstruction import Evidence, Snapshot
from edt_api.place_resize import room_scale
from edt_api.place_scene import compose
from edt_api.place_shell import photo_plan
from edt_api.place_sources import Credit, Material
from edt_api.place_vision import Detection
from edt_domain.compiler import compile_space
from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import validate_layout
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union

from apps.api.tests.test_place_camera import _views
from apps.api.tests.test_place_floor_features import labels, views_with_pairs

SCENES = {
    "l": [(.3, 2., 3.65, 5.5, labels.WALL)],
    "u": [(-.55, .55, 3.65, 5.5, labels.WALL)],
    "split": [(-2., -.45, 3.2, 3.28, labels.WALL), (.45, 2., 3.2, 3.28, labels.WALL)],
    "partition": [(-.7, .7, 3.1, 3.18, labels.WALL)],
    "column": [(-.45, -.15, 3.3, 3.6, labels.COLUMN)],
}


def _snapshot(case):
    reference, pairs = views_with_pairs(SCENES[case])
    floor = visible_floor(reference, pairs)
    features = recover_features(floor, reference, pairs)
    visible = project_visible(floor, reference, pairs, features)
    # Known, unobstructed chair and table contacts in front and at the sides.
    objects = [Detection(kind, x, y, .9, "#bb9966", floor_uv=(x, y))
               for x, y, kind in [(.22, .38, "table"), (.78, .38, "table"), (.22, .8, "chair"),
                                  (.22, .29, "chair"), (.78, .29, "chair"), (.22, .89, "table")]]
    scene = replace(reference, features=features, visible=visible, items=objects)
    draft = PlaceDraft(name="합성 검수 공간", category="cafe", width_m=8., depth_m=11.)
    place, geometry, doc, observed = compose(draft, None, scene)
    info = coverage(geometry.floors[0], scene, False)
    credits = [Credit(kind="photo", title=f"합성 시점 {n+1}", author="테스트", license="직접 생성")
               for n in range(3)]
    evidence = Evidence(status="applied", sources=credits, coverage=info, floor_aspect=True,
                        views=3, frames=3, floor_contacts=len(objects), observed=observed, surface_views=3)
    return Snapshot(place=place, geometry=geometry, doc=doc, evidence=evidence)


@pytest.mark.parametrize("case", SCENES)
def test_multiview_floor_reaches_layout_and_nonuniform_rescale(case):
    snapshot = _snapshot(case)
    info = snapshot.evidence.coverage
    assert info.shape == (case if case in ("l", "u") else "rectangle")
    assert info.rooms == (2 if case == "split" else 1)
    assert info.connections == int(case == "split")
    assert info.columns == int(case == "column")
    assert info.partitions == int(case == "partition")
    assert 0 < info.visible_percent < 100 and info.method == "floor"
    for w, d in [(8., 11.), (10., 12.)]:
        scale = room_scale(snapshot, w, d)
        geometry, doc = scale.resize(snapshot)
        floor = geometry.floors[0]
        assert not validate_layout(geometry, doc).blocked
        assert not [issue for issue in compile_space(geometry, doc).issues if issue.severity == "error"]
        surface = unary_union([Polygon(s.boundary) for s in floor.spaces])
        assert surface.bounds == (0., 0., w, d)
        for obstacle in [*floor.columns, *floor.fixed_objects]:
            surface = surface.difference(footprint_polygon(obstacle.footprint))
        polygons = [Polygon(r) for r in scale.evidence(snapshot.evidence, w, d).coverage.unseen]
        assert all(p.is_valid and p.exterior.is_ccw and not p.interiors for p in polygons)
        unseen = unary_union(polygons)
        assert unseen.difference(surface).area < .002
        assert unseen.area == pytest.approx(sum(p.area for p in polygons), abs=.001)
        assert (1-unseen.area/surface.area)*100 == pytest.approx(info.visible_percent, abs=.1)
        assert unseen.covers(Point(w/2, .2))  # The area just below the camera is unseen.
        for obj in doc.objects:
            assert surface.covers(footprint_polygon(obj.footprint))


def test_unmapped_plan_and_noisy_photos_do_not_claim_viewed_floor():
    floor = _snapshot("column").geometry.floors[0]
    for mapped, method in [(True, "plan"), (False, "unregistered")]:
        info = coverage(floor, None, mapped)
        assert info["visible_percent"] == 0 and info["method"] == method
        unseen = unary_union([Polygon(p) for p in info["unseen"]])
        assert not unseen.covers(Point(floor.columns[0].footprint.center))
        assert unseen.area == pytest.approx(88-footprint_polygon(floor.columns[0].footprint).area)


def test_unseen_gap_between_dividers_never_creates_passage():
    view, _ = views_with_pairs([])
    features = FloorFeatures([], [(x, .5, .4, .02, 0.) for x in (.2, .8)], [])
    scene = replace(view, features=features, visible=np.zeros((48, 48), bool))
    plan = photo_plan(scene, 8., 11.)
    assert not plan.connections and len(plan.partitions) == 2


def test_empty_side_wall_contributes_only_with_registered_floor(monkeypatch):
    views = _views(monkeypatch, (0., .65))
    views[1] = replace(views[1], items=[])
    monkeypatch.setattr(place_vision, "analyze", lambda payload, suffix: views[payload[0]])
    sources = [Material(Credit(kind="photo", title=str(i), author="QA", license="test"), bytes([i]), ".jpg")
               for i in range(2)]
    draft = PlaceDraft(name="카페", category="cafe", width_m=8., depth_m=6.)
    assert place_reconstruction.analyze(draft, sources[1:]).evidence.status == "unusable"
    paired = place_reconstruction.analyze(draft, sources).evidence
    assert paired.views == 2 and len(paired.sources) == 2 and paired.coverage.method == "floor"
    assert 0 < paired.coverage.visible_percent < 100
