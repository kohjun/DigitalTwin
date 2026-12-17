"""A correction creates a separate draft and preserves the original visibility evidence."""
import uuid

import pytest
from edt_api.place_coverage import coverage
from edt_api.place_drafts import PlaceDraft
from edt_api.place_reconstruction import Evidence, Reconstructions, Snapshot
from edt_api.place_refine import Refinement, refine
from edt_api.place_sources import Credit
from edt_domain.schema import LayoutObject, RectFootprint
from fastapi import HTTPException
from fastapi.testclient import TestClient

REFINE = "/v1/places/refine"
PREVIEW = "/v1/places/preview"
REGION = [[1, 1], [5, 7]]
LANDING = [[3.6, 2.1], [4.4, 2.1], [4.4, 2.9], [3.6, 2.9]]


def _sketch(tmp_path, kind, items, workspace=None):
    place = PlaceDraft(name="실측 카페", category="cafe", width_m=12, depth_m=8)
    geometry, doc = place.generate()
    tables = [LayoutObject(id=key, type="table", label="탁자", height_m=.75,
                           footprint=RectFootprint(shape="rect", center=point, size=(.8, .5)))
              for key, point in items]
    credit = Credit(kind=kind, title="현장 자료", author="QA", license="자체 제작")
    evidence = Evidence(status="applied", sources=[credit], coverage=coverage(geometry.floors[0], None, False))
    snapshot = Snapshot(place=place, geometry=geometry, doc=doc.model_copy(update={"objects": tables}),
                        evidence=evidence)
    key = Reconstructions(tmp_path)._remember(snapshot, workspace_id=workspace)
    return {"place": place.model_dump(mode="json"), "reconstruction_id": key}


def _reference(preview):
    return {field: preview[field] for field in ("place", "reconstruction_id")}


def test_styled_lights_follow_the_usable_ceiling_and_keep_their_drop():
    place = PlaceDraft(name="실측 카페", category="cafe", width_m=12, depth_m=8)
    geometry, doc = place.generate()
    fixtures = [
        ("flush_light", 2.879, .12), ("pendant_lamp", 2.219, .78),
        ("cove_light", 2.56, .12), ("framed_art", 1.1, .98),
    ]
    items = [LayoutObject(id=f"style_0_natural_{i}", type="prop", label=preset, model_preset=preset,
                          footprint=RectFootprint(shape="rect", center=(i+1, 7.8), size=(.38, .12)),
                          mount_offset_m=base, height_m=height, blocks_walking=False)
             for i, (preset, base, height) in enumerate(fixtures)]
    source = Snapshot(place=place, geometry=geometry, doc=doc.model_copy(update={"objects": items}),
                      evidence=Evidence(status="skipped"))

    def measure(snapshot, ceiling):
        return refine(snapshot, None, Refinement(sketch={"place": place}, ceiling_m=ceiling))[0]

    raised = measure(source, 3.5)
    assert [obj.mount_offset_m for obj in raised.doc.objects] == [3.379, 2.719, 3.06, 1.1]
    assert measure(raised, 3.0).doc == source.doc
    with pytest.raises(HTTPException, match="통로"):
        measure(source, 2.7)
    rail = source.model_copy(update={"doc": doc.model_copy(update={"objects": [items[2]]})})
    assert measure(rail, 2.4).doc.objects[0].mount_offset_m == 1.96
    with pytest.raises(HTTPException, match="통로"):
        measure(rail, 2.25)

    floor = geometry.floors[0]
    space = floor.spaces[0].model_copy(update={"ceiling_m": 3.3})
    limited = geometry.model_copy(update={"floors": [floor.model_copy(update={"spaces": [space]})]})
    assert measure(source.model_copy(update={"geometry": limited}), 3.5).doc == source.doc


def test_measurements_are_independent_and_must_clear_the_door(workspace_app, tmp_path):
    app, _ = workspace_app
    sketch = _sketch(tmp_path, "photo", [("existing", (3, 2.5))])
    with TestClient(app) as client:
        before = client.post(PREVIEW, json=sketch).raise_for_status().json()
        assert before["floor"]["openings"][0]["height_m"] == 2.2
        for invalid in ({}, {"ceiling_m": 2.15}, {"ceiling_m": 12.1},
                        {"wall_thickness_m": .049}, {"wall_thickness_m": .601}):
            assert client.post(REFINE, json={"sketch": sketch, **invalid}).status_code == 422
        body = {"sketch": sketch, "ceiling_m": 3.55, "wall_thickness_m": .18}
        response = client.post(REFINE, json=body).raise_for_status()
        assert "no-store" in response.headers["cache-control"]
        data = response.json()
        assert data["added"] == data["skipped"] == 0
        after = data["preview"]
        assert after["reconstruction_id"] != sketch["reconstruction_id"]
        assert after["floor"]["spaces"][0]["ceiling_m"] == after["evidence"]["measured_ceiling_m"] == 3.55
        assert after["floor"]["wall_thickness_m"] == after["evidence"]["measured_wall_m"] == .18
        assert after["doc"] == before["doc"]
        assert client.post(PREVIEW, json=sketch).raise_for_status().json()["floor"] == before["floor"]
        assert client.post(PREVIEW, json=_reference(after)).raise_for_status().json()["floor"] == after["floor"]


def test_observation_needs_media_and_something_new_inside_the_room(workspace_app, tmp_path):
    app, _ = workspace_app
    sketch = _sketch(tmp_path, "plan", [("existing", (3, 2.5))])
    photo = _sketch(tmp_path, "photo", [("observed_table_0", (9, 4))])
    with TestClient(app) as client:
        for invalid in (
            {"observation": _sketch(tmp_path, "plan", [("observed_table_0", (9, 4))])},
            {"observation": _sketch(tmp_path, "photo", [("generated_table", (9, 4))])},
            {"observation": _sketch(tmp_path, "video", [("observed_table_0", (3, 2.5))])},
            {"observation": photo, "region": [[-1, 0], [5, 4]]},
            {"observation": photo, "region": [[1, 4], [5, 4]]},
            {"observation": photo, "turn": 45},
        ):
            assert client.post(REFINE, json={"sketch": sketch, **invalid}).status_code == 422
        body = {"sketch": sketch, "observation": photo}
        data = client.post(REFINE, json=body).raise_for_status().json()
        assert (data["added"], data["skipped"]) == (1, 0)
        updated = _reference(data["preview"])
        assert client.post(REFINE, json={**body, "sketch": updated}).status_code == 422


def _register(client, email):
    identity = client.post("/v1/account/register", json={
        "workspace_name": "현장 검수", "email": email, "password": "refine-local-test-456",
    }).raise_for_status().json()
    return uuid.UUID(identity["active"])


def test_rotate_private_supplement_keep_landings_and_save(workspace_app, tmp_path):
    app, _ = workspace_app
    sketch = _sketch(tmp_path, "photo", [("existing", (3, 2.5))])
    with TestClient(app) as owner, TestClient(app) as guest, TestClient(app) as other:
        workspace = _register(owner, "owner@example.test")
        _register(other, "other@example.test")
        observation = _sketch(tmp_path, "video", [
            ("observed_table_0", (9, 4)),   # maps to (3, 5.5)
            ("observed_table_1", (3, 4)),   # overlaps the original table
            ("observed_table_2", (3, 2)),   # stair landing at (4, 2.5)
            ("observed_table_3", (9, .4)),  # centre inside, footprint crosses the edge
            ("generated_table", (3, 6)),    # synthetic defaults are not evidence
        ], workspace)
        body = {"sketch": sketch, "observation": observation, "region": REGION, "turn": 90, "keepout": [LANDING]}
        assert guest.post(REFINE, json=body).status_code == 401
        assert other.post(REFINE, json=body).status_code == 409
        before = owner.post(PREVIEW, json=sketch).raise_for_status().json()
        result = owner.post(REFINE, json=body).raise_for_status().json()
        assert (result["added"], result["skipped"]) == (1, 3)
        after = result["preview"]
        original, extra = after["doc"]["objects"]
        assert original == before["doc"]["objects"][0] and extra["id"].startswith("supplement_")
        fp = extra["footprint"]
        assert fp["center"] == [3, 5.5] and fp["size"] == [.8, .5] and fp["rotation_deg"] == 90
        assert after["evidence"]["coverage"] == before["evidence"]["coverage"]
        assert owner.post(PREVIEW, json=sketch).raise_for_status().json()["doc"] == before["doc"]
        derived = _reference(after)
        assert derived["reconstruction_id"].startswith("w-")
        assert guest.post(PREVIEW, json=derived).status_code == 401
        assert other.post(PREVIEW, json=derived).status_code == 409
        saved = owner.post("/v1/studio/place-projects", json={
            **derived, "request_id": str(uuid.uuid4()),
        }).raise_for_status().json()
        reopened = owner.get("/v1/layouts/" + saved["layout_id"]).raise_for_status().json()
        assert reopened["layout"]["doc"] == after["doc"]
        assert reopened["place_evidence"] == after["evidence"]
