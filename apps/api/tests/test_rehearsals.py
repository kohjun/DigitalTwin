"""End-to-end paired rehearsal admission, worker execution and pinned retrieval."""

import json
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from edt_api.main import create_app
from edt_api.rehearsals import CHECK_IN, SEEDS
from edt_api.settings import Settings
from edt_api.sim_models import SimulationBatch, SimulationRun
from edt_api.simulations import archived_input
from edt_worker.main import Worker
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from apps.api.tests.test_venues import ready_version
from apps.worker.tests.test_simulation_flow import add, new_layout, place

PATH = "/v1/studio/rehearsals"


@pytest.fixture
def project(workspace_database, tmp_path):
    url, _ = workspace_database
    settings = Settings(database_url=url, storage_dir=tmp_path)
    app = create_app(settings)
    worker = Worker(settings)
    try:
        with TestClient(app) as client:
            yield client, worker
    finally:
        worker.engine.dispose()
        app.state.engine.dispose()


def _designs(client, approved=True):
    _, version = ready_version(client)
    root = "/v1/venue-versions/" + version["id"]
    if approved:
        client.post(root + "/compile").raise_for_status()
        client.post(root + "/approve").raise_for_status()
    layouts = [
        client.post(root + "/design-layouts", json={"name": name}).raise_for_status().json()
        for name in ("기준안", "변경안")
    ]
    place(client, layouts[1]["id"], [add("prop", "divider", [4, 7.5], [1, 6])])
    return {"layouts": [{"layout_id": row["id"], "revision": i} for i, row in enumerate(layouts)],
            "participants": 6, "arrival_minutes": 1, "service_seconds": 10}


def _runs(client):
    with Session(client.app.state.engine) as db:
        return db.scalar(select(func.count()).select_from(SimulationRun))


def test_only_current_approved_same_space_candidates_can_start(project):
    client, _ = project
    draft = _designs(client, approved=False)
    blocked = client.post(PATH + "/preview", json=draft)
    assert blocked.status_code == 422 and "Standard" in blocked.text
    spec = _designs(client)
    first, second = spec["layouts"]
    for invalid in ([first], [first, first], [first] * 5):
        assert client.post(PATH + "/preview", json={**spec, "layouts": invalid}).status_code == 422
    mixed = {**spec, "layouts": [first, draft["layouts"][1]]}
    assert client.post(PATH + "/preview", json=mixed).status_code in (404, 422)
    assert client.post(PATH + "/preview", json={**spec, "servers": 0}).status_code == 422
    for value in (-1, 121, 2.5, True):
        assert client.post(PATH + "/preview", json={**spec, "event_minutes": value}).status_code == 422
    assert client.post(PATH + "/preview", json={**spec, "layouts": [second, {**first, "revision": 1}]}).status_code == 409
    assert _runs(client) == 0


@pytest.mark.slow
def test_full_event_tracks_seats_social_pairs_and_exit_through_worker(project):
    client, worker = project
    spec = _designs(client)
    left, right = spec["layouts"]
    chairs = []
    for i in range(4):
        command = add("prop", f"seat_{i}", [5 + i * 2, 3], [.5, .5])
        command["object"].update(height_m=.85, seat_count=1, model_preset="banquet_chair")
        chairs.append(command)
    place(client, left["layout_id"], chairs)
    left["revision"] = 1
    old = client.post(PATH + "/preview", json=spec).raise_for_status().json()
    assert "event_minutes" not in old["spec"]
    spec.update(event_minutes=2, room_id="sp_hall")
    preview = client.post(PATH + "/preview", json=spec).raise_for_status().json()
    assert preview["fingerprint"] != old["fingerprint"]
    payload = {"spec": spec, "fingerprint": preview["fingerprint"]}
    assert client.post(PATH, json={**payload, "spec": {**spec, "event_minutes": 1}}).status_code == 409
    client.post(PATH, json=payload).raise_for_status()
    for _ in range(6):
        assert worker.run_once()
    result = client.get(PATH, params={"layout_id": right["layout_id"]}).raise_for_status().json()
    assert result["status"] == "succeeded", [o["error"] for o in result["options"]]
    assert result["spec"]["event_minutes"] == 2
    for option, seats in zip(result["options"], (4, 0), strict=True):
        event = option["metrics"]["event"]
        assert event["seated"]["mean"] == seats
        assert event["standing"]["mean"] == 6 - seats
        assert event["circulated"]["mean"] > 0
        assert event["conversations"]["mean"] > 0
        assert event["exited"]["mean"] == 6 and option["metrics"]["exit_s"]["mean"] > 0
        with worker.sessions() as db:
            batch = db.get(SimulationBatch, UUID(option["batch_id"]))
            assert archived_input(batch, worker.storage).demand.itinerary.event_room_id == "sp_hall"
            run = db.get(SimulationRun, batch.representative_run_id)
            manifest = json.loads(worker.storage.path(f"{run.trajectory_uri}/manifest.json").read_bytes())
            timeline = manifest["event"]
            assert timeline["end_s"] - timeline["start_s"] == 120
            assert timeline["start_s"] < timeline["break_s"] < timeline["resume_s"] < timeline["end_s"]
            assert "seated" in manifest["state_names"] and timeline["intervals"]
            chats = timeline["chats"]
            assert len(chats) == timeline["conversations"]
            assert sum(c["seated"] for c in chats) == timeline["seated_conversations"]
            assert sum(len(c["members"]) >= 3 for c in chats) == timeline["group_conversations"]
            assert sum(a["state"] == "talking" for a in timeline["intervals"]) == sum(
                len(c["members"]) for c in chats if not c["seated"]
            )
            for key in ("seated_conversations", "group_conversations", "solo_walkers"):
                assert event[key]["mean"] >= 0
            assert event["solo_walkers"]["mean"] <= event["circulated"]["mean"]
    assert client.post(PATH, json=payload).json() == result
    assert _runs(client) == 6


def test_event_layouts_and_whole_study_quota(project, monkeypatch):
    client, _ = project
    event, first = new_layout(client)
    second = client.post(f"/v1/events/{event['id']}/layouts", json={"name": "다른 행사안"}).json()["id"]
    place(client, second, [add("booth", "expo", [3, 4])])
    spec = {"layouts": [{"layout_id": first, "revision": 0}, {"layout_id": second, "revision": 1}], "participants": 12}
    preview = client.post(PATH + "/preview", json=spec).raise_for_status().json()
    body = {"spec": preview["spec"], "fingerprint": preview["fingerprint"]}
    monkeypatch.setattr("edt_api.simulation_usage.team_limit", lambda db, lock=False: 5)
    response = client.post(PATH, json=body)
    assert response.status_code == 409 and "6회" in response.text
    assert _runs(client) == 0
    monkeypatch.setattr("edt_api.simulation_usage.team_limit", lambda db, lock=False: 6)
    client.post(PATH, json=body).raise_for_status()
    assert _runs(client) == 6
    client.post(PATH, json=body).raise_for_status()  # Already approved despite no remaining quota.
    assert _runs(client) == 6


@pytest.mark.slow
def test_preview_concurrent_approval_worker_and_reopen(project):
    client, worker = project
    spec = _designs(client)
    left, right = [pin["layout_id"] for pin in spec["layouts"]]
    original = client.get("/v1/layouts/" + left).json()
    assert original["event"] is None
    preview = client.post(PATH + "/preview", json=spec).raise_for_status().json()
    fingerprint = preview["fingerprint"]
    assert preview["status"] == "preview" and preview["estimated_runs"] == 6
    assert preview["seeds"] == SEEDS and preview["repeats"] == 3
    assert all(o["batch_id"] is None for o in preview["options"])
    assert client.get(PATH, params={"layout_id": left}).json() is None
    assert client.post(PATH, json={"spec": {**spec, "servers": 1}, "fingerprint": fingerprint}).status_code == 409
    assert _runs(client) == 0
    body = {"spec": preview["spec"], "fingerprint": fingerprint}
    with ThreadPoolExecutor(2) as pool:
        first, second = pool.map(lambda _: client.post(PATH, json=body).raise_for_status().json(), range(2))
    assert first == second and first["status"] == "queued"
    assert _runs(client) == 6
    assert client.get(PATH, params={"layout_id": str(uuid4()), "fingerprint": fingerprint}).json() is None
    assert client.get("/v1/layouts/" + left).json() == original
    with worker.sessions() as db:
        frozen = [archived_input(db.get(SimulationBatch, UUID(o["batch_id"])), worker.storage) for o in first["options"]]
        a, b = frozen
        assert a.demand == b.demand and a.seeds == b.seeds == SEEDS
        assert a.layout.objects[-1] == b.layout.objects[-1]
        assert a.layout.objects[-1].id == CHECK_IN and not a.layout.objects[-1].blocks_walking
        assert b.layout.objects[0].id == "divider"
    assert worker.run_once()
    running = client.get(PATH, params={"layout_id": left}).raise_for_status().json()
    assert running["status"] == "running" and not running["ranking"]
    for _ in range(5):
        assert worker.run_once()
    done = client.get(PATH, params={"layout_id": right, "fingerprint": fingerprint}).raise_for_status().json()
    assert done["status"] == "succeeded" and not done["stale"], done
    assert done["ranking"]["paired_seeds"] == 3
    assert all(o["completed"] == 3 and o["metrics"]["paths"] for o in done["options"])
    assert client.get(PATH, params={"layout_id": left}).json() == done
    assert client.post(PATH, json=body).json() == done
    assert _runs(client) == 6
    place(client, left, [add("prop", "later", [2, 3])])
    stale = client.get(PATH, params={"layout_id": right}).json()
    assert stale["stale"] and stale["ranking"] is None
    assert client.post(PATH, json=body).status_code == 409
