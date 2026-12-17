"""A drawing selected in one workspace cannot create a project in another tab's workspace."""

import uuid
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from edt_api.main import create_app
from edt_api.settings import Settings
from fastapi.testclient import TestClient


def test_drawing_start_stays_with_selected_workspace(workspace_app, tmp_path, monkeypatch):
    monkeypatch.setenv("PGTZ", "Asia/Seoul")
    app, config = workspace_app
    body = {"name": "현장 도면", "venue_type": "hotel"}
    with TestClient(app) as first_tab, TestClient(app) as other_owner:

        def register(client, email):
            return (
                client.post(
                    "/v1/account/register",
                    json={"email": email, "workspace_name": email, "password": "two-tab-password"},
                )
                .raise_for_status()
                .json()["active"]
            )

        first = register(first_tab, "plans-one@example.test")
        second = register(other_owner, "plans-two@example.test")
        invitation = other_owner.post("/v1/account/invitations", json={"role": "editor"}).raise_for_status()
        first_tab.post(
            "/v1/account/invitations/accept", json={"token": invitation.json()["token"]}
        ).raise_for_status()
        first_tab.post(f"/v1/account/workspaces/{first}/select").raise_for_status()
        # Both tabs reference the same server session. The second one changes its active team.
        with TestClient(app, cookies=first_tab.cookies) as second_tab:
            second_tab.post(f"/v1/account/workspaces/{second}/select").raise_for_status()
            stale = first_tab.post("/v1/venues", json={**body, "expected_workspace_id": first})
            assert stale.status_code == 409
            assert (
                first_tab.post("/v1/venues", json={**body, "expected_workspace_id": None}).status_code == 409
            )
            assert other_owner.get("/v1/venues").raise_for_status().json() == []
            second_tab.post(f"/v1/account/workspaces/{first}/select").raise_for_status()
            assert first_tab.get("/v1/venues").raise_for_status().json() == []
            request = {**body, "expected_workspace_id": first, "request_id": str(uuid.uuid4())}
            barrier = Barrier(2)

            def submit(_):
                with TestClient(app, cookies=first_tab.cookies) as tab:
                    barrier.wait(timeout=10)
                    return tab.post("/v1/venues", json=request).raise_for_status().json()

            with ThreadPoolExecutor(max_workers=2) as threads:
                created, duplicate = list(threads.map(submit, range(2)))
            assert created == duplicate and len(first_tab.get("/v1/venues").json()) == 1
            assert created["created_at"].endswith("Z")
            assert len(created["versions"]) == 1
            other_asset_base = "/v1/venues/" + created["id"]
            first_tab.patch(
                other_asset_base + "/name", json={"expected_name": body["name"], "name": "변경된 이름"}
            ).raise_for_status()
            replay = first_tab.post("/v1/venues", json=request).raise_for_status().json()
            assert replay["id"] == created["id"] and replay["name"] == "변경된 이름"
            assert first_tab.post("/v1/venues", json={**request, "name": "다른 도면"}).status_code == 409
            assert other_owner.get(other_asset_base + "/upload-capacity?kind=floor_plan").status_code == 404
            assert (
                other_owner.post(
                    other_asset_base + "/assets",
                    data={"kind": "floor_plan"},
                    files={"file": ("drawing.pdf", b"%PDF-fake", "application/pdf")},
                ).status_code
                == 404
            )
            assert other_owner.post("/v1/venues", json=body).status_code == 201

        with TestClient(app) as guest:
            assert guest.post("/v1/venues", json={**body, "expected_workspace_id": first}).status_code == 401

    local_app = create_app(
        Settings(database_url=config.get_main_option("sqlalchemy.url"), storage_dir=tmp_path)
    )
    try:
        with TestClient(local_app) as local:
            assert local.post("/v1/venues", json={**body, "expected_workspace_id": first}).status_code == 409
            assert local.post("/v1/venues", json={**body, "expected_workspace_id": None}).status_code == 201
    finally:
        local_app.state.engine.dispose()
