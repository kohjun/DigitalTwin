"""The external edit path must use editor commands and the same collision diagnostics."""

import json
from uuid import UUID, uuid4

import pytest
from edt_api.external_layouts import Change, commit_layout, inspect_layout, list_layouts, preview_layout
from edt_api.main import create_app
from edt_api.settings import Settings
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy.orm import Session

from apps.api.tests.test_events import booth, new_event, send


@pytest.mark.parametrize("delta", [
    {}, {"dx_m": True}, {"dx_m": 81}, {"dy_m": float("nan")},
    {"rotation_deg": 360}, {"dx_m": 1, "model_asset_id": "unexpected"},
    {"furniture_design": {}}, {"furniture_design": {"style": "unknown"}},
    {"furniture_design": {"color": "url(fake)"}}, {"furniture_design": {"material": "oak", "asset": "private"}},
])
def test_external_change_rejects_invalid_delta(delta):
    with pytest.raises(ValidationError):
        Change(object_id="chair", **delta)


def test_external_preview_matches_editor_and_approval_can_be_rolled_back(database_url, tmp_path):
    app = create_app(Settings(database_url=database_url, storage_dir=tmp_path))
    try:
        with TestClient(app) as client:
            event = new_event(client)
            venue_id = UUID(event["venue_id"])
            layout_id = UUID(event["layouts"][0]["id"])
            a, b = booth("chair", [8, 4]), booth("other", [12, 4])
            a["object"].update(seat_count=1, tags=["private-note"], model_preset="chair_wood")
            first = send(client, layout_id, 0, [a, b]).json()
            assert first["revision"] == 1
            commands = [{"op": "move_object", "id": "chair", "center": [12, 4]}]
            web = send(client, layout_id, 1, commands, dry_run=True).json()
            conflict = [Change(object_id="chair", dx_m=4)]
            valid = [Change(object_id="chair", dy_m=1, rotation_deg=-90)]
            key = venue_id, layout_id, 1
            with Session(app.state.engine) as db:
                listed = list_layouts(db, venue_id)
                assert len(listed) == 1 and listed[0]["seat_count"] == 1
                overview = inspect_layout(db, *key)
                assert listed[0].items() <= overview.items()
                assert overview["objects"][0]["center"] == [8, 4]
                assert "private-note" not in json.dumps(overview)
                assert "chair_wood" not in json.dumps(overview)
                with pytest.raises(HTTPException) as wrong:
                    inspect_layout(db, uuid4(), layout_id, 1)
                assert wrong.value.status_code == 404
                with pytest.raises(HTTPException) as stale:
                    preview_layout(db, venue_id, layout_id, 0, valid)
                assert stale.value.status_code == 409
                with pytest.raises(HTTPException) as duplicates:
                    preview_layout(db, *key, valid + valid)
                assert duplicates.value.status_code == 422
                preview = preview_layout(db, *key, conflict)
                assert preview["report"]["blocked"]
                assert preview["report"]["issues"] == web["report"]["issues"]
                with pytest.raises(HTTPException) as blocked:
                    commit_layout(db, *key, conflict)
                assert blocked.value.status_code == 422
                preview = preview_layout(db, *key, valid, lock=True)
                assert preview["changes"][0]["after"] == {"center": [8, 5], "rotation_deg": 270}
                assert inspect_layout(db, *key) == overview
                with pytest.raises(HTTPException) as unsupported:
                    preview_layout(db, *key, [Change(object_id="other", furniture_design={"material": "oak"})])
                assert unsupported.value.status_code == 422
                assert commit_layout(db, *key, valid) == 2
                assert inspect_layout(db, venue_id, layout_id, 2)["objects"][0]["center"] == [8, 5]
                db.rollback()
            assert client.get(f"/v1/layouts/{layout_id}").json()["layout"]["revision"] == 1
    finally:
        app.state.engine.dispose()
