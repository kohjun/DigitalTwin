"""A project key is not a session and access follows the issuing membership."""

import uuid
from datetime import UTC, datetime, timedelta

from edt_api.external_access import ACCESS, authorize
from edt_api.workspace_models import ExternalGrant, ExternalProposal
from edt_api.workspaces import digest
from fastapi import Request
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from apps.api.tests.test_rehearsal_sharing import register


def _probe(app):
    @app.get("/probe")
    def read_access(request: Request):
        with Session(app.state.engine) as db:
            grant, member = authorize(db, request)
            return {"venue_id": grant.venue_id, "workspace_id": member.workspace_id}


def _project(team):
    return team.post("/v1/venues", json={"name": "아트홀", "venue_type": "hall"}).raise_for_status().json()["id"]


def test_key_shown_once_and_restricted_to_issuing_project(workspace_app):
    app, _ = workspace_app
    _probe(app)
    with TestClient(app) as owner, TestClient(app) as other, TestClient(app) as external:
        workspace = register(owner, "grant-owner")
        other_workspace = register(other, "other-team")
        body = {"name": "  외부 배치 도구  ", "venue_id": _project(owner)}
        assert external.post(ACCESS, json=body).status_code == 401
        assert other.post(ACCESS, json=body).status_code == 404
        assert owner.post(ACCESS, json=body, headers={"X-Workspace-Id": other_workspace}).status_code == 409
        assert owner.post(ACCESS, json=body, headers={"origin": "https://untrusted.test"}).status_code == 403
        assert owner.post(ACCESS, json={**body, "name": " "}).status_code == 422
        issued = owner.post(ACCESS, json=body, headers={"X-Workspace-Id": workspace})
        assert issued.status_code == 201 and "no-store" in issued.headers["cache-control"]
        grant = issued.json()
        token = grant.pop("token")
        assert grant["name"] == "외부 배치 도구" and grant["workspace_id"] == workspace
        grants = owner.get(ACCESS)
        assert grants.json() == [grant] and "no-store" in grants.headers["cache-control"]
        assert other.get(ACCESS).json() == []
        assert other.delete(f"{ACCESS}/{grant['id']}").status_code == 404
        assert owner.get("/probe").status_code == 401
        headers = {"Authorization": f"Bearer {token}"}
        assert external.get("/probe", headers=headers).status_code == 403
        assert external.get("/probe", headers={**headers, "X-Workspace-Id": other_workspace}).status_code == 403
        headers["X-Workspace-Id"] = workspace
        assert external.get("/probe", headers=headers).json() == {
            "workspace_id": workspace, "venue_id": body["venue_id"],
        }
        assert external.get(ACCESS, headers=headers).status_code == 401
        assert external.delete(f"{ACCESS}/{grant['id']}", headers=headers).status_code == 401
        grant_id, proposal_id = uuid.UUID(grant["id"]), uuid.uuid4()
        with Session(app.state.engine) as db, db.begin():
            row = db.get(ExternalGrant, grant_id)
            assert row.digest == digest(token) and row.expires_at - row.created_at == timedelta(days=7)
            db.add(ExternalProposal(id=proposal_id, grant_id=grant_id, request_id=uuid.uuid4(),
                                    layout_id=uuid.uuid4(), base_revision=0, payload={}))
        assert owner.delete(f"{ACCESS}/{grant_id}").status_code == 204
        assert external.get("/probe", headers=headers).status_code == 401
        assert owner.get(ACCESS).json() == []
        with Session(app.state.engine) as db:
            assert db.get(ExternalProposal, proposal_id) is None


def test_expiry_demotion_and_membership_removal_block_bearer_access(workspace_app):
    app, _ = workspace_app
    _probe(app)
    with TestClient(app) as owner, TestClient(app) as editor, TestClient(app) as external:
        workspace = register(owner, "team-owner")
        register(editor, "team-editor")
        invite = owner.post("/v1/account/invitations", json={"role": "editor"}).raise_for_status().json()
        editor.post("/v1/account/invitations/accept", json={"token": invite["token"]}).raise_for_status()
        path = f"/v1/account/workspaces/{workspace}/members"
        member = next(m for m in owner.get(path).json() if m["role"] == "editor")
        body = {"venue_id": _project(owner), "name": "행사 배치 검토"}
        grant = editor.post(ACCESS, json=body).raise_for_status().json()
        assert owner.get(ACCESS).json() == []
        assert owner.delete(f"{ACCESS}/{grant['id']}").status_code == 404
        headers = {"Authorization": "Bearer " + grant["token"], "X-Workspace-Id": workspace}
        assert external.get("/probe", headers=headers).status_code == 200
        with Session(app.state.engine) as db, db.begin():
            db.get(ExternalGrant, uuid.UUID(grant["id"])).expires_at = datetime.now(UTC) - timedelta(seconds=5)
        assert external.get("/probe", headers=headers).status_code == 401
        assert editor.get(ACCESS).json() == []
        second = editor.post(ACCESS, json=body).raise_for_status().json()
        headers["Authorization"] = "Bearer " + second["token"]
        own = owner.post(ACCESS, json=body).raise_for_status().json()
        owner.patch(f"{path}/{member['id']}", json={"role": "viewer"}).raise_for_status()
        assert external.get("/probe", headers=headers).status_code == 401
        assert editor.get(ACCESS).status_code == 403
        assert editor.post(ACCESS, json=body).status_code == 403
        owner.patch(f"{path}/{member['id']}", json={"role": "editor"}).raise_for_status()
        assert editor.get(ACCESS).json() == []
        assert external.get("/probe", headers=headers).status_code == 401
        assert [grant["id"] for grant in owner.get(ACCESS).json()] == [own["id"]]
        third = editor.post(ACCESS, json=body).raise_for_status().json()
        headers["Authorization"] = "Bearer " + third["token"]
        assert external.get("/probe", headers=headers).status_code == 200
        owner.delete(f"{path}/{member['id']}").raise_for_status()
        assert external.get("/probe", headers=headers).status_code == 401
        with Session(app.state.engine) as db:
            assert db.get(ExternalGrant, uuid.UUID(third["id"])) is None
