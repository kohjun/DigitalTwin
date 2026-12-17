"""행사에서 실행, 워커 처리, 재생 파일까지의 흐름. 로컬 PostgreSQL의 별도 시험 DB를 사용합니다."""

import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from importlib.metadata import version
from pathlib import Path

import pytest
from edt_api.main import create_app
from edt_api.settings import Settings
from edt_api.sim_models import SimulationBatch, SimulationRun
from edt_api.simulation_usage import KST, month_window
from edt_api.workspaces import scoped_engine
from edt_domain.simulation_input import ENGINE_VERSION, EngineSettings
from edt_sim.engine import EngineConfig
from edt_worker.main import Worker
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

ROOT = Path(__file__).parents[3]
SAMPLE = json.loads((ROOT / "fixtures" / "venues" / "sample_hall" / "venue.json").read_text(encoding="utf-8"))
STANDARD = {
    "space/sp_hall/edge/0": 20.0,
    "space/sp_hall/edge/1": 15.0,
    "space/sp_hall/ceiling": 5.0,
    "space/sp_lobby/ceiling": 2.7,
    "opening/op_street/width": 2.0,
    "opening/op_main/width": 2.0,
    "opening/op_exit_e/width": 2.0,
    "span/1,6,1,9": 3.0,
}
BASIC = {k: v for k, v in STANDARD.items() if "edge" in k}
# 입장 30분과 체류 시간이 짧게 끝나도록 작은 행사로 시험합니다.
EVENT = {"name": "시험", "event_type": "festival", "event_date": "2026-12-20", "starts_at": "14:00", "ends_at": "15:00", "expected_participants": 12}


@pytest.fixture(scope="module")
def settings(database_url, tmp_path_factory):
    return Settings(database_url=database_url, storage_dir=tmp_path_factory.mktemp("storage"))


@pytest.fixture(scope="module")
def client(settings):
    app = create_app(settings)
    with TestClient(app) as test_client:
        yield test_client
    app.state.engine.dispose()


@pytest.fixture(scope="module")
def worker(settings):
    instance = Worker(settings)
    yield instance
    instance.engine.dispose()


def new_layout(client, measures=None, participants=12, geometry=None, event_type="festival"):
    venue = client.post("/v1/venues", json={"name": "홀", "venue_type": "hall"}).json()
    version_id = venue["versions"][0]["id"]
    editor = {"confirmations": {"fixtures_reviewed": True}}
    body = {"revision": 0, "geometry": geometry or SAMPLE, "editor": editor}
    assert client.put(f"/v1/venue-versions/{version_id}/geometry", json=body).status_code == 200
    body = {"measurements": [{"target_ref": k, "measured_m": v} for k, v in (measures or STANDARD).items()]}
    assert client.put(f"/v1/venue-versions/{version_id}/measurements", json=body).status_code == 200
    client.post(f"/v1/venue-versions/{version_id}/compile")
    assert client.post(f"/v1/venue-versions/{version_id}/approve").status_code == 200
    event = client.post("/v1/events", json={**EVENT, "event_type": event_type, "expected_participants": participants, "venue_version_id": version_id}).json()
    return event, event["layouts"][0]["id"]


def add(kind, object_id, center, size=(3, 2)):
    return {
        "op": "add_object",
        "object": {
            "id": object_id,
            "type": kind,
            "label": object_id,
            "footprint": {"shape": "rect", "center": center, "size": size, "rotation_deg": 0},
            "height_m": 2.0,
        },
    }


def place(client, layout_id, commands):
    response = client.post(f"/v1/layouts/{layout_id}/commands", json={"base_revision": 0, "commands": commands})
    assert response.status_code == 200, response.text


def new_rooftop_event(client, surveyed=False):
    venue = client.post("/v1/venues", json={"name": "옥상 행사장", "venue_type": "hall"}).json()
    version_id = venue["versions"][0]["id"]
    url = f"/v1/venue-versions/{version_id}"
    editor = {"confirmations": {"fixtures_reviewed": True}}
    ground = client.put(url + "/geometry", json={"revision": 0, "geometry": SAMPLE, "editor": editor})
    ground.raise_for_status()
    created = client.post(url + "/floors", json={"revision": ground.json()["revision"], "name": "옥상", "elevation_m": 3.6})
    created.raise_for_status()
    roof = created.json()["geometry"]["floors"][0]
    upper = json.loads(json.dumps(SAMPLE))
    floor = upper["floors"][0]
    floor.update(id=roof["id"], name=roof["name"], elevation_m=roof["elevation_m"])
    # 지상층은 x=20m에서 끝난다. 부스와 그곳을 방문한 보행자의 좌표로 실행 층을 판별한다.
    floor["spaces"][0]["boundary"] = [[0, 0], [30, 0], [30, 15], [0, 15]]
    floor["floor_zones"] = [*floor.get("floor_zones", []), {
        "id": "east_ramp", "kind": "부스 경사로", "boundary": [[22, 4], [28, 4], [28, 11], [22, 11]],
        "level_m": 0, "slope": {"heading_deg": 0, "end_level_m": .6}, "walkable": True, "source": "drawing",
    }]
    query = {"floor_id": roof["id"]}
    if surveyed:
        ramp = floor["floor_zones"][-1]
        ramp.pop("slope")
        ramp["survey"] = {"points": [[22,4,0],[28,4,.1],[28,11,.2],[22,11,0],[26,7,.85]],
                          "faces": [[0,1,4],[1,2,4],[2,3,4],[3,0,4]]}
    client.put(url + "/geometry", params=query, json={"revision": created.json()["revision"],
               "geometry": upper, "editor": editor}).raise_for_status()
    for scope, lengths in [({}, STANDARD), (query, {**STANDARD, "space/sp_hall/edge/0": 30.0})]:
        measurements = [{"target_ref": key, "measured_m": value} for key, value in lengths.items()]
        client.put(url + "/measurements", params=scope, json={"measurements": measurements}).raise_for_status()
        assert client.post(url + "/compile", params=scope).json()["artifacts"]
    client.post(url + "/approve").raise_for_status()
    design_id = client.post(url + "/studio", params=query).json()["layout_id"]
    place(client, design_id, [add("booth", "roof_booth", [26, 7])])
    event = client.post("/v1/events", json={**EVENT, "expected_participants": 3, "venue_version_id": version_id,
                                         "design_layout_id": design_id, "design_revision": 1})
    event.raise_for_status()
    event_data = event.json()
    demand_url = f"/v1/events/{event_data['id']}/demand"
    demand = client.get(demand_url).json()["doc"]
    demand["itinerary"] = {"prefix": ["roof_booth"], "free_visit": False}
    client.put(demand_url, json=demand).raise_for_status()
    return event_data, roof["id"]


@pytest.mark.parametrize("surveyed", [False, True])
def test_rooftop_event_keeps_its_floor_in_alternatives_and_worker_playback(client, worker, surveyed):
    event, floor_id = new_rooftop_event(client, surveyed)
    layout_id = event["layouts"][0]["id"]
    empty = client.post(f"/v1/events/{event['id']}/layouts", json={"name": "빈 대안"})
    empty.raise_for_status()
    alternative = client.get("/v1/layouts/" + empty.json()["id"]).json()
    assert alternative["layout"]["doc"]["floor_id"] == floor_id
    assert alternative["layout"]["doc"]["objects"] == []
    assert alternative["venue_geometry"]["floors"][0]["elevation_m"] == 3.6
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1})
    batch.raise_for_status()
    assert worker.run_once()
    result = client.get("/v1/simulation-batches/" + batch.json()["id"]).json()
    assert result["status"] == "succeeded", result
    run = result["runs"][0]
    manifest = client.get(f"/v1/simulation-runs/{run['id']}/playback/manifest.json").json()
    assert manifest["n_agents"] == 3
    assert manifest["scene"]["bounds"][2] > 29
    ramp = next(zone for zone in manifest["scene"]["floor_levels"] if zone["id"] == "east_ramp")
    if surveyed:
        assert ramp["survey"]["points"][-1] == [26,7,.85]
        assert len(ramp["survey"]["faces"]) == 4
    else:
        assert ramp["slope"] == {"heading_deg": 0, "end_level_m": .6}
    booth = next(item for item in manifest["scene"]["objects"] if item["id"] == "roof_booth")
    assert booth["base_m"] == pytest.approx(.85 if surveyed else .55)
    assert run["metrics"]["stations"]["roof_booth"]["served"] == 3


def test_engine_settings_match_the_installed_engine():
    assert version("jupedsim") == ENGINE_VERSION
    settings, config = EngineSettings(), EngineConfig()
    assert (settings.model, settings.dt_s, settings.time_gap_s, settings.radius_m) == (config.model, config.dt_s, config.time_gap_s, config.radius_m)


def test_demand_defaults_until_saved(client):
    event, _ = new_layout(client)
    loaded = client.get(f"/v1/events/{event['id']}/demand").json()
    assert loaded["is_default"] is True
    assert sum(b["count"] for b in loaded["doc"]["arrival"]["bins"]) == 12
    assert client.put(f"/v1/events/{event['id']}/demand", json=loaded["doc"]).json()["is_default"] is False
    assert client.get(f"/v1/events/{event['id']}/demand").json()["is_default"] is False


def test_invalid_demand_is_rejected(client):
    event, _ = new_layout(client)
    doc = client.get(f"/v1/events/{event['id']}/demand").json()["doc"]
    doc["total_participants"] = 999
    assert client.put(f"/v1/events/{event['id']}/demand", json=doc).status_code == 422


def test_basic_tier_cannot_run(client):
    _, layout_id = new_layout(client, measures=BASIC)
    place(client, layout_id, [add("booth", "a", [8, 4])])
    response = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1})
    assert response.status_code == 422
    assert "Standard" in response.json()["detail"]


def test_layout_with_errors_cannot_run(client):
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4]), add("booth", "b", [9, 4])])
    assert client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1}).status_code == 422


def test_empty_layout_cannot_run(client):
    _, layout_id = new_layout(client)
    assert client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1}).status_code == 422


def test_workspace_worker_serves_the_result_only_to_its_organization(settings):
    private = replace(settings, workspace_required=True)
    app = create_app(private)
    worker = Worker(private)
    try:
        with TestClient(app) as owner, TestClient(app) as other:
            for client, name in [(owner, "hotel"), (other, "gym")]:
                account = client.post("/v1/account/register", json={"workspace_name": name,
                    "email": f"{name}@example.test", "password": "workspace-test-only"})
                assert account.status_code == 201, account.text
            _, layout = new_layout(owner)
            place(owner, layout, [add("reception", "r", [5, 8.5], (2.4, .7)), add("booth", "a", [8, 4])])
            queued = owner.post("/v1/simulation-batches", json={"layout_id": layout, "run_count": 1})
            assert queued.is_success, queued.text
            batch = "/v1/simulation-batches/" + queued.json()["id"]
            assert other.get(batch).status_code == 404
            assert worker.run_once()
            output = owner.get(batch).json()
            assert output["status"] == "succeeded", output
            playback = "/v1/simulation-runs/" + output["runs"][0]["id"] + "/playback/"
            manifest = owner.get(playback + "manifest.json").json()
            assert manifest["n_agents"] == 12
            chunk = playback + manifest["chunks"][0]
            assert owner.get(chunk).is_success and other.get(chunk).status_code == 404
            assert not worker.run_once()
    finally:
        worker.engine.dispose()
        app.state.engine.dispose()


def test_monthly_allowance_calendar():
    boundary = datetime(2026, 12, 31, 15, tzinfo=UTC)
    december = datetime(2026, 12, 1, tzinfo=KST)
    january = datetime(2027, 1, 1, tzinfo=KST)
    assert month_window(boundary - timedelta(microseconds=1)) == (december, january)
    assert month_window(boundary, previous=True) == (december, january)
    assert month_window(boundary) == (january, datetime(2027, 2, 1, tzinfo=KST))


def test_workspace_monthly_allowance_is_atomic_and_counts_each_logical_run_once(settings, monkeypatch):
    import edt_worker.main as worker_main

    private = replace(settings, workspace_required=True, workspace_monthly_run_limit=4)
    app = create_app(private)
    worker = Worker(private)
    usage_url = "/v1/workspace/simulation-usage"
    try:
        with TestClient(app) as owner, TestClient(app) as guest:
            assert guest.get(usage_url).status_code == 401
            for team, name in ((owner, "allowance"), (guest, "separate")):
                team.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                          "password": "monthly-quota-test"}).raise_for_status()
            workspace = owner.get(usage_url).json()["workspace_id"]
            endpoint = f"/v1/account/workspaces/{workspace}/simulation-budget"
            def budget(client, old, new):
                return client.put(endpoint, json={"previous_runs": old, "limit_runs": new})
            assert budget(guest, None, 1).status_code == 403
            assert budget(owner, None, 5).status_code == 422
            budget(owner, None, 3).raise_for_status()
            assert budget(owner, None, 2).status_code == 409
            layouts = []
            for _ in range(2):
                _, layout = new_layout(owner, participants=3)
                place(owner, layout, [add("booth", "booth", [8, 4])])
                layouts.append(layout)

            def enqueue(layout):
                with TestClient(app, cookies=owner.cookies) as sender:
                    return sender.post("/v1/simulation-batches", json={"layout_id": layout, "run_count": 3})

            with ThreadPoolExecutor(max_workers=2) as pool:
                submissions = list(pool.map(enqueue, layouts))
            assert sorted(r.status_code for r in submissions) == [201, 409]
            accepted = next(i for i, response in enumerate(submissions) if response.is_success)
            first = submissions[accepted].json()
            assert "0회" in submissions[1 - accepted].json()["detail"]
            assert owner.get(f"/v1/layouts/{layouts[1 - accepted]}/simulation-batches").json() == []
            assert enqueue(layouts[accepted]).json()["id"] == first["id"]
            assert owner.get(usage_url).json()["reserved"] == 3
            assert guest.get(usage_url).json()["remaining"] == 4

            # One worker retry, one completed run and two skipped runs release exactly two slots.
            real_simulate = worker_main.simulate
            def retry_once(*args, **kwargs):
                monkeypatch.setattr(worker_main, "simulate", real_simulate)
                raise OSError("temporary worker failure for quota test")
            monkeypatch.setattr(worker_main, "simulate", retry_once)
            monkeypatch.setattr(worker_main, "can_stop_early", lambda results: len(results) >= 1)
            assert worker.run_once()
            assert owner.get(usage_url).json()["reserved"] == 3
            assert worker.run_once()
            used = owner.get(usage_url).json()
            assert (used["completed"], used["reserved"], used["skipped"], used["remaining"]) == (1, 0, 2, 2)
            assert used["completed_wall_seconds"] > 0
            assert max(r["attempts"] for r in owner.get("/v1/simulation-batches/" + first["id"]).json()["runs"]) == 2
            budget(owner, 3, 0).raise_for_status()
            assert enqueue(layouts[accepted]).json()["reused"]

            with Session(scoped_engine(app.state.engine, uuid.UUID(workspace))) as db:
                db.get(SimulationBatch, uuid.UUID(first["id"])).created_at = month_window(datetime.now(UTC))[0] - timedelta(seconds=1)
                db.commit()
            prior = owner.get(usage_url, params={"previous_month": True}).json()
            assert (prior["completed"], prior["skipped"], prior["limit"]) == (1, 2, None)
            assert owner.get(usage_url).json()["completed"] == 0
            budget(owner, 0, None).raise_for_status()
            with ThreadPoolExecutor(max_workers=2) as pool:
                duplicates = list(pool.map(enqueue, [layouts[1 - accepted]] * 2))
            assert all(response.is_success for response in duplicates)
            assert sorted(response.json()["reused"] for response in duplicates) == [False, True]
            assert owner.get(usage_url).json()["reserved"] == 3
            def invalid(*args, **kwargs):
                raise ValueError("invalid test input")
            monkeypatch.setattr(worker_main, "simulate", invalid)
            while worker.run_once():
                pass
            used = owner.get(usage_url).json()
            assert (used["failed"], used["remaining"], used["reserved"]) == (3, 4, 0)
            invite = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()
            guest.post("/v1/account/invitations/accept", json={"token": invite["token"]}).raise_for_status()
            assert guest.get(usage_url).json() == used
            assert budget(guest, None, 0).status_code == 403
    finally:
        worker.engine.dispose()
        app.state.engine.dispose()


def test_batch_runs_to_completion_and_serves_playback(client, worker):
    while worker.run_once():
        pass
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("reception", "r", [5, 8.5], (2.4, 0.7)), add("booth", "a", [8, 4]), add("booth", "b", [14, 4])])
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1}).json()
    assert batch["status"] == "queued"
    assert batch["defaults_used"] == ["r", "a", "b"]

    # 같은 입력은 다시 실행하지 않습니다.
    assert client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1}).json()["id"] == batch["id"]

    assert worker.run_once() is True
    finished = client.get(f"/v1/simulation-batches/{batch['id']}").json()
    assert finished["status"] == "succeeded", finished
    run = finished["runs"][0]
    assert run["metrics"]["completion_ratio"] == 1.0
    assert run["metrics"]["outside_walkable_samples"] == 0
    assert run["metrics"]["stations"]["r"]["served"] == 12

    manifest = client.get(f"/v1/simulation-runs/{run['id']}/playback/manifest.json").json()
    assert manifest["n_agents"] == 12
    assert manifest["density"]["nx"] > 0
    chunk = client.get(f"/v1/simulation-runs/{run['id']}/playback/{manifest['chunks'][0]}")
    assert len(chunk.content) % (12 * 5) == 0
    density = client.get(f"/v1/simulation-runs/{run['id']}/playback/density.bin")
    d = manifest["density"]
    assert len(density.content) == d["frames"] * d["ny"] * d["nx"]

    assert client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1}).json()["reused"] is True
    assert client.get(f"/v1/layouts/{layout_id}/simulation-batches").json()[0]["id"] == batch["id"]


def test_moved_reception_is_used_by_the_worker_after_the_editor_restores_its_prior_revision(client, worker):
    run_all(worker)
    _, layout_id = new_layout(client, participants=4)
    layout_url = f"/v1/layouts/{layout_id}"
    place(client, layout_id, [
        add("reception", "desk", [8, 5], (2, 1)),
        configure_booth("desk", service=(5, 5, 5)),
        add("booth", "hall", [15, 10]),
        {"op": "assign_staff", "staff": {"id": "operator", "role": "reception", "assigned_object": "desk",
         "position": [8, 5.5], "shift": {"start": "13:30", "end": "15:30"}}},
    ])
    moved = client.post(layout_url + "/commands", json={"base_revision": 1, "commands": [
        {"op": "move_object", "id": "desk", "center": [9, 5]},
        {"op": "rotate_object", "id": "desk", "rotation_deg": 90},
    ]})
    moved.raise_for_status()
    # The rotated queue touches the surveyed column. The same check must see its new position.
    blocked = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1})
    assert blocked.status_code == 422 and "L-08" in blocked.json()["detail"]
    corrected = client.post(layout_url + "/commands", json={"base_revision": 2, "commands": [
        {"op": "move_object", "id": "desk", "center": [6, 5]},
    ]})
    corrected.raise_for_status()
    saved = client.get(layout_url).json()["layout"]["doc"]
    assert saved["objects"][0]["service"]["access_point"] == pytest.approx([6.8, 5])
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1})
    assert batch.is_success, batch.text
    restored = client.post(layout_url + "/commands", json={"base_revision": 3, "commands": [
        {"op": "restore_revision", "number": 1},
    ]})
    restored.raise_for_status()
    assert restored.json()["doc"]["objects"][0]["footprint"]["center"] == [8, 5]
    assert client.get(layout_url + "/revisions/3").json()["doc"] == saved
    run_all(worker)
    result = client.get(f"/v1/simulation-batches/{batch.json()['id']}").json()["runs"][0]
    assert result["status"] == "succeeded" and result["metrics"]["stations"]["desk"]["served"] == 4
    manifest = client.get(f"/v1/simulation-runs/{result['id']}/playback/manifest.json").json()
    scene = manifest["scene"]
    assert next(o for o in scene["objects"] if o["id"] == "desk")["center"] == [6, 5]
    assert next(q for q in scene["queues"] if q["id"] == "desk")["points"][0] == [7.3, 5]
    assert next(s for s in scene["staff"] if s["id"] == "operator")["position"] == [5.5, 5]


def test_narrow_doors_still_admit_everyone(client, worker):
    """폭 0.9m 문에서 아무도 입장하지 못하던 회귀를 막습니다."""
    while worker.run_once():
        pass
    geometry = json.loads(json.dumps(SAMPLE))
    for opening in geometry["floors"][0]["openings"]:
        if opening["kind"] == "door":
            opening["width_m"] = 0.9
    measures = {**STANDARD, **{f"opening/{d}/width": 0.9 for d in ("op_street", "op_main", "op_exit_e")}}
    _, layout_id = new_layout(client, measures=measures, geometry=geometry)
    place(client, layout_id, [add("booth", "a", [8, 4])])
    response = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1})
    assert response.status_code == 201, response.text
    assert worker.run_once() is True
    run = client.get(f"/v1/simulation-batches/{response.json()['id']}").json()["runs"][0]
    assert run["status"] == "succeeded", run
    assert run["metrics"]["entered"] == 12
    assert run["metrics"]["completion_ratio"] == 1.0


def run_all(worker):
    while worker.run_once():
        pass


def configure_booth(object_id, units=1, service=(20, 30, 40)):
    return {
        "op": "configure_service",
        "id": object_id,
        "mode": "servers",
        "hours": [{"start": "13:30", "end": "15:30"}],
        "units": units,
        "service_time_s": service,
        "queue_length_m": 4,
    }


def test_repeated_runs_are_aggregated_with_a_representative(client, worker):
    run_all(worker)
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4]), configure_booth("a")])
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 3}).json()
    assert [r["seed"] for r in batch["runs"]] == [1001, 1002, 1003]
    assert batch["trust"]["behavior_model_validated"] is False
    assert batch["trust"]["run_count"] == 3
    assert batch["trust"]["input_sources"]["default"] > 0
    assert batch["defaults_used"] == []

    run_all(worker)
    done = client.get(f"/v1/simulation-batches/{batch['id']}").json()
    assert done["status"] == "succeeded"
    aggregate = done["aggregate"]
    assert aggregate["run_count_effective"] == 3
    assert aggregate["slot_maps"]["slots"]
    with worker.sessions() as db:
        worker.finish_batch(db, uuid.UUID(done["id"]))
    assert client.get(f"/v1/simulation-batches/{batch['id']}").json()["aggregate"] == aggregate
    wait = aggregate["objects"]["a"]["wait_mean_s"]
    assert wait["p10"] <= wait["mean"] <= wait["p90"]

    # 대표 회차만 재생 파일이 남습니다.
    representative = done["representative_run_id"]
    assert representative in [r["id"] for r in done["runs"]]
    for run in done["runs"]:
        expected = 200 if run["id"] == representative else 404
        assert client.get(f"/v1/simulation-runs/{run['id']}/playback/manifest.json").status_code == expected


def test_identical_restored_layout_has_its_own_simulation_revision(client):
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "counter", [8, 4])])
    body = {"layout_id": layout_id, "run_count": 1}
    first = client.post("/v1/simulation-batches", json=body)
    first.raise_for_status()
    commands = f"/v1/layouts/{layout_id}/commands"
    client.post(commands, json={"base_revision": 1, "commands": [
        {"op": "move_object", "id": "counter", "center": [9, 4]},
    ]}).raise_for_status()
    client.post(commands, json={"base_revision": 2, "commands": [
        {"op": "restore_revision", "number": 1},
    ]}).raise_for_status()
    restored = client.post("/v1/simulation-batches", json=body)
    restored.raise_for_status()
    assert restored.json()["layout_revision"] == 3 and restored.json()["id"] != first.json()["id"]
    repeated = client.post("/v1/simulation-batches", json=body)
    assert repeated.json()["reused"] and repeated.json()["id"] == restored.json()["id"]


def test_worker_rejects_a_valid_input_file_with_a_different_digest(client, worker):
    run_all(worker)
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "counter", [8, 4])])
    queued = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1})
    queued.raise_for_status()
    with worker.sessions() as db:
        batch = db.get(SimulationBatch, uuid.UUID(queued.json()["id"]))
        payload = worker.storage.path(batch.input_uri).read_bytes()
        batch.input_uri = f"test-archives/{batch.id}/changed.json"
        worker.storage.write_bytes(batch.input_uri, payload + b"\n")
        db.commit()
    run_all(worker)
    result = client.get(f"/v1/simulation-batches/{queued.json()['id']}").json()
    assert result["status"] == "failed" and result["representative_run_id"] is None
    assert "해시" in result["runs"][0]["error"]


def test_next_worker_finalizes_last_run_after_an_interrupted_handoff(client, worker, monkeypatch):
    run_all(worker)
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "counter", [8, 4])])
    queued = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1})
    queued.raise_for_status()
    url = f"/v1/simulation-batches/{queued.json()['id']}"
    with monkeypatch.context() as patch:
        patch.setattr(worker, "finish_batch", lambda db, batch_id: None)
        assert worker.run_once()
    interrupted = client.get(url).json()
    assert interrupted["status"] == "running" and interrupted["runs"][0]["status"] == "succeeded"
    assert not worker.run_once()
    restored = client.get(url).json()
    assert restored["status"] == "succeeded" and restored["aggregate"]["slot_maps"]["slots"]
    assert restored["runs"][0]["attempts"] == 1


def test_stable_results_skip_the_remaining_runs(client, worker, monkeypatch):
    # 판정 규칙 자체는 도메인 시험에서 봅니다. 여기서는 "2회 끝나면 안정"으로 바꿔 작업자 흐름만 확인합니다.
    import edt_worker.main as worker_main

    run_all(worker)
    monkeypatch.setattr(worker_main, "can_stop_early", lambda runs: len(runs) >= 2)
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4]), configure_booth("a")])
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 5}).json()
    run_all(worker)
    done = client.get(f"/v1/simulation-batches/{batch['id']}").json()
    assert done["status"] == "succeeded"
    assert (done["completed_runs"], done["stopped_early"], done["run_count"]) == (2, True, 5)
    # 시드 순서로 실행했으므로 앞쪽 두 시드가 끝나고 나머지는 건너뜁니다.
    by_seed = {r["seed"]: r["status"] for r in done["runs"]}
    assert by_seed == {1001: "succeeded", 1002: "succeeded", 1003: "skipped", 1004: "skipped", 1005: "skipped"}
    assert done["aggregate"]["run_count_effective"] == 2


def test_run_skipped_while_running_discards_its_result(client, worker):
    run_all(worker)
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4]), configure_booth("a")])
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1}).json()
    with worker.sessions() as db:
        run_id = worker.claim(db)
        # 다른 작업자가 조기 종료를 결정해 실행 중인 이 회차를 건너뛰었다고 둡니다.
        row = db.get(SimulationRun, run_id)
        row.status = "skipped"
        db.commit()
    worker.execute(run_id)
    done = client.get(f"/v1/simulation-batches/{batch['id']}").json()
    assert done["runs"][0]["status"] == "skipped"
    assert done["runs"][0]["metrics"] is None
    assert client.get(f"/v1/simulation-runs/{run_id}/playback/manifest.json").status_code == 404


def test_wall_limit_is_a_setting_that_fails_only_the_slow_run(client, settings):
    from dataclasses import replace

    from edt_api.settings import load_settings

    # 기본 상한은 측정한 최악의 회차(1,778초)보다 넉넉해야 하고, 환경 변수로 바꿀 수 있습니다.
    assert load_settings().worker_wall_limit_s >= 3000

    strict = Worker(replace(settings, worker_wall_limit_s=0.05))
    try:
        run_all(strict)
        _, layout_id = new_layout(client)
        place(client, layout_id, [add("booth", "a", [8, 4]), configure_booth("a")])
        batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1}).json()
        run_all(strict)
        done = client.get(f"/v1/simulation-batches/{batch['id']}").json()
        assert done["runs"][0]["status"] == "failed"
        assert "제한" in done["runs"][0]["error"]
        assert done["status"] == "failed"
    finally:
        strict.engine.dispose()


def test_precheck_endpoint_uses_demand_and_capacity(client):
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4]), configure_booth("a", service=(1200, 1200, 1200))])
    report = client.get(f"/v1/layouts/{layout_id}/precheck").json()
    assert report["facilities"][0]["capacity_per_h"] == 3.0
    assert report["entrance"]["capacity_per_min"] == 156.0


def test_rehearsal_preview_and_execution(client, worker):
    run_all(worker)
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4])])
    body = {
        "layout_id": layout_id, "run_count": 1,
        "event_plan": {
            "kind": "festival", "participants": 12, "staff_count": 2, "start": "14:00",
            "end": "14:25", "program_target_id": "a",
        },
    }
    url = "/v1/simulation-batches"
    preview = client.post(url + "/preview", json=body)
    assert preview.status_code == 200, preview.text
    assert preview.json()["demand"]["programs"][0]["object_id"] == "a"
    assert preview.json()["staff_count"] == 2
    body["preview_hash"] = preview.json()["preview_hash"]
    body["event_plan"]["participants"] = 13
    assert client.post(url, json=body).status_code == 409
    assert client.get(f"/v1/layouts/{layout_id}/simulation-batches").json() == []
    body["event_plan"]["participants"] = 12
    batch = client.post(url, json=body).json()
    assert batch["trust"]["event_plan"]["kind"] == "festival"
    run_all(worker)
    result = client.get(f"{url}/{batch['id']}").json()
    assert result["status"] == "succeeded"
    assert result["runs"][0]["metrics"]["participants"] == 12
    assert client.post(url, json=body).json()["reused"]


def test_scenario_changes_input_and_is_recorded(client, worker):
    run_all(worker)
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4])])
    scenario = {"name": "참가자 30% 증가", "ops": [{"op": "scale_participants", "factor": 1.5}]}
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1, "scenario": scenario}).json()
    assert batch["scenario_name"] == "참가자 30% 증가"
    assert any("시나리오" in note for note in batch["trust"]["assumptions"])
    run_all(worker)
    run = client.get(f"/v1/simulation-batches/{batch['id']}").json()["runs"][0]
    assert run["metrics"]["participants"] == 18


def test_scenario_that_closes_the_only_exit_is_rejected(client):
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4])])
    scenario = {"name": "출입구 제한", "ops": [{"op": "close_opening", "opening_id": "op_exit_e"}]}
    assert client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1, "scenario": scenario}).status_code == 422


def test_layouts_are_compared_on_the_same_seeds(client, worker):
    run_all(worker)
    event, layout_a = new_layout(client)
    place(client, layout_a, [add("booth", "a", [8, 4]), configure_booth("a", units=1, service=(60, 90, 120))])
    copy = client.post(f"/v1/events/{event['id']}/layouts", json={"name": "배치안 B", "copy_from_layout_id": layout_a}).json()
    place(client, copy["id"], [configure_booth("a", units=3, service=(60, 90, 120))])
    first = client.post("/v1/simulation-batches", json={"layout_id": layout_a, "run_count": 3}).json()
    second = client.post("/v1/simulation-batches", json={"layout_id": copy["id"], "run_count": 3}).json()
    run_all(worker)

    result = client.post("/v1/comparisons", json={"batch_a": first["id"], "batch_b": second["id"]}).json()
    assert result["paired_seeds"] == 3
    assert result["same_scenario"] is True
    assert result["advice"]["paired_seeds"] == 3
    assert result["advice"]["headline"]
    assert result["advice"]["reasons"]
    assert result["advice"]["actions"]
    wait = next(m for m in result["metrics"] if m["key"] == "wait_mean_s")
    assert wait["a"]["mean"] > wait["b"]["mean"], wait
    assert wait["b_better_runs"] == 3
    assert wait["difference"]["mean"] < 0
    listed = client.get(f"/v1/events/{event['id']}/simulation-batches").json()
    assert {x["id"] for x in listed} == {first["id"], second["id"]}


def test_operating_alternatives_run_without_overwriting_the_source_and_expire_on_edit(client, worker):
    run_all(worker)
    _, layout_id = new_layout(client)
    service = {**configure_booth("desk", service=(90, 120, 150)), "staff_required": 1}
    place(client, layout_id, [add("booth", "desk", [8, 4]), service])
    url = "/v1/simulation-batches"
    plan = {"kind": "exhibition", "participants": 12, "staff_count": 1, "start": "14:00", "end": "14:15"}
    source = client.post(url, json={"layout_id": layout_id, "run_count": 1, "event_plan": plan})
    source.raise_for_status()
    source_id = source.json()["id"]
    run_all(worker)
    source_url = f"{url}/{source_id}"
    before = client.get(source_url).json()
    assert before["status"] == "succeeded"
    response = client.get(source_url + "/alternatives")
    assert response.status_code == 200, response.text
    choices = response.json()
    assert any(option["participants"] < 12 for option in choices)
    assert any(option["participants"] > 12 for option in choices)
    assert any(option["request"]["run_count"] == 3 and option["participants"] == 12 for option in choices)
    for choice in choices:
        request = choice["request"]
        assert choice["title"] and choice["detail"]
        assert request["layout_id"] == layout_id
        assert request["run_count"] == (1 if request["scenario"] else 3)
        preview = client.post(url + "/preview", json=request)
        assert preview.status_code == 200, preview.text
        checked = preview.json()
        assert checked["preview_hash"] == request["preview_hash"]
        assert checked["demand"]["total_participants"] == choice["participants"]
        assert checked["staff_count"] == choice["staff_count"]
    assert len(client.get(f"/v1/layouts/{layout_id}/simulation-batches").json()) == 1

    extra = next(choice for choice in choices if choice["staff_count"] == 2)
    assert extra["participants"] == 12
    alternative = client.post(url, json=extra["request"])
    assert alternative.status_code == 201, alternative.text
    other_id = alternative.json()["id"]
    assert other_id != source_id
    run_all(worker)
    after = client.get(f"{url}/{other_id}").json()
    assert after["status"] == "succeeded"
    assert after["runs"][0]["metrics"]["participants"] == 12
    assert client.get(source_url).json()["aggregate"] == before["aggregate"]
    assert client.post(url, json=extra["request"]).json()["reused"]
    compare = client.post("/v1/comparisons", json={"batch_a": source_id, "batch_b": other_id})
    assert compare.status_code == 200, compare.text
    result = compare.json()
    assert result["paired_seeds"] == 1
    assert result["layout_changes"] == []
    assert result["advice"]["verdict"] == "insufficient"
    assert result["advice"]["headline"]
    assert client.post("/v1/comparisons", json={"batch_a": source_id, "batch_b": source_id}).status_code == 422

    edit = client.post(f"/v1/layouts/{layout_id}/commands", json={
        "base_revision": 1, "commands": [{"op": "move_object", "id": "desk", "center": [9, 4]}],
    })
    edit.raise_for_status()
    assert client.get(source_url + "/alternatives").status_code == 409
    assert client.post(url, json=extra["request"]).status_code == 409
    assert len(client.get(f"/v1/layouts/{layout_id}/simulation-batches").json()) == 2


def test_comparison_describes_physical_changes_and_rejects_other_events(client, worker):
    run_all(worker)
    event, original = new_layout(client)
    place(client, original, [add("booth", "moved_desk", [8, 4]), add("booth", "old_desk", [14, 4])])
    duplicate = client.post(f"/v1/events/{event['id']}/layouts", json={"name": "배치안 B", "copy_from_layout_id": original})
    duplicate.raise_for_status()
    edited = duplicate.json()["id"]
    place(client, edited, [
        {"op": "move_object", "id": "moved_desk", "center": [6, 4]},
        {"op": "delete_object", "id": "old_desk"},
        add("booth", "new_desk", [12, 4]),
    ])
    _, unrelated = new_layout(client)
    place(client, unrelated, [add("booth", "moved_desk", [8, 4])])
    plan = {"kind": "party", "participants": 6, "staff_count": 0, "start": "14:00", "end": "14:10"}

    def submit(layout_id):
        response = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1, "event_plan": plan})
        response.raise_for_status()
        return response.json()["id"]

    first, second, other_event = map(submit, [original, edited, unrelated])
    run_all(worker)
    compare = client.post("/v1/comparisons", json={"batch_a": first, "batch_b": second})
    assert compare.status_code == 200, compare.text
    changes = compare.json()["layout_changes"]
    assert all(isinstance(item, str) for item in changes)
    for name, action in (("moved_desk", "위치"), ("old_desk", "삭제"), ("new_desk", "추가")):
        assert any(name in item and action in item for item in changes), changes
    assert client.get(f"/v1/simulation-batches/{other_event}").json()["status"] == "succeeded"
    assert client.post("/v1/comparisons", json={"batch_a": first, "batch_b": other_event}).status_code == 422


def test_comparison_needs_finished_batches(client):
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4])])
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 2}).json()
    assert client.post("/v1/comparisons", json={"batch_a": batch["id"], "batch_b": batch["id"]}).status_code == 422


def test_playback_rejects_path_tricks(client, worker):
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4])])
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1}).json()
    worker.run_once()
    run_id = batch["runs"][0]["id"]
    assert client.get(f"/v1/simulation-runs/{run_id}/playback/input.json").status_code == 404
    assert client.get(f"/v1/simulation-runs/{run_id}/playback/..%2F..%2Fsecret").status_code == 404


def test_claiming_is_exclusive_and_stale_runs_recover(client, worker):
    while worker.run_once():
        pass
    _, layout_id = new_layout(client)
    place(client, layout_id, [add("booth", "a", [8, 4])])
    client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1})
    with worker.sessions() as db:
        first = worker.claim(db)
    with worker.sessions() as db:
        assert worker.claim(db) is None
        worker.recover_stale(db)
        assert db.get(SimulationRun, first).status == "running"
        row = db.get(SimulationRun, first)
        row.heartbeat_at = row.created_at.replace(year=2020)
        db.commit()
        worker.recover_stale(db)
        db.refresh(row)
        assert row.status == "queued"
    assert worker.run_once() is True


@pytest.mark.parametrize("late_outcome", ["success", "input_error", "retry", "heartbeat"])
def test_replaced_worker_cannot_change_another_attempts_usage_or_playback(client, worker, monkeypatch, late_outcome):
    import edt_worker.main as worker_main

    run_all(worker)
    _, layout_id = new_layout(client, participants=3)
    place(client, layout_id, [add("booth", "a", [8, 4])])
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1}).json()
    run_id = uuid.UUID(batch["runs"][0]["id"])
    playback = f"/v1/simulation-runs/{run_id}/playback/manifest.json"
    before = client.get("/v1/workspace/simulation-usage").json()
    real_simulate, accepted = worker_main.simulate, {}

    def delayed(case, options, beat):
        result = real_simulate(case, options, beat)
        with worker.sessions() as db:
            db.get(SimulationRun, run_id).heartbeat_at = datetime.now(UTC) - timedelta(minutes=5)
            db.commit()
        monkeypatch.setattr(worker_main, "simulate", real_simulate)
        assert worker.run_scoped()
        accepted["manifest"] = client.get(playback).content
        accepted["seconds"] = client.get("/v1/simulation-batches/" + batch["id"]).json()["cpu_seconds"]
        if late_outcome == "input_error":
            raise ValueError("previous attempt")
        if late_outcome == "retry":
            raise OSError("previous attempt")
        if late_outcome == "heartbeat":
            beat(0.25)
        result.summary["wall_s"] = 9000.0
        return result

    monkeypatch.setattr(worker_main, "simulate", delayed)
    monkeypatch.setattr(worker_main, "HEARTBEAT_EVERY_S", 0)
    assert worker.run_scoped()
    done = client.get("/v1/simulation-batches/" + batch["id"]).json()
    assert done["status"] == "succeeded" and done["cpu_seconds"] == accepted["seconds"] < 9000
    assert (done["runs"][0]["attempts"], done["runs"][0]["error"]) == (2, None)
    response = client.get(playback)
    assert response.is_success and response.content == accepted["manifest"]
    after = client.get("/v1/workspace/simulation-usage").json()
    assert after["completed"] == before["completed"] + 1 and after["reserved"] == before["reserved"] - 1
    assert after["completed_wall_seconds"] - before["completed_wall_seconds"] == pytest.approx(accepted["seconds"])
    assert not worker.storage.path(f"simulations/runs/{run_id}/attempt-1").exists()


@pytest.mark.slow
def test_m3_exit_hundred_people_complete_a_placed_layout(client, worker):
    """M3 종료 기준: 등록 공간과 배치안에서 100명, 벽·시설물 통과 0건, 완주율 99% 이상."""
    while worker.run_once():
        pass
    _, layout_id = new_layout(client, participants=100)
    place(
        client,
        layout_id,
        [
            add("reception", "r", [4, 8.5], (2.4, 0.7)),
            add("booth", "a", [4.5, 3.9]),
            add("booth", "b", [10.5, 3.9]),
            add("booth", "c", [15.7, 3.9]),
            add("booth", "d", [7, 11.5]),
            add("booth", "e", [13, 11.5]),
        ],
    )
    response = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1})
    assert response.status_code == 201, response.text
    batch = response.json()
    assert worker.run_once() is True
    run = client.get(f"/v1/simulation-batches/{batch['id']}").json()["runs"][0]
    assert run["status"] == "succeeded", run
    metrics = run["metrics"]
    assert metrics["participants"] == 100
    assert metrics["completion_ratio"] >= 0.99, metrics
    assert metrics["outside_walkable_samples"] == 0
    assert metrics["stuck_ratio"] < 0.01


def field_observations():
    """12명 행사의 손으로 만든 현장 측정값입니다."""
    return [
        {"kind": "checkin_count", "t_start": "13:30", "t_end": "13:40", "value": 7, "method": "checkin_log"},
        {"kind": "checkin_count", "t_start": "13:40", "t_end": "13:50", "value": 5, "method": "checkin_log"},
        {"kind": "queue_count", "target_ref": "a", "t_start": "13:40", "value": 2},
        {"kind": "queue_count", "target_ref": "a", "t_start": "13:50", "value": 1},
        *[{"kind": "service_time", "target_ref": "a", "value": v, "method": "stopwatch"} for v in (40, 45, 50, 55, 60, 65)],
        *[{"kind": "wait_time", "target_ref": "a", "value": v, "method": "stopwatch"} for v in (30, 60, 90)],
        {"kind": "visitor_count", "target_ref": "a", "value": 12},
        {"kind": "zone_count", "target_ref": "front", "t_start": "13:40", "value": 3},
    ]


def test_field_validation_flow(client, worker):
    """예측 고정, 측정값 입력, 비교 리포트, 실측 입력 재실행, 행동 모델 보정까지의 흐름입니다."""
    run_all(worker)
    event, layout_id = new_layout(client, event_type="party")
    front = {"op": "add_zone", "zone": {"id": "front", "label": "부스 앞", "polygon": [[5, 5], [11, 5], [11, 9], [5, 9]]}}
    place(client, layout_id, [add("booth", "a", [8, 4]), configure_booth("a"), front])
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 3}).json()
    predictions = f"/v1/events/{event['id']}/predictions"
    assert client.post(predictions, json={"batch_id": batch["id"]}).status_code == 422
    run_all(worker)
    done = client.get(f"/v1/simulation-batches/{batch['id']}").json()
    assert len(done["aggregate"]["series"]["queues"]["a"]) > 3
    zone = done["aggregate"]["zones"]["front"]
    assert zone["label"] == "부스 앞"
    # 사람이 설 수 있는 면적만 세므로 부스와 맞닿은 가장자리만큼 줄어듭니다.
    assert 22 < zone["area_m2"] <= 24.0
    assert zone["peak_count"]["p90"] >= zone["peak_count"]["p10"] >= 0
    assert len(done["aggregate"]["series"]["zones"]["front"]) == len(done["aggregate"]["series"]["entered"])

    prediction = client.post(predictions, json={"batch_id": batch["id"], "note": "행사 전 고정"})
    assert prediction.status_code == 201, prediction.text
    prediction = prediction.json()
    # 행사일(2026-12-20) 전이고 측정값이 없으므로 블라인드 예측입니다.
    assert prediction["blind"] is True
    assert client.post(predictions, json={"batch_id": batch["id"]}).json()["id"] == prediction["id"]
    assert client.get(predictions).json()[0]["id"] == prediction["id"]

    actuals = f"/v1/events/{event['id']}/actuals"
    assert client.put(actuals, json={"observations": [{"kind": "queue_count", "value": 1, "t_start": "13:40"}]}).status_code == 422
    saved = client.put(actuals, json={"observations": field_observations()}).json()
    assert saved["synthetic"] is False
    assert len(client.get(actuals).json()["observations"]) == len(field_observations())

    report = client.get(f"/v1/predictions/{prediction['id']}/report").json()
    fixed = report["fixed"]
    assert report["rerun"] is None
    assert {c["key"] for c in fixed["criteria"]} == {"coverage", "wait_error", "entry_complete", "top_zones"}
    assert {p["kind"] for p in fixed["points"]} >= {"queue_count", "entry_cumulative", "wait_mean", "visitors", "zone_count"}
    assert [z["zone_id"] for z in fixed["zones"]] == ["front"]
    assert next(c for c in fixed["criteria"] if c["key"] == "top_zones")["verdict"] == "not_evaluated"
    facility = next(f for f in fixed["facilities"] if f["object_id"] == "a")
    assert facility["input_service_s"] == 30.0
    assert facility["actual_service_s"] == 52.5

    rerun = client.post(f"/v1/predictions/{prediction['id']}/rerun")
    assert rerun.status_code == 201, rerun.text
    assert rerun.json()["scenario_name"] == "실측 입력 재실행"
    assert [r["seed"] for r in rerun.json()["runs"]] == [1001, 1002, 1003]
    run_all(worker)
    report = client.get(f"/v1/predictions/{prediction['id']}/report").json()
    assert report["prediction"]["rerun_batch"]["status"] == "succeeded"
    assert report["rerun"] is not None
    split = {s["key"]: s for s in report["split"]}
    assert split["wait_error"]["fixed"] is not None and split["wait_error"]["rerun"] is not None
    assert client.post(predictions, json={"batch_id": rerun.json()["id"]}).status_code == 422

    model = client.post(f"/v1/predictions/{prediction['id']}/calibration")
    assert model.status_code == 201, model.text
    model = model.json()
    assert model["version"] == "party-cal-1"
    assert model["params"]["types"]["booth"]["visit_probability"] == 1.0
    assert model["calibrated_from_event_name"] == "시험"

    # 같은 유형의 다른 행사에서 운영 설정이 없는 시설은 보정값을 씁니다.
    _, other_layout = new_layout(client, event_type="party")
    place(client, other_layout, [add("booth", "a", [8, 4])])
    other = client.post("/v1/simulation-batches", json={"layout_id": other_layout, "run_count": 1}).json()
    assert other["trust"]["behavior_model"]["version"] == "party-cal-1"
    assert "보정한 party-cal-1" in other["trust"]["assumptions"][0]
    assert client.delete(f"/v1/behavior-models/{model['id']}").status_code == 204
    assert all(m["event_type"] != "party" for m in client.get("/v1/behavior-models").json())
    run_all(worker)
