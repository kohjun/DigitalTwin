"""Exercise study admission, worker execution, reload, and paired recommendations."""

import hashlib
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace

import pytest
from edt_api.main import create_app
from edt_api.operations_study import OperationsOption, OperationsStudy, _recommend, _spread
from edt_api.settings import Settings
from edt_api.sim_models import SimulationBatch
from edt_domain.schema import Bin
from edt_domain.simulation_input import SimulationInput, default_demand
from edt_worker.main import Worker
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from apps.worker.tests.test_simulation_flow import add, configure_booth, new_layout, place, run_all

pytest_plugins = ["apps.worker.tests.test_simulation_flow"]


@pytest.fixture(scope="module")
def settings(database_url, tmp_path_factory):
    return Settings(database_url=database_url, storage_dir=tmp_path_factory.mktemp("study_inputs"))


def test_frozen_operations_study_round_trip(client, worker, settings, monkeypatch):
    run_all(worker)
    event, layout_id = new_layout(client, participants=6)
    service = {**configure_booth("desk", service=(40, 60, 80)), "staff_required": 1}
    place(
        client,
        layout_id,
        [
            add("reception", "desk", [8, 4]),
            service,
            add("booth", "booth", [14, 10]),
            add("table", "table", [9, 11], (1.2, 0.6)),
            {
                "op": "set_aisle_path",
                "path": {"id": "route", "label": "입장 통로", "points": [[3, 10], [11, 10]]},
            },
        ],
    )
    plan = {"kind": "exhibition", "participants": 6, "staff_count": 1, "start": "14:00", "end": "14:15"}
    source = client.post(
        "/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 3, "event_plan": plan}
    )
    source.raise_for_status()
    batch_id = source.json()["id"]
    url = f"/v1/simulation-batches/{batch_id}/operations-study"
    assert client.get(url).status_code == 422
    run_all(worker)
    before = client.get(url)
    assert before.status_code == 200, before.text
    preview = before.json()
    keys = {o["key"]: o for o in preview["options"]}
    assert keys["baseline"]["batch_id"] == batch_id
    assert keys["staff"]["staff_count"] == keys["baseline"]["staff_count"] + 1
    assert keys["furniture"]["status"] == "preview"
    assert keys["arrival"]["status"] == keys["staff"]["status"] == "preview"
    assert preview["additional_runs"] == 9
    assert client.post(url, json={"fingerprint": "0" * 64}).status_code == 409
    # The evaluation is pinned even if the organizer edits the current layout.
    client.post(
        f"/v1/layouts/{layout_id}/commands",
        json={"base_revision": 1, "commands": [{"op": "move_object", "id": "booth", "center": [15, 10]}]},
    ).raise_for_status()
    assert client.get(url).json() == preview
    body = {"fingerprint": preview["fingerprint"]}
    with ThreadPoolExecutor(2) as pool:
        requests = list(pool.map(lambda _: client.post(url, json=body), range(2)))
    assert all(r.status_code == 200 for r in requests), [r.text for r in requests]
    assert requests[0].json() == requests[1].json()
    enrolled = requests[0].json()
    assert enrolled["status"] == "running" and enrolled["additional_runs"] == 0
    with Session(client.app.state.engine) as db:

        def frozen(option):
            batch = db.get(SimulationBatch, uuid.UUID(option["batch_id"]))
            data = (settings.storage_dir / batch.input_uri).read_bytes()
            assert hashlib.sha256(data).hexdigest() == batch.input_sha256
            return SimulationInput.model_validate_json(data)

        records = {o["key"]: frozen(o) for o in enrolled["options"] if o["batch_id"]}
    base, staff, arrival = records["baseline"], records["staff"], records["arrival"]
    assert staff.seeds == arrival.seeds == base.seeds
    assert staff.demand == base.demand and len(staff.layout.staff) == len(base.layout.staff) + 1
    assert arrival.layout == base.layout and arrival.demand.departure == base.demand.departure
    assert arrival.demand.arrival != base.demand.arrival and arrival.demand.total_participants == 6
    assert all(o["id"] == batch_id for o in client.get(f"/v1/layouts/{layout_id}/simulation-batches").json())
    run_all(worker)
    completed = client.get(url).json()
    assert completed["status"] == "complete" and completed["paired_seeds"] == 3, completed
    assert completed == client.post(url, json=body).json()
    assert all(o["completed"] == 3 and o["wait_s"] is not None for o in completed["options"] if o["batch_id"])
    furniture_id = next(o["batch_id"] for o in completed["options"] if o["key"] == "furniture")
    comparison = client.post("/v1/comparisons", json={"batch_a": batch_id, "batch_b": furniture_id})
    comparison.raise_for_status()
    assert comparison.json()["layout_changes"] and comparison.json()["paired_seeds"] == 3
    # A worker can finish a batch with degraded runs. Retry replaces only that candidate.
    with Session(client.app.state.engine) as db:
        bad = db.get(SimulationBatch, uuid.UUID(furniture_id))
        bad.runs[0].status = "degraded"
        db.commit()
    failed = client.get(url).json()
    assert (
        failed["status"] == "failed" and failed["additional_runs"] == 3 and failed["recommended_key"] is None
    )
    # The next planner version offers no eligible move in this room. A retry
    # must still execute the exact archived move originally approved by the user.
    with monkeypatch.context() as patch:
        patch.setattr(
            "edt_api.operations_furniture.furniture_alternative",
            lambda layout, venue: (None, "다른 탐색 규칙으로 제외"),
        )
        assert client.post(url, json={"fingerprint": "0" * 64}).status_code == 409
        retry_response = client.post(url, json=body)
        retry_response.raise_for_status()
        retry = retry_response.json()
    for old, new in zip(enrolled["options"], retry["options"], strict=True):
        assert (old["batch_id"] != new["batch_id"]) == (old["key"] == "furniture")
    retried_id = next(o["batch_id"] for o in retry["options"] if o["key"] == "furniture")
    with Session(client.app.state.engine) as db:
        assert (
            db.get(SimulationBatch, uuid.UUID(furniture_id)).input_sha256
            == db.get(SimulationBatch, uuid.UUID(retried_id)).input_sha256
        )
    run_all(worker)
    assert client.get(url).json()["status"] == "complete"

    # A field calibration uses different inputs; looking up its results must not
    # accidentally return its ancestor's finished operations study.
    events = f"/v1/events/{event['id']}"
    prediction = client.post(events + "/predictions", json={"batch_id": batch_id})
    prediction.raise_for_status()
    client.put(
        events + "/actuals",
        json={
            "observations": [
                {
                    "kind": "checkin_count",
                    "t_start": "13:30",
                    "t_end": "13:40",
                    "value": 6,
                    "method": "checkin_log",
                }
            ]
        },
    ).raise_for_status()
    rerun = client.post(f"/v1/predictions/{prediction.json()['id']}/rerun")
    rerun.raise_for_status()
    assert "operations_study" not in rerun.json()["trust"]
    assert client.get(f"/v1/simulation-batches/{rerun.json()['id']}/operations-study").status_code == 422
    run_all(worker)


def test_study_requires_unanimous_pairwise_advantage_and_shows_tradeoffs():
    def option(key, title):
        return OperationsOption(
            key=key, title=title, detail="", status="succeeded", participants=8, staff_count=1
        )

    study = OperationsStudy(
        baseline_id=uuid.uuid4(),
        fingerprint="f" * 64,
        options=[option("baseline", "기준 운영"), option("arrival", "입장 시간 분산")],
    )
    metrics = {
        "participants": 8,
        "completion_ratio": 1,
        "stuck": 0,
        "outside_walkable_samples": 0,
        "reneged_total": 0,
        "bottleneck_count": 0,
        "peak_density_pm2": 1,
        "wait_mean_s": 30,
        "queue_peak_max": 2,
        "balks_total": 0,
        "entry_complete_s": 900,
        "exit_complete_s": 0,
    }
    baseline = {s: metrics for s in range(3)}

    def evaluate(**changes):
        copy = study.model_copy(deep=True)
        _recommend(copy, {"baseline": baseline, "arrival": {s: {**metrics, **changes} for s in baseline}})
        return copy

    assert evaluate(wait_mean_s=10).recommended_key == "arrival"
    assert evaluate(wait_mean_s=60).recommended_key == "baseline"
    mixed = evaluate(wait_mean_s=10, entry_complete_s=1200)
    assert mixed.recommended_key is None
    assert "평균 대기" in mixed.reasons[0] and "입장 완료" in mixed.reasons[0]
    assert evaluate(wait_mean_s=10, completion_ratio=0.6).recommended_key is None


def test_uniform_arrivals_ending_at_departure_are_not_an_extra_candidate():
    demand = default_demand("14:00", "15:00", 6, "festival")
    end = min(b.start for b in demand.departure.bins if b.count)
    arrival = demand.arrival.model_copy(
        update={"bins": [Bin(start=demand.arrival.gate_open, end=end, count=6)]}
    )
    uniform = demand.model_copy(update={"arrival": arrival})
    assert _spread(uniform)[0] is None


def test_workspace_roles_and_atomic_quota(settings):
    private = replace(settings, workspace_required=True, workspace_monthly_run_limit=3)
    app = create_app(private)
    worker = Worker(private)
    try:
        with TestClient(app) as owner, TestClient(app) as guest:
            for client, name in [(owner, "operator"), (guest, "visitor")]:
                client.post(
                    "/v1/account/register",
                    json={
                        "workspace_name": name,
                        "email": f"{name}@ops.example.test",
                        "password": "study-testing-only",
                    },
                ).raise_for_status()
            _, layout_id = new_layout(owner, participants=3)
            place(owner, layout_id, [add("booth", "desk", [8, 4])])
            source = owner.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 1})
            source.raise_for_status()
            url = f"/v1/simulation-batches/{source.json()['id']}/operations-study"
            run_all(worker)
            assert guest.get(url).status_code == 404
            preview = owner.get(url).json()
            assert preview["additional_runs"] == 6 and preview["options"][0]["batch_id"] is None
            body = {"fingerprint": preview["fingerprint"]}
            limited = owner.post(url, json=body)
            assert limited.status_code == 409 and "한도" in limited.text
            assert owner.get(url).json() == preview
            assert owner.get("/v1/workspace/simulation-usage").json()["reserved"] == 0
            token = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()["token"]
            guest.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
            assert guest.get(url).json() == preview and guest.post(url, json=body).status_code == 403
    finally:
        worker.engine.dispose()
        app.state.engine.dispose()
