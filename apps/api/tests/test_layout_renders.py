import json
import struct
import subprocess
import time
from pathlib import Path
from threading import Event
from types import SimpleNamespace

import pytest
from edt_api import layout_renders as renders
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image


def wait_for(client, url, state):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        result = client.get(url).raise_for_status().json()
        if result["status"] == state:
            return result
        if result["status"] != "running":
            pytest.fail(str(result))
        time.sleep(0.05)
    pytest.fail(f"Timed out waiting for {state}")


def test_private_render_uses_frozen_revision_and_publishes_only_complete_images(workspace_app, monkeypatch):
    app, _ = workspace_app
    started, release = Event(), Event()
    snapshots = []

    def fake_render(binary, directory):
        scene = json.loads((directory / "scene.json").read_text(encoding="utf-8"))
        assert scene["walk"]["bounds"] and scene["catalog"]
        assert len(scene["geometry"]["floors"]) == 1
        assert scene["geometry"]["floors"][0]["spaces"]
        renders.check_embedded_model(directory / "room.glb")
        for prop in scene["catalog"]:
            assert prop["glb"].startswith("prop-") and (directory / prop["glb"]).is_file()
        snapshots.append(scene)
        started.set()
        assert release.wait(timeout=30)
        Image.new("RGB", (12, 6 if "panorama" in scene else 9), "green").save(directory / "result.jpg")

    monkeypatch.setattr(renders, "run_blender", fake_render)
    monkeypatch.setattr(renders, "blender_path", lambda: None)
    with TestClient(app) as owner, TestClient(app) as other:
        for client, account in ((owner, "owner"), (other, "other")):
            client.post("/v1/account/register", json={
                "workspace_name": account, "email": account + "@example.test", "password": "test-render-only",
            }).raise_for_status()
        layout = owner.post("/v1/examples/hall-terrace/projects").raise_for_status().json()["layout_id"]
        base = f"/v1/layouts/{layout}"
        first = base + "/revisions/0/render"
        second = base + "/revisions/1/render"
        assert owner.get(first).json()["status"] == "unavailable"
        assert owner.post(first).json()["status"] == "unavailable"
        assert owner.get(second).status_code == 404
        assert other.get(first).status_code == 404
        assert other.post(first).status_code == 404
        style = {"wall_color": "#F6EFE4", "floor_color": "#aaaaaa", "floor_finish": "concrete",
                 "light": "day", "exposure": 1, "contrast": 1, "saturation": 1}
        owner.post(base + "/commands", json={
            "base_revision": 0, "commands": [{"op": "set_appearance", "appearance": style}],
        }).raise_for_status()
        monkeypatch.setattr(renders, "blender_path", lambda: Path("blender"))
        assert owner.get(first).json()["status"] == "idle"
        try:
            assert owner.post(first).json()["status"] == "running"
            assert started.wait(timeout=10)
            assert owner.get(first).json()["status"] == "running"
            assert owner.post(first).json()["status"] == "running"
            assert owner.post(second).status_code == 409
            assert owner.get(first + "/image").status_code == 404
        finally:
            release.set()
        wait_for(owner, first, "ready")
        assert owner.post(first).json()["status"] == "ready"
        assert len(snapshots) == 1 and "appearance" not in snapshots[0]["layout"]
        image = owner.get(first + "/image").raise_for_status()
        assert image.headers["content-type"] == "image/jpeg"
        assert image.headers["cache-control"] == "private, no-store"
        assert image.content.startswith(b"\xff\xd8")
        assert other.get(first + "/image").status_code == 404
        panorama = first + "?panorama=true"
        pano_image = first + "/image?panorama=true"
        assert owner.get(panorama).json()["status"] == "idle"
        assert owner.get(pano_image).status_code == 404
        assert owner.post(panorama).json()["status"] == "running"
        wait_for(owner, panorama, "ready")
        assert owner.get(pano_image).raise_for_status().content != image.content
        assert owner.get(first + "/image").content == image.content
        assert other.get(pano_image).status_code == 404
        assert owner.post(panorama).json()["status"] == "ready"
        assert len(snapshots) == 2 and "panorama" not in snapshots[0]
        scene = snapshots[1]
        stop = (scene["layout"].get("tour") or [scene["walk"]["spawn"]])[0]
        assert scene["panorama"]["pos"] == stop["pos"]
        assert scene["panorama"]["heading_deg"] == stop["heading_deg"]
        token = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()["token"]
        other.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
        assert other.get(first + "/image").content == image.content
        assert other.post(second).status_code == 403

        def timeout(binary, directory):
            (directory / "result.jpg").write_bytes(b"incomplete")
            raise subprocess.TimeoutExpired("blender", 600)

        monkeypatch.setattr(renders, "run_blender", timeout)
        assert owner.post(second).json()["status"] == "running"
        assert "제한 시간" in wait_for(owner, second, "failed")["detail"]
        assert owner.get(second + "/image").status_code == 404
        monkeypatch.setattr(renders, "run_blender", fake_render)
        assert owner.post(second).json()["status"] == "running"
        wait_for(owner, second, "ready")
        assert snapshots[2]["layout"]["appearance"] == style


def test_panorama_stops_are_scoped_to_each_saved_tour(workspace_app, tmp_path, monkeypatch):
    app, _ = workspace_app
    cameras = []

    def fake_render(binary, directory):
        scene = json.loads((directory / "scene.json").read_text(encoding="utf-8"))
        cameras.append(scene["panorama"])
        Image.new("RGB", (24, 12), "blue" if len(cameras) == 1 else "red").save(directory / "result.jpg")

    monkeypatch.setattr(renders, "run_blender", fake_render)
    monkeypatch.setattr(renders, "blender_path", lambda: Path("blender"))
    with TestClient(app) as owner, TestClient(app) as other:
        for client, name in ((owner, "tour"), (other, "outside")):
            client.post("/v1/account/register", json={
                "workspace_name": name, "email": name + "@example.test", "password": "test-render-only",
            }).raise_for_status()
        workspace = owner.get("/v1/account").raise_for_status().json()["active"]
        layout = owner.post("/v1/examples/hall-terrace/projects").raise_for_status().json()["layout_id"]
        base = f"/v1/layouts/{layout}"
        url = base + "/revisions/0/render"
        point = "?panorama=true&stop=1"
        stops = owner.get(base).raise_for_status().json()["layout"]["doc"]["tour"]
        assert other.get(url + point).status_code == 404
        assert other.post(url + point).status_code == 404
        assert owner.get(base + "/revisions/1/render" + point).status_code == 404
        for invalid in ("?stop=1", "?panorama=true&stop=-1", "?panorama=true&stop=2", "?panorama=true&stop=1.5"):
            assert owner.get(url + invalid).status_code == 422
            assert owner.post(url + invalid).status_code == 422
            assert owner.get(url + "/image" + invalid).status_code == 422
        owner.post(base + "/commands", json={
            "base_revision": 0, "commands": [{"op": "set_tour", "stops": []}],
        }).raise_for_status()
        assert owner.get(base + "/revisions/1/render" + point).status_code == 422
        assert owner.get(base + "/revisions/1/render?panorama=true&stop=0").json()["status"] == "idle"
        assert owner.post(url + point).json()["status"] == "running"
        wait_for(owner, url + point, "ready")
        assert cameras[0] == {"pos": stops[1]["pos"], "heading_deg": stops[1]["heading_deg"],
                              "pitch_deg": 0, "level_m": 0.0}
        assert owner.get(url + "?panorama=true").json()["status"] == "idle"
        assert owner.get(url + "/image?panorama=true").status_code == 404
        assert owner.post(url + "?panorama=true").json()["status"] == "running"
        wait_for(owner, url + "?panorama=true&stop=0", "ready")
        assert cameras[1]["pos"] == stops[0]["pos"]
        folder = tmp_path / "workspaces" / workspace / "renders" / layout / "0"
        first = owner.get(url + "/image?panorama=true&stop=0").raise_for_status().content
        second = owner.get(url + "/image" + point).raise_for_status().content
        assert first == (folder / "panorama/result.jpg").read_bytes()
        assert second == (folder / "point-1/panorama/result.jpg").read_bytes()
        assert first != second
        assert owner.post(url + point).json()["status"] == "ready"
        assert len(cameras) == 2
        assert other.get(url + "/image" + point).status_code == 404


def test_legacy_render_survives_failed_refresh_and_is_upgraded_once(workspace_app, tmp_path, monkeypatch):
    app, _ = workspace_app
    started, release = Event(), Event()
    attempts = []

    def refresh(binary, directory):
        attempts.append(directory)
        started.set()
        assert release.wait(timeout=20)
        if len(attempts) == 1:
            raise subprocess.TimeoutExpired("blender", 600)
        Image.new("RGB", (24, 12), "blue").save(directory / "result.jpg")

    monkeypatch.setattr(renders, "run_blender", refresh)
    monkeypatch.setattr(renders, "blender_path", lambda: Path("blender"))
    with TestClient(app) as owner:
        owner.post("/v1/account/register", json={
            "workspace_name": "legacy", "email": "legacy@example.test", "password": "test-render-only",
        }).raise_for_status()
        workspace = owner.get("/v1/account").raise_for_status().json()["active"]
        layout = owner.post("/v1/examples/hall-terrace/projects").raise_for_status().json()["layout_id"]
        url = f"/v1/layouts/{layout}/revisions/0/render"
        pano = url + "?panorama=true"
        image = url + "/image?panorama=true"
        folder = tmp_path / "workspaces" / workspace / "renders" / layout / "0" / "panorama"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "job.lock").touch()
        Image.new("RGB", (12, 6), "red").save(folder / "result.jpg")
        old = (folder / "result.jpg").read_bytes()
        assert wait_for(owner, pano, "ready")["legacy"] is True
        try:
            assert owner.post(pano).json()["status"] == "running"
            assert started.wait(timeout=10)
            assert wait_for(owner, pano, "running")["legacy"] is True
            assert owner.get(image).raise_for_status().content == old
            assert owner.post(pano).json()["status"] == "running"
        finally:
            release.set()
        assert wait_for(owner, pano, "failed")["legacy"] is True
        assert owner.get(image).raise_for_status().content == old
        assert owner.post(pano).json()["status"] == "running"
        assert wait_for(owner, pano, "ready")["legacy"] is False
        assert owner.get(image).raise_for_status().content != old
        assert owner.post(pano).json()["status"] == "ready"
        assert owner.get(url).json()["status"] == "idle"
        assert len(attempts) == 2


def test_panorama_uses_recorded_direction_and_avoids_blocked_camera():
    area = SimpleNamespace(outer=[(0, 0), (6, 0), (6, 6), (0, 6)],
                           holes=[[(2, 2), (3, 2), (3, 3), (2, 3)]])
    spawn = SimpleNamespace(pos=(1, 1), heading_deg=50)
    walk = SimpleNamespace(spawn=spawn, polygons=[area], walk_levels=[])
    layout = SimpleNamespace(tour=[])
    assert renders.panorama_pose(layout, walk)["pos"] == spawn.pos
    for index in (-1, 1):
        with pytest.raises(HTTPException) as exc:
            renders.panorama_pose(layout, walk, index)
        assert exc.value.status_code == 422
    layout.tour = [SimpleNamespace(pos=(4, 4), heading_deg=-73, pitch_deg=-12)]
    assert renders.panorama_pose(layout, walk) == {
        "pos": (4, 4), "heading_deg": -73, "pitch_deg": 0, "level_m": 0.0,
    }
    layout.tour.append(SimpleNamespace(pos=(2.5, 2.5), heading_deg=0))
    with pytest.raises(HTTPException) as exc:
        renders.panorama_pose(layout, walk, 1)
    assert exc.value.status_code == 422


@pytest.mark.parametrize("group,uri", [("buffers", "../external.bin"), ("images", "https://example.test/floor.png")])
def test_external_model_data_cannot_reach_blender(tmp_path, group, uri):
    model = tmp_path / "prop.glb"
    payload = json.dumps({group: [{"uri": uri}]}).encode()
    model.write_bytes(struct.pack("<4sIII4s", b"glTF", 2, len(payload) + 20, len(payload), b"JSON") + payload)
    with pytest.raises(HTTPException) as exc:
        renders.check_embedded_model(model)
    assert exc.value.status_code == 422


def test_interrupted_jobs_never_remain_running_after_restart(tmp_path):
    (tmp_path / "job.lock").touch()
    assert renders.status(tmp_path).status == "failed"
