"""Relative camera bearings must survive a metric correction and a team save."""

import sqlite3
import uuid

import pytest
from edt_api import place_multiview, place_reconstruction, place_vision
from edt_api.place_sources import Credit, Material
from fastapi.testclient import TestClient


def test_calibrate_preview_save_retry_and_reopen(workspace_app, tmp_path, monkeypatch):
    app, _ = workspace_app
    files = [Material(Credit(kind="photo", title=f"창가 {n}", author="QA", license="자체 촬영"),
                      bytes([n]), ".jpg") for n in range(2)]
    item = place_vision.Detection("table", .2, .5, .9, "#998877", floor_uv=(.2, .5))
    scene = place_vision.Scene([item], 1, "#cccccc", "#bbaa99", aspect=1.25)
    camera = {"view": 2, "yaw_deg": 12.5, "assumed_lens": True, "matches": 72, "direction": [.6, 0., .8],
              "parallax_deg": 4., "reprojection_px": .42, "floor_matches": 18, "floor_delta": [.06, .1]}
    fused = place_multiview.Fusion(scene, (0, 1), views=2, repeated=1, landmarks=72,
                                   cameras=(camera,), floor_aspect=True)
    monkeypatch.setattr(place_reconstruction, "discover", lambda _: place_reconstruction.Discovery(files))
    monkeypatch.setattr(place_vision, "analyze", lambda *_: scene)
    monkeypatch.setattr(place_multiview, "fuse", lambda *args, **kwargs: fused)
    with TestClient(app) as client:
        draft = {"name": "창가 카페", "category": "cafe", "width_m": 10, "depth_m": 8}
        first = client.post("/v1/places/reconstruct", json=draft).raise_for_status().json()
        assert first["evidence"]["cameras"] == [camera]
        assert first["evidence"]["floor_aspect"] and first["evidence"]["floor_contacts"] == 1
        original = {"place": first["place"], "reconstruction_id": first["reconstruction_id"]}
        monkeypatch.setattr(place_reconstruction, "discover", lambda _: pytest.fail("unexpected rediscovery"))
        preview = "/v1/places/preview"
        assert client.post(preview, json={**original, "measured_depth_m": 80}).status_code == 422
        measured = {**original, "measured_width_m": 12.5}
        adjusted = client.post(preview, json=measured).raise_for_status().json()
        assert adjusted["place"] == first["place"]
        assert adjusted["floor"]["spaces"][0]["boundary"][2] == [12.5, 10.]
        table = adjusted["doc"]["objects"][0]["footprint"]
        assert table["center"] == [2.5, 5.]
        assert table["size"] == first["doc"]["objects"][0]["footprint"]["size"]
        coverage = first["evidence"]["coverage"]
        assert coverage["unseen"] == [first["floor"]["spaces"][0]["boundary"]]
        assert adjusted["evidence"] == {
            **first["evidence"], "room_width_m": 12.5, "room_depth_m": 10., "measured_width_m": 12.5,
            "coverage": {**coverage, "unseen": [adjusted["floor"]["spaces"][0]["boundary"]]},
        }
        reset = client.post(preview, json={**measured, "measured_width_m": None}).raise_for_status().json()
        for field in ("floor", "doc", "evidence"):
            assert reset[field] == first[field]

        client.post("/v1/account/register", json={
            "workspace_name": "치수 검수", "email": "calibration@example.test", "password": "media-local-test-456",
        }).raise_for_status()
        save = "/v1/studio/place-projects"
        request = {**measured, "request_id": str(uuid.uuid4())}
        saved = client.post(save, json=request).raise_for_status().json()
        with sqlite3.connect(tmp_path / "place-previews.sqlite3") as db:
            db.execute("DELETE FROM previews")
        assert client.post(save, json={**request, "measured_depth_m": None}).raise_for_status().json() == saved
        assert client.post(save, json={**request, "measured_width_m": 13}).status_code == 409
        path = "/v1/layouts/" + saved["layout_id"]
        reopened = client.get(path).raise_for_status().json()
        assert reopened["venue_geometry"]["floors"][0] == adjusted["floor"]
        assert reopened["layout"]["doc"] == adjusted["doc"]
        assert reopened["place_evidence"] == adjusted["evidence"]
        walk = client.get(path + "/revisions/0/walkthrough").raise_for_status().json()["walkthrough"]
        assert walk["spawn"]["pos"][0] == 6.25  # Center of the corrected entrance.
