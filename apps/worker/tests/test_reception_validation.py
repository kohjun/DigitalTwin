"""Run the timed reception workflow through a disposable PostgreSQL database and a real worker."""

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime

from edt_api import field, field_capture
from edt_api.sim_models import SimulationBatch
from sqlalchemy.orm import Session

from apps.worker.tests.test_simulation_flow import add, configure_booth, new_layout, place, run_all

pytest_plugins = ["apps.worker.tests.test_simulation_flow"]


def test_reception_samples_compare_and_refit_the_frozen_seeds(client, worker, monkeypatch):
    class Morning(datetime):
        @classmethod
        def now(cls, tz=UTC):
            return datetime(2026, 12, 20, 4, 0, tzinfo=UTC).astimezone(tz)

    monkeypatch.setattr(field, "datetime", Morning)
    monkeypatch.setattr(field_capture, "datetime", Morning)
    event, layout = new_layout(client, participants=6)
    place(client, layout, [
        add("reception", "desk", [8, 4]), configure_booth("desk"), add("booth", "exhibit", [14, 10]),
    ])
    batches = "/v1/simulation-batches"
    submission = client.post(batches, json={"layout_id": layout, "run_count": 1})
    assert submission.status_code == 201, submission.text
    source = submission.json()["id"]
    run_all(worker)
    baseline = client.get(f"{batches}/{source}").json()
    stats = baseline["aggregate"]["objects"]["desk"]
    assert stats["queue_join_mean_s"]["mean"] >= 0
    event_url = f"/v1/events/{event['id']}"
    capture = event_url + "/reception-samples/"

    def record(arrived, started=None, finished=None, mode="practice"):
        body = {
            "mode": mode, "expected_version": 0, "layout_id": layout, "station_id": "desk",
            "arrived_at": arrived, "started_at": started, "finished_at": finished,
        }
        key = str(uuid.uuid4())
        client.put(capture + key, json=body).raise_for_status()
        return key, body

    day = "2026-12-20T"
    record(day+"11:59:00+09:00")
    frozen = client.post(event_url+"/predictions", json={"batch_id": source}).json()
    assert frozen["blind"] is True  # Practice never counts as field evidence.
    root = f"/v1/predictions/{frozen['id']}"
    report = root + "/reception-report"
    rerun = root + "/reception-rerun"
    practice = {"mode": "practice"}
    assert client.post(rerun, params=practice).status_code == 422
    record(day+"12:00:00+09:00", day+"12:00:12+09:00")
    record(day+"12:01:00+09:00", day+"12:01:08+09:00", day+"12:01:50+09:00")
    before = client.get(report, params=practice).json()
    assert before["synthetic"] and before["can_rerun"] and before["run_count"] == 1
    desk = before["stations"][0]
    assert desk["arrival"]["samples"] == 3 and desk["arrival"]["observed"] == 12*3600
    assert desk["arrival"]["predicted"] == 13.5*3600 + stats["queue_join_mean_s"]["mean"]
    assert desk["wait"]["samples"] == 2 and desk["wait"]["observed"] == 10
    assert desk["service"] == {
        "samples": 1, "observed": 42, "predicted": 30, "error": 12, "adjusted": None, "adjusted_error": None,
    }
    assert client.get(report).json()["stations"][0]["arrival"]["samples"] == 0
    # Updating or clearing the older, separate aggregated data does not mix or erase these timing samples.
    client.put(event_url+"/actuals", json={"observations": [
        {"kind": "service_time", "target_ref": "desk", "value": 1000, "method": "stopwatch"},
    ]}).raise_for_status()
    client.put(event_url+"/actuals", json={"observations": []}).raise_for_status()
    assert client.get(report, params=practice).json() == before
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: client.post(rerun, params=practice), range(2)))
    for response in responses:
        response.raise_for_status()
    outputs = [r.json() for r in responses]
    fit = outputs[0]["id"]
    assert fit != source and outputs[1]["id"] == fit
    assert sorted(o["reused"] for o in outputs) == [False, True]
    provenance = outputs[0]["trust"]["reception_calibration"]
    assert provenance["prediction_id"] == frozen["id"] and provenance["mode"] == "practice"
    assert len(provenance["sample_hash"]) == 64 and provenance["completed_by_station"] == {"desk": 1}
    assert [r["seed"] for r in outputs[0]["runs"]] == [r["seed"] for r in baseline["runs"]]
    run_all(worker)
    after = client.get(report, params=practice).json()
    assert after["stations"][0]["service"]["adjusted_error"] == 0
    assert after["stations"][0]["wait"]["adjusted"] is not None
    assert not after["can_rerun"] and not after["stale"]
    assert client.post(rerun, params=practice).json()["id"] == fit
    assert client.post(event_url+"/predictions", json={"batch_id": fit}).status_code == 422
    assert client.get(report).json()["reception_rerun"] is None
    assert client.get(root+"/report").json()["prediction"]["rerun_batch"] is None
    assert client.get("/v1/behavior-models").json() == []
    assert client.get(f"{batches}/{source}").json()["aggregate"] == baseline["aggregate"]
    key, body = record(day+"12:03:00+09:00", day+"12:03:02+09:00", day+"12:03:12+09:00")
    stale = client.get(report, params=practice).json()
    assert stale["stale"] and stale["can_rerun"] and stale["stations"][0]["service"]["adjusted"] is None
    updated = client.post(rerun, params=practice).json()
    assert updated["id"] != fit
    run_all(worker)
    assert client.get(report, params=practice).json()["stations"][0]["service"]["adjusted"] == 26
    client.put(capture+key, json={**body, "expected_version": 1, "voided": True}).raise_for_status()
    assert client.get(report, params=practice).json()["stale"]
    restored = client.post(rerun, params=practice).json()
    assert restored["id"] == fit and restored["reused"]
    assert client.get(report, params=practice).json() == after
    # A paper record entered late can reveal that the prediction was frozen after collection began.
    key, body = record(day+"12:00:00+09:00", day+"12:01:00+09:00", day+"12:02:00+09:00", "field")
    assert client.get(report).json()["stations"][0]["service"]["error"] == 30
    assert client.get(event_url+"/predictions").json()[0]["blind"] is False
    assert client.get(report, params=practice).json() == {**after, "blind": False}
    field_fit = client.post(rerun).json()
    assert field_fit["id"] != fit and field_fit["trust"]["reception_calibration"]["mode"] == "field"
    run_all(worker)
    assert client.get(report).json()["stations"][0]["service"]["adjusted"] == 60
    assert client.get(report, params=practice).json()["stations"][0]["service"]["adjusted"] == 42
    # Voiding the first genuine observation must not restore prospective status for a NEW prediction.
    client.put(capture+key, json={**body, "expected_version": 1, "voided": True}).raise_for_status()
    another = client.post(batches, json={"layout_id": layout, "run_count": 2}).json()["id"]
    run_all(worker)
    assert client.post(event_url+"/predictions", json={"batch_id": another}).json()["blind"] is False
    # Simulate an archived v2 result: unavailable arrival is never inferred from gate entries.
    with Session(client.app.state.engine) as db:
        row = db.get(SimulationBatch, uuid.UUID(source))
        aggregate = row.aggregate.copy()
        aggregate["objects"] = {"desk": {k: v for k, v in aggregate["objects"]["desk"].items() if k != "queue_join_mean_s"}}
        row.aggregate = aggregate
        db.commit()
    legacy = client.get(report, params=practice).json()["stations"][0]
    assert legacy["arrival"]["predicted"] is None and legacy["arrival"]["error"] is None
    assert legacy["service"]["predicted"] == 30
    # A desk can keep its ID after a redesign. Observations from the new revision are not paired.
    client.post(f"/v1/layouts/{layout}/commands", json={
        "base_revision": 1, "commands": [add("table", "side", [10, 10], (1, 1))],
    }).raise_for_status()
    record(day+"12:12:00+09:00", day+"12:12:02+09:00", day+"12:22:02+09:00")
    changed_layout = client.get(report, params=practice).json()
    assert changed_layout["excluded_samples"] == 1 and not changed_layout["stale"]
    assert changed_layout["stations"][0]["service"]["samples"] == 1


def test_freezing_after_gate_open_is_retrospective_even_before_event(client, worker, monkeypatch):
    class AfterGate(datetime):
        @classmethod
        def now(cls, tz=UTC):
            # 13:35 in Korea: the gate opened at 13:30 for the 14:00 event.
            return datetime(2026, 12, 20, 4, 35, tzinfo=UTC).astimezone(tz)

    monkeypatch.setattr(field, "datetime", AfterGate)
    event, layout = new_layout(client, participants=4)
    place(client, layout, [add("booth", "exhibit", [14, 10])])
    batch = client.post("/v1/simulation-batches", json={"layout_id": layout, "run_count": 1})
    batch.raise_for_status()
    run_all(worker)
    result = client.post(f"/v1/events/{event['id']}/predictions", json={"batch_id": batch.json()["id"]})
    result.raise_for_status()
    assert result.json()["blind"] is False
