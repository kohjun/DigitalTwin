"""행사 배치 최적화의 원본 보존, 실행 등록, 평가와 적용을 실제 워커로 확인한다."""

import json
import uuid
from dataclasses import replace

from edt_api.main import create_app
from edt_api.sim_models import SimulationBatch
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from apps.worker.tests.test_simulation_flow import ROOT, new_layout, place, run_all

pytest_plugins = ["apps.worker.tests.test_simulation_flow"]


def _prepare(client):
    _, layout_id = new_layout(client, participants=18)
    data = json.loads((ROOT / "fixtures/venues/sample_hall/layout.json").read_bytes())
    place(client, layout_id, [{"op": "add_object", "object": item} for item in data["objects"]])
    path = f"/v1/layouts/{layout_id}"
    spec = {
        "revision": 1,
        "plan": {
            "kind": "exhibition",
            "participants": 18,
            "staff_count": 8,
            "start": "14:00",
            "end": "14:12",
        },
        "priority": "balanced",
        "seat_target": 0,
        "budget": None,
        "hourly_wage": 12000,
        "seat_price": 2000,
        "table_price": 5000,
        "fixture_price": 10000,
    }
    return path, spec


def test_optimization_round_trip(client, worker):
    run_all(worker)
    path, spec = _prepare(client)
    url = path + "/optimization"
    before = client.get(path).json()
    assert client.get(url).json() is None
    assert client.post(url + "/preview", json={**spec, "revision": 0}).status_code == 409
    assert client.post(url + "/preview", json={**spec, "seat_target": 19}).status_code == 422
    preview = client.post(url + "/preview", json=spec)
    assert preview.status_code == 200, preview.text
    result = preview.json()
    assert result["repeats"] == 3 and len(result["options"]) >= 2
    for item in result["options"]:
        assert item["added"] > 0 and item["batch_id"] is None
        assert item["labor"] == 19200 and item["cost"] > item["labor"]
        assert item["layout"]["objects"][:4] == before["layout"]["doc"]["objects"]
    assert client.get(path).json()["layouts"] == before["layouts"]
    body = {"spec": spec, "fingerprint": result["fingerprint"]}
    changed = {**body, "spec": {**spec, "hourly_wage": 0}}
    assert client.post(url, json=changed).status_code == 409
    assert client.get(path).json()["layouts"] == before["layouts"]
    started = client.post(url, json=body)
    assert started.status_code == 200, started.text
    options = started.json()["options"]
    ids = [item["batch_id"] for item in options]
    assert all(ids) and len(set(ids)) == len(result["options"])
    assert client.post(f"{url}/{ids[0]}/apply").status_code == 422
    assert [item["batch_id"] for item in client.post(url, json=body).json()["options"]] == ids
    assert len(client.get(path).json()["layouts"]) == len(before["layouts"]) + len(options)
    run_all(worker)
    completed = client.get(url, params={"fingerprint": body["fingerprint"]})
    assert completed.status_code == 200, completed.text
    study = completed.json()
    assert not study["stale"] and all(item["completed"] == 3 for item in study["options"]), study
    assert study["ranking"]["paired_seeds"] == 3
    assert study["ranking"] == study["rankings"]["balanced"]
    assert set(study["rankings"]) == {"balanced", "flow", "cost", "capacity"}
    assert all(sum(weights) == 100 for weights in study["weights"].values())
    assert all(rank["paired_seeds"] == 3 for rank in study["rankings"].values())
    assert client.get(url).json() == study == client.post(url, json=body).json()
    assert client.get(path).json()["layout"]["doc"] == before["layout"]["doc"]
    eligible = next(row["id"] for row in study["ranking"]["rows"] if row["eligible"])
    chosen = next(option for option in options if option["id"] == eligible)
    batch = chosen["batch_id"]
    # A calibrated rerun evaluates observations; it is not another candidate in this design.
    event_id = client.get(f"/v1/simulation-batches/{batch}").json()["event_id"]
    event_path = f"/v1/events/{event_id}"
    prediction = client.post(event_path + "/predictions", json={"batch_id": batch})
    prediction.raise_for_status()
    client.put(event_path + "/actuals", json={"observations": [
        {"kind": "checkin_count", "t_start": "13:30", "t_end": "13:40",
         "value": 18, "method": "checkin_log"},
    ]}).raise_for_status()
    rerun = client.post(f"/v1/predictions/{prediction.json()['id']}/rerun")
    rerun.raise_for_status()
    assert "optimization" not in rerun.json()["trust"]
    # Previous releases stored candidate metadata on reruns. Reopening an old study
    # must recover the original ranking, even after a newer rerun has superseded this one.
    with Session(client.app.state.engine) as db:
        old_rerun = db.get(SimulationBatch, uuid.UUID(rerun.json()["id"]))
        original = db.get(SimulationBatch, uuid.UUID(batch))
        old_rerun.trust = {**old_rerun.trust, "optimization": original.trust["optimization"]}
        db.commit()
    assert client.get(url).json() == study
    assert client.post(f"{url}/{rerun.json()['id']}/apply").status_code == 422
    _, foreign = new_layout(client)
    foreign_url = f"/v1/layouts/{foreign}/optimization"
    assert client.post(f"{foreign_url}/{batch}/apply").status_code == 422
    assert client.get(foreign_url, params={"fingerprint": body["fingerprint"]}).status_code == 404
    applied = client.post(f"{url}/{batch}/apply")
    assert applied.status_code == 200 and applied.json() == 2, applied.text
    assert client.get(path).json()["layout"]["doc"] == chosen["layout"]
    assert client.get(path + "/revisions/1").json()["doc"] == before["layout"]["doc"]
    assert client.get(url).json()["stale"]
    assert client.post(f"{url}/{batch}/apply").status_code == 409
    assert client.post(url, json=body).status_code == 409
    assert client.get(path).json()["layout"]["revision"] == 2


def test_optimization_quota_rejection_keeps_original_and_creates_no_copies(settings):
    app = create_app(replace(settings, workspace_required=True, workspace_monthly_run_limit=4))
    try:
        with TestClient(app) as owner:
            owner.post(
                "/v1/account/register",
                json={
                    "workspace_name": "설계 검수",
                    "email": "planner@example.test",
                    "password": "planner-test-only",
                },
            ).raise_for_status()
            path, spec = _prepare(owner)
            url = path + "/optimization"
            before = owner.get(path).json()
            preview = owner.post(url + "/preview", json=spec)
            assert preview.status_code == 200, preview.text
            assert len(preview.json()["options"]) * preview.json()["repeats"] > 4
            result = owner.post(url, json={"spec": spec, "fingerprint": preview.json()["fingerprint"]})
            assert result.status_code == 409 and "한도" in result.text, result.text
            assert owner.get("/v1/workspace/simulation-usage").json()["reserved"] == 0
            assert owner.get(path).json()["layouts"] == before["layouts"]
            assert owner.get(url).json() is None
    finally:
        app.state.engine.dispose()
