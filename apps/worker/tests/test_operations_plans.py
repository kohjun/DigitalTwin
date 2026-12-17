"""Exercise confirmation, versioned handoff and workspace rights using the real worker."""

import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

from alembic import command
from alembic.config import Config
from edt_api.main import create_app
from edt_api.workspace_models import Workspace
from edt_api.workspaces import schema_name
from edt_worker.main import Worker
from fastapi.testclient import TestClient
from sqlalchemy import inspect, select, text

from apps.worker.tests import test_operations_study
from apps.worker.tests.test_simulation_flow import add, configure_booth, new_layout, place, run_all

settings = test_operations_study.settings  # Each test module receives its own disposable PostgreSQL database.


def _account(client, name):
    response = client.post(
        "/v1/account/register",
        json={"workspace_name": name, "email": f"{name}@plan.example.test", "password": "test-plan-password"},
    )
    response.raise_for_status()


def test_confirmed_plan_survives_input_changes_and_conflicting_edits(settings, monkeypatch):
    private = replace(settings, workspace_required=True)
    app = create_app(private)
    worker = Worker(private)
    try:
        with TestClient(app) as owner, TestClient(app) as guest:
            _account(owner, "manager")
            _account(guest, "reviewer")
            event, layout = new_layout(owner, participants=6)
            place(owner, layout, [
                add("reception", "desk", [8, 4]),
                {**configure_booth("desk", service=(40, 60, 80)), "staff_required": 1},
                add("booth", "booth", [14, 10]),
            ])
            source = owner.post("/v1/simulation-batches", json={
                "layout_id": layout, "run_count": 1,
                "event_plan": {"kind": "exhibition", "participants": 6, "staff_count": 1,
                               "start": "14:00", "end": "14:15"},
            })
            source.raise_for_status()
            parent = source.json()["id"]
            study_url = f"/v1/simulation-batches/{parent}/operations-study"
            url = f"/v1/events/{event['id']}/operations-plan"
            assert owner.get(url).json() is None
            assert owner.get(url, params={"version": 1}).status_code == 404
            assert guest.get(url).status_code == 404

            run_all(worker)
            fingerprint = owner.get(study_url).json()["fingerprint"]
            request = {"baseline_id": parent, "option_key": "baseline", "fingerprint": fingerprint,
                       "expected_version": 0, "memo": " 개장 전 확인 "}
            assert owner.put(url, json=request).status_code == 422
            owner.post(study_url, json={"fingerprint": fingerprint}).raise_for_status()
            assert owner.put(url, json=request).status_code == 422
            run_all(worker)
            study = owner.get(study_url).json()
            assert study["status"] == "complete" and study["paired_seeds"] == 3
            options = {option["key"]: option for option in study["options"]}
            assert options["baseline"]["batch_id"] != parent
            assert owner.put(url, json={**request, "fingerprint": "0" * 64}).status_code == 409
            assert owner.put(url, json={**request, "memo": "가" * 501}).status_code == 422
            assert owner.put(url, json={**request, "option_key": "furniture"}).status_code == 422
            other, _ = new_layout(owner)
            assert owner.put(f"/v1/events/{other['id']}/operations-plan", json=request).status_code == 404
            assert owner.get(url).json() is None

            # The event lock also serializes two confirmations when there is no previous plan.
            with ThreadPoolExecutor(2) as pool:
                first, duplicate = list(pool.map(lambda _: owner.put(url, json=request), range(2)))
            first.raise_for_status()
            assert duplicate.status_code == 200 and first.json() == duplicate.json()
            v1 = first.json()
            assert v1["version"] == 1 and v1["selected_batch_id"] == options["baseline"]["batch_id"]
            assert v1["memo"] == "개장 전 확인" and v1["sheet"]["participants"] == 6
            assert v1["sheet"]["baseline_metrics"] == v1["sheet"]["selected_metrics"]
            assert v1["event_date"] == event["event_date"]
            assert v1["layout_revision"] == 1 and v1["layout_name"]

            token = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()["token"]
            guest.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
            assert guest.get(url).json() == v1
            assert guest.put(url, json=request).status_code == 403

            # A later decision and live furniture edits must not change the previously issued sheet.
            owner.post(f"/v1/layouts/{layout}/commands", json={
                "base_revision": 1, "commands": [{"op": "move_object", "id": "booth", "center": [15, 10]}],
            }).raise_for_status()
            changes = [{**request, "expected_version": 1, "option_key": key} for key in ("staff", "arrival")]
            with ThreadPoolExecutor(2) as pool:
                results = list(pool.map(lambda body: owner.put(url, json=body), changes))
            assert sorted(r.status_code for r in results) == [200, 409]
            v2 = next(r.json() for r in results if r.status_code == 200)
            assert v2["version"] == 2 and v2["selected_batch_id"] == options[v2["option_key"]]["batch_id"]
            assert owner.put(url, json=request).status_code == 409
            assert owner.get(url, params={"version": 3}).status_code == 404
            replay = {**request, "expected_version": 1, "option_key": v2["option_key"]}
            with monkeypatch.context() as patch:
                # A printed or reopened revision and a retried PUT need no simulation files or new work.
                def unexpected_input(*args):
                    raise AssertionError("issued sheet must be read from its snapshot")

                patch.setattr("edt_api.simulations.archived_input", unexpected_input)
                assert owner.put(url, json=replay).json() == v2
                assert guest.get(url, params={"version": 1}).json() == v1
                assert guest.get(url, params={"version": 2}).json() == guest.get(url).json() == v2
    finally:
        worker.engine.dispose()
        app.state.engine.dispose()


def test_operations_plan_migration_on_existing_workspaces(settings):
    config = Config(str(Path(__file__).parents[3] / "apps/api/alembic.ini"))
    config.set_main_option("sqlalchemy.url", settings.database_url.replace("%", "%%"))
    app = create_app(replace(settings, workspace_required=True))
    try:
        with TestClient(app) as client:
            _account(client, "migration-" + uuid.uuid4().hex)
        # The fresh workspace includes every tenant table added after revision 22bdedf159c8.
        with app.state.engine.begin() as db:
            workspace_id = db.scalar(select(Workspace.id).where(Workspace.name.like("migration-%")))
            schema = schema_name(workspace_id)
            db.execute(text(f'DROP TABLE "{schema}".place_conversation_receipt, "{schema}".place_conversation'))
            db.execute(text(f'DROP TABLE "{schema}".reception_adjustment, "{schema}".reception_sample'))
            db.execute(text(f'DROP TABLE "{schema}".operations_plan_revision'))
            db.execute(text(f'UPDATE "{schema}".alembic_version SET version_num = :version'),
                       {"version": "22bdedf159c8"})
        command.upgrade(config, "head")
        assert inspect(app.state.engine).has_table("operations_plan_revision", schema=schema)
        assert inspect(app.state.engine).has_table("reception_sample", schema=schema)
        assert inspect(app.state.engine).has_table("reception_adjustment", schema=schema)
        assert inspect(app.state.engine).has_table("place_conversation", schema=schema)
        assert inspect(app.state.engine).has_table("place_conversation_receipt", schema=schema)
    finally:
        app.state.engine.dispose()
