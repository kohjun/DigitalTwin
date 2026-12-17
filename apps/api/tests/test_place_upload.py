"""Guest upload, replay and unsaved tours. No database or external media provider."""

from io import BytesIO

import numpy as np
import pytest
from edt_api import place_reconstruction, place_segmentation, place_upload, place_vision
from edt_api.design_examples import hall_source_dxf
from edt_api.main import create_app
from edt_api.settings import Settings
from fastapi import UploadFile
from fastapi.testclient import TestClient
from PIL import Image

IMPORT = "/v1/places/import"
WALK = "/v1/places/walkthrough"


@pytest.fixture
def guest(tmp_path, monkeypatch):
    monkeypatch.setattr(place_reconstruction, "discover", lambda _: pytest.fail("Private data sent to search"))
    app = create_app(Settings(database_url="postgresql+psycopg://localhost:1/unavailable",
                              workspace_required=True, storage_dir=tmp_path))
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.state.engine.dispose()


def test_plan_replay_and_guest_walkthrough(guest, tmp_path):
    payload = hall_source_dxf()
    result = guest.post(IMPORT, data={"name": "연회장", "category": "hall"},
                        files={"plans": ("private-name.dxf", payload)})
    assert result.status_code == 200, result.text
    preview = result.json()
    assert "no-store" in result.headers["cache-control"]
    assert preview["evidence"]["scaled"] and preview["floor"]["columns"]
    assert preview["place"]["width_m"] == 12 and preview["place"]["depth_m"] == 8
    assert preview["glb_url"].startswith("data:model/gltf-binary;base64,")
    assert preview["doc"]["objects"]
    sketch = {key: preview[key] for key in ("place", "reconstruction_id")}
    assert guest.post("/v1/places/preview", json=sketch).json() == preview
    tour = guest.post(WALK, json=sketch)
    assert "no-store" in tour.headers["cache-control"]
    assert tour.json()["revision"] == 0 and tour.json()["walkthrough"]["polygons"]
    assert guest.post(WALK, json={**sketch, "reconstruction_id": "0" * 64}).status_code == 409
    assert guest.post(WALK, json={**sketch, "moves": [{"id": "missing", "center": [1, 1]}]}).status_code == 422
    data = (tmp_path / "place-previews.sqlite3").read_bytes()
    assert payload not in data and b"private-name" not in data


def _photo():
    data = BytesIO()
    Image.new("RGB", (320, 240), "#aabbcc").save(data, format="PNG")
    return ("private-room.png", data.getvalue(), "image/png")


def test_empty_room_requires_room_surfaces_and_honors_measurements(guest, monkeypatch):
    monkeypatch.setattr(place_vision, "_detect", lambda _: [])
    monkeypatch.setattr(place_segmentation, "segment", lambda _: None)
    assert guest.post(IMPORT, files={"files": _photo()}).status_code == 422
    mask = np.full((240, 320), place_segmentation.WALL)
    mask[160:] = place_segmentation.FLOOR
    monkeypatch.setattr(place_segmentation, "segment", lambda _: mask)
    result = guest.post(IMPORT, data={"width_m": "12", "depth_m": "9"},
                        files=[("files", _photo()), ("files", _photo())])
    assert result.status_code == 200, result.text
    preview = result.json()
    assert preview["evidence"]["surface_views"] == 1 and preview["evidence"]["duplicates"] == 1
    assert preview["evidence"]["observed"] == 0 and preview["doc"]["objects"]
    assert preview["place"]["width_m"] == 12 and preview["place"]["depth_m"] == 9
    assert "private-room" not in result.text
    # Public discovery must still reject the isolated photo of an unfurnished room.
    snapshot = place_reconstruction.analyze(
        place_reconstruction.PlaceDraft.model_validate(preview["place"]),
        [place_reconstruction.Material(place_reconstruction.Credit(**preview["evidence"]["sources"][0]),
                                       _photo()[1], ".png")],
    )
    assert snapshot.evidence.status == "unusable"


def test_partial_media_and_plan_auto_detection(guest):
    result = guest.post(IMPORT, files=[("files", ("bad.png", b"broken")),
                                       ("files", ("hall.dxf", hall_source_dxf()))])
    assert result.status_code == 200, result.text
    evidence = result.json()["evidence"]
    assert evidence["partial"] and evidence["reviewed"] == 1
    assert [s["kind"] for s in evidence["sources"]] == ["plan"]


@pytest.mark.parametrize("extension", ["MP4", "mov", "WebM"])
def test_private_clip_yields_replayable_tour_without_retaining_file(guest, monkeypatch, tmp_path, extension):
    payload = b"private-clip-contents-that-must-not-survive"

    def frames(data, suffix):
        assert data == payload and suffix == extension.lower()
        return [Image.new("RGB", (320, 240), "#aabbcc")] * 3

    mask = np.full((240, 320), place_segmentation.WALL)
    mask[160:] = place_segmentation.FLOOR
    monkeypatch.setattr(place_vision, "_video", frames)
    monkeypatch.setattr(place_vision, "_detect", lambda _: [])
    monkeypatch.setattr(place_segmentation, "segment", lambda _: mask)
    clip = (f"private-recording.{extension}", payload)
    result = guest.post(IMPORT, data={"width_m": "11", "depth_m": "7"}, files={"files": clip})
    assert result.status_code == 200, result.text
    assert "no-store" in result.headers["cache-control"] and "private-recording" not in result.text
    preview = result.json()
    evidence = preview["evidence"]
    assert evidence["frames"] == 3 and evidence["reviewed"] == 1 and not evidence["partial"]
    source, = evidence["sources"]
    assert (source["kind"], source["title"], source["license"]) == ("video", "첨부 영상 1", "비공개")
    assert preview["place"]["width_m"] == 11 and preview["place"]["depth_m"] == 7
    sketch = {key: preview[key] for key in ("place", "reconstruction_id")}
    assert guest.post("/v1/places/preview", json=sketch).json() == preview
    assert guest.post(WALK, json=sketch).raise_for_status().json()["walkthrough"]["polygons"]
    data = (tmp_path / "place-previews.sqlite3").read_bytes()
    assert payload not in data and b"private-recording" not in data


def test_mixed_uploads_numbered_independently_and_limited_before_decode(guest, monkeypatch):
    def upload(name):
        return UploadFile(filename=name, file=BytesIO(b"media"))

    items = place_upload._materials([upload(f"room.{s}") for s in ("jpg", "mp4", "dxf", "mov", "png")],
                                    [upload("room.pdf")])
    assert [item.credit.title for item in items] == [
        "첨부 도면 1", "첨부 사진 1", "첨부 영상 1", "첨부 도면 2", "첨부 영상 2", "첨부 사진 2",
    ]
    monkeypatch.setattr(place_vision, "_video", lambda *_: pytest.fail("Rejected media reached the decoder"))
    clip = ("files", ("private.mp4", b"movie"))
    assert guest.post(IMPORT, files=[clip] * 3).status_code == 422
    assert guest.post(IMPORT, files={"plans": clip[1]}).status_code == 422
    assert guest.post(IMPORT, files={"files": ("invalid.avi", b"movie")}).status_code == 422
    # Scale the read budget down to test per-file and aggregate cutoffs without 80 MiB fixtures.
    monkeypatch.setattr(place_upload, "_MIB", 1)
    assert guest.post(IMPORT, files={"files": ("large.mp4", bytes(33))}).status_code == 413
    full = [("files", ("max.webm", bytes(32)))] * 2 + [("files", ("max.jpg", bytes(16)))]
    assert guest.post(IMPORT, files=full + [("files", ("extra.png", b"1"))]).status_code == 413


def test_invalid_video_keeps_readable_floor_plan(guest, monkeypatch):
    def broken(*_):
        raise ValueError("Invalid clip")

    monkeypatch.setattr(place_vision, "_video", broken)
    invalid = ("files", ("private.mov", b"broken"))
    assert guest.post(IMPORT, files=[invalid]).status_code == 422
    result = guest.post(IMPORT, files=[invalid, ("plans", ("hall.dxf", hall_source_dxf()))])
    evidence = result.raise_for_status().json()["evidence"]
    assert evidence["partial"] and evidence["frames"] == 0
    assert [s["kind"] for s in evidence["sources"]] == ["plan"]


def test_input_errors_and_recovery(guest, monkeypatch):
    assert guest.post(IMPORT).status_code == 422
    for file in (("photo.jpg", b"bogus"), ("plan.pdf", b"broken"), ("bad.txt", b"012"), ("blank.png", b"")):
        assert guest.post(IMPORT, files={"files": file}).status_code == 422
    assert guest.post(IMPORT, files=[("plans", _photo())] * 3).status_code == 422
    assert guest.post(IMPORT, files=[("files", _photo())] * 13).status_code == 422
    assert guest.post(IMPORT, data={"width_m": "3.9"}, files={"files": _photo()}).status_code == 422
    assert guest.post(IMPORT, data={"name": "A\nB"}, files={"files": _photo()}).status_code == 422
    assert guest.post(IMPORT, files={"plans": ("a.pdf", bytes(12 * 1024**2 + 1))}).status_code == 413

    def unavailable(image):
        raise RuntimeError("missing model")

    monkeypatch.setattr(place_vision, "_detect", unavailable)
    assert guest.post(IMPORT, files={"files": _photo()}).status_code == 503
    draft = {"name": "카페", "category": "cafe", "width_m": 10, "depth_m": 8}
    assert guest.post(WALK, json={"place": draft}).status_code == 200
