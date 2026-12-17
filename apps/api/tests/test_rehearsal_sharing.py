"""An issued comparison belongs to one frozen layout revision and one revocable link."""

import uuid

import pytest
from edt_api.settings import Settings
from edt_api.shared_designs import shared_filenames
from edt_worker.main import Worker
from fastapi.testclient import TestClient

from apps.worker.tests.test_simulation_flow import add, new_layout, place


def register(team, label):
    return team.post("/v1/account/register", json={
        "workspace_name": label, "email": f"{label}@example.test", "password": "rehearsal-sharing-tests",
    }).raise_for_status().json()["active"]


def test_still_render_is_an_opt_in_revision_pinned_snapshot(workspace_app, tmp_path):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest:
        workspace = register(team, "render-owners")
        layout = team.post("/v1/examples/roof-house/projects").raise_for_status().json()["layout_id"]
        shares = f"/v1/layouts/{layout}/shares"
        root = tmp_path / "workspaces" / workspace / "renders" / layout
        other = root / "1" / "result.jpg"
        other.parent.mkdir(parents=True)
        other.write_bytes(b"incorrect revision")
        request = {"revision": 0, "include_render": True}
        assert team.post(shares, json=request).status_code == 409
        pin = {"layout_id": layout, "revision": 0}
        assert team.post(shares, json={**request, "alternative": pin}).status_code == 422
        image = root / "0" / "result.jpg"
        image.parent.mkdir(parents=True)
        image.write_bytes(b"frozen rendering")
        plain = team.post(shares, json={"revision": 0}).raise_for_status().json()
        assert not plain.get("has_render")
        assert guest.get(f"/v1/shared/{plain['token']}/render.jpg").status_code == 404
        issued = team.post(shares, json=request).raise_for_status().json()
        assert issued["has_render"]
        assert sum(bool(row.get("has_render")) for row in team.get(shares).json()) == 1
        image.write_bytes(b"later rendering")
        url = f"/v1/shared/{issued['token']}"
        snapshot = guest.get(url).raise_for_status().json()
        assert snapshot["has_render"] and "render.jpg" in shared_filenames(snapshot)
        result = guest.get(url + "/render.jpg").raise_for_status()
        assert result.content == b"frozen rendering" and result.headers["content-type"] == "image/jpeg"
        assert "no-store" in result.headers["cache-control"]
        assert guest.get(url + "/assets/render.jpg").status_code == 404
        assert guest.get(url + "/panorama.jpg").status_code == 404
        assert team.delete(shares + "/" + issued["id"]).status_code == 204
        assert guest.get(url + "/render.jpg").status_code == 404


def save_drafts(team):
    sketch = {"place": {"name": "북토크 행사장", "category": "cafe", "width_m": 10, "depth_m": 8}}
    plans = team.post("/v1/places/event-plans", json={
        "sketch": sketch, "brief": {"purpose": "lecture", "attendees": 20, "seats": 16, "aisle_m": 1.2},
    }).raise_for_status().json()["proposals"]
    choices = [{"key": str(uuid.uuid4()), "title": p["title"],
                "sketch": {k: p["preview"][k] for k in ("place", "reconstruction_id")}} for p in plans[:2]]
    save = "/v1/studio/place-conversations"
    receipt = team.post(save, json={
        "request_id": str(uuid.uuid4()), "expected_version": 0, "selected": choices[0]["key"], "choices": choices,
        "messages": [{"role": "user", "text": "비공개 대화 https://naver.me/private-map-code"}],
    }).raise_for_status().json()
    drafts = team.get(f"{save}/{receipt['venue_id']}").raise_for_status().json()["choices"]
    return [{k: row[k] for k in ("layout_id", "revision")} for row in drafts]


def test_draft_review_is_recomputed_filtered_frozen_and_revocable(workspace_app, tmp_path):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest, TestClient(app) as other:
        workspace = register(team, "draft-owners")
        register(other, "draft-other")
        pins = save_drafts(team)
        spec = {"pins": pins, "participants": 20, "seat_target": 16, "aisle_m": 1.2, "budget_krw": 123456789}
        checked = team.post("/v1/studio/rehearsals/access", json=spec).raise_for_status().json()
        fingerprint = checked["fingerprint"]
        base = f"/v1/layouts/{pins[1]['layout_id']}"
        shares = base + "/shares"
        review = {"spec": spec, "fingerprint": fingerprint}
        request = {"revision": pins[1]["revision"], "draft_review": review}
        assert other.post(shares, json=request).status_code == 404
        for payload, status in (
            ({"draft_review": {**review, "rows": []}}, 422),
            ({"rehearsal": {"fingerprint": fingerprint}}, 422),
            ({"additional_layouts": pins[:1]}, 422),
            ({"draft_review": {**review, "spec": {**spec, "participants": 21}}}, 409),
            ({"draft_review": {**review, "fingerprint": "f" * 64}}, 409),
        ):
            assert team.post(shares, json={**request, **payload}).status_code == status
        assert not list(tmp_path.glob("workspaces/*/shares/*"))
        plain = team.post(shares, json={"revision": pins[1]["revision"]}).raise_for_status().json()
        assert "draft_review" not in guest.get(f"/v1/shared/{plain['token']}").json()
        issued = team.post(shares, json=request).raise_for_status().json()
        assert issued["has_rehearsal"] and not plain.get("has_rehearsal")
        assert sum(bool(row.get("has_rehearsal")) for row in team.get(shares).json()) == 1
        url = f"/v1/shared/{issued['token']}"
        result = guest.get(url).raise_for_status()
        assert "no-store" in result.headers["cache-control"]
        frozen = result.json()
        assert frozen["draft_review"] == {**checked, "selected_index": 1}
        assert "rehearsal" not in frozen
        for private in (workspace, *[p["layout_id"] for p in pins], "비공개 대화", "naver.me", "123456789"):
            assert private not in result.text
        assert frozen["layout"]["objects"] and frozen["walkthrough"] and frozen["floor"]
        guest.get(url + "/installation.dxf").raise_for_status()
        guest.get(url + "/assets/room.glb").raise_for_status()
        chair = next(o for o in frozen["layout"]["objects"] if o.get("seat_count") == 1)
        team.post(base + "/commands", json={
            "base_revision": request["revision"], "commands": [{"op": "delete_object", "id": chair["id"]}],
        }).raise_for_status()
        assert team.post(shares, json=request).status_code == 409
        assert team.post(shares, json={**request, "revision": request["revision"] + 1}).status_code == 409
        assert guest.get(url).json() == frozen
        assert other.delete(shares + "/" + issued["id"]).status_code == 404
        assert team.delete(shares + "/" + issued["id"]).status_code == 204
        assert guest.get(url).status_code == 404


@pytest.mark.parametrize("event_minutes", [0, 2])
def test_numeric_report_uses_the_completed_workspace_study_only(workspace_app, workspace_database, tmp_path, event_minutes):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest:
        workspace = register(team, "numeric-owners")
        event, first = new_layout(team)
        second = team.post(f"/v1/events/{event['id']}/layouts", json={"name": "대안"}).raise_for_status().json()["id"]
        place(team, second, [add("booth", "booth", [8, 4])])
        layouts = [{"layout_id": first, "revision": 0}, {"layout_id": second, "revision": 1}]
        spec = {"layouts": layouts, "participants": 6, "arrival_minutes": 1, "service_seconds": 5,
                "budget_krw": 123456789, "event_minutes": event_minutes}
        path = "/v1/studio/rehearsals"
        fingerprint = team.post(path + "/preview", json=spec).raise_for_status().json()["fingerprint"]
        pin = {"fingerprint": fingerprint}
        shares = f"/v1/layouts/{second}/shares"
        request = {"revision": 1, "rehearsal": pin}
        assert team.post(shares, json=request).status_code == 409
        assert team.post(shares, json={**request, "rehearsal": {**pin, "options": []}}).status_code == 422
        team.post(path, json={**pin, "spec": spec}).raise_for_status()
        assert team.post(shares, json=request).status_code == 409
        worker = Worker(Settings(database_url=workspace_database[0], storage_dir=tmp_path, workspace_required=True))
        try:
            for _ in range(6):
                assert worker.run_once()
            assert not worker.run_once()
        finally:
            worker.engine.dispose()
        study = team.get(path, params={"layout_id": first, **pin}).raise_for_status().json()
        assert study["status"] == "succeeded" and not study["stale"]
        assert team.post(shares, json={**request, "revision": 0}).status_code == 409
        assert team.post(shares, json={**request, "rehearsal": {"fingerprint": "0" * 64}}).status_code == 409
        renders = tmp_path / "workspaces" / workspace / "renders" / second / "1"
        (renders / "panorama").mkdir(parents=True)
        (renders / "result.jpg").write_bytes(b"selected rendering")
        (renders / "panorama" / "result.jpg").write_bytes(b"selected panorama")
        request.update(include_render=True, include_panorama=True)
        issued = team.post(shares, json=request).raise_for_status().json()
        assert issued["has_rehearsal"] and issued["has_render"] and issued["has_panorama"]
        url = f"/v1/shared/{issued['token']}"
        result = guest.get(url).raise_for_status()
        snapshot = result.json()
        report = snapshot["rehearsal"]
        assert guest.get(url + "/render.jpg").content == b"selected rendering"
        assert guest.get(url + "/panorama.jpg").content == b"selected panorama"
        assert snapshot["revision"] == 1 and report["selected_index"] == 1
        assert report["spec"]["participants"] == 6 and report["paired_seeds"] == report["repeats"] == 3
        assert report["spec"].get("event_minutes", 0) == event_minutes
        if event_minutes:
            assert all(option["metrics"]["event"]["exited"]["mean"] == 6 for option in report["options"])
        assert report["spec"]["route_to"] is None and "room_id" not in report["spec"]
        winner = study["ranking"]["recommended_id"]
        assert report["recommended_index"] == ([first, second].index(winner) if winner else None)
        for option, original in zip(report["options"], study["options"], strict=True):
            assert option["plan"] == original["plan"] and option["metrics"] == original["metrics"]
            assert option["metrics"]["paths"] and "cost" not in option and "batch_id" not in option
            assert original["batch_id"] not in result.text
        for private in (workspace, event["id"], first, second, fingerprint, "budget_krw", "123456789", "예상 비용"):
            assert private not in result.text
        place(team, first, [add("booth", "booth", [8, 4])])
        assert team.post(shares, json=request).status_code == 409
        assert guest.get(url).json() == snapshot
        assert team.delete(shares + "/" + issued["id"]).status_code == 204
        assert guest.get(url).status_code == 404
