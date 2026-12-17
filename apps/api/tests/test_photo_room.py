"""Photo depth is a private, transient operation. No ONNX weights are needed here."""

import sys
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from edt_api import photo_room
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

URL = "/v1/studio/photo-depth"


def frame(fmt="PNG", size=(240, 160), *, rotated=False):
    buffer = BytesIO()
    image = Image.new("L", size, 120)
    exif = image.getexif()
    if rotated:
        exif[274] = 6  # A phone photo displayed 90 degrees clockwise.
    image.save(buffer, fmt, exif=exif.tobytes())
    return buffer.getvalue()


@pytest.fixture
def estimate(monkeypatch):
    mock = Mock(return_value=[[0.0, 1.0] * 48 for _ in range(72)])
    monkeypatch.setitem(sys.modules, "edt_api.depth_estimate", SimpleNamespace(estimate=mock))
    return mock


@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
def test_accepts_boundary_dimensions_and_decodes_to_rgb(fmt, estimate):
    assert photo_room.analyze(frame(fmt, (128, 2048))) == estimate.return_value
    image, = estimate.call_args.args
    assert image.size == (128, 2048) and image.mode == "RGB"


@pytest.mark.parametrize("payload, status", [
    (b"not a picture", 422),
    (frame("GIF"), 422),
    (frame(size=(127, 150)), 422),
    (frame(size=(245, 2049)), 422),
    (b"x" * (4 * 1024 * 1024 + 1), 413),
], ids=["malformed", "unsupported", "too-small", "too-wide", "over-limit"])
def test_invalid_images_skip_inference(payload, status, estimate):
    with pytest.raises(HTTPException) as exc:
        photo_room.analyze(payload)
    assert exc.value.status_code == status
    estimate.assert_not_called()


def test_private_frame_analysis_and_recovery(workspace_app, estimate, tmp_path):
    app, _ = workspace_app
    files = {"file": ("frame.jpg", frame("JPEG", rotated=True), "image/jpeg")}
    with TestClient(app) as owner, TestClient(app) as other:
        assert other.post(URL, files=files).status_code == 401
        for client, label in ((owner, "photos"), (other, "guest")):
            client.post("/v1/account/register", json={
                "workspace_name": label, "email": label + "@example.test", "password": "photo-test-account",
            }).raise_for_status()
        token = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()["token"]
        other.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
        assert other.post(URL, files=files).status_code == 403
        assert owner.post(URL).status_code == 422
        assert owner.post(URL, files={"file": ("fake.jpg", frame("GIF"), "image/jpeg")}).status_code == 422
        oversized = {"file": ("large.png", b"x" * (4 * 1024 * 1024 + 1), "image/png")}
        assert owner.post(URL, files=oversized).status_code == 413
        with photo_room.busy:
            assert owner.post(URL, files=files).status_code == 429
        estimate.assert_not_called()

        before = set(tmp_path.rglob("*"))
        for error, code in ((ValueError, 422), (RuntimeError, 503)):
            estimate.side_effect = error("internal model path")
            rejection = owner.post(URL, files=files)
            assert rejection.status_code == code
            assert "internal model path" not in rejection.text
        estimate.side_effect = None
        response = owner.post(URL, files=files).raise_for_status()
        assert response.headers["cache-control"] == "private, no-store"
        assert response.json() == estimate.return_value
        assert estimate.call_args.args[0].size == (160, 240)
        assert set(tmp_path.rglob("*")) == before
