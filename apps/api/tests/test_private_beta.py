from datetime import UTC, datetime, timedelta

import pytest
from edt_api.beta import JOINUS, invite_owner, reserve
from edt_api.main import create_app
from edt_api.settings import Settings
from edt_api.workspace_models import Account, Invitation, Membership, Workspace
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

URL = "/v1/account"
OWNER = "owner@example.test"
EDITOR = "operator@example.test"


def credentials(email, token=""):
    return {"email": email, "password": "beta-fixture-key!", "invite_token": token}


@pytest.fixture
def beta(workspace_database, tmp_path):
    url, _ = workspace_database
    app = create_app(Settings(database_url=url, storage_dir=tmp_path, private_beta=True, workspace_required=True))
    try:
        yield app
    finally:
        app.state.engine.dispose()


def test_reservation_is_unclaimed_and_activation_is_one_time(beta):
    with Session(beta.state.engine) as db, db.begin():
        assert reserve(db).id == reserve(db).id == JOINUS
        assert not db.scalar(select(Account)) and not db.scalar(select(Membership))
        first = invite_owner(db, OWNER)
        second = invite_owner(db, OWNER)
    with TestClient(beta) as user:
        assert user.get(URL).json()["private_beta"]
        assert user.get("/v1/beta/access").status_code == 401
        for email, token in [(OWNER, ""), (EDITOR, second), (OWNER, first)]:
            assert user.post(URL + "/register", json={**credentials(email, token), "workspace_name": "other"}).status_code == 403
        assert user.post(URL + "/email-code", json={"purpose": "signup", "email": OWNER}).status_code == 403
        created = user.post(URL + "/register", json=credentials(OWNER.upper(), second))
        assert created.status_code == 201
        assert created.json()["workspaces"] == [{"id": str(JOINUS), "name": "조인어스", "role": "owner"}]
        assert user.get("/v1/beta/access").status_code == 204
        assert user.post(URL + "/register", json=credentials(OWNER, second)).status_code == 403
        assert user.post(URL + "/logout").status_code == 204
        assert user.get("/v1/beta/access").status_code == 401
        with Session(beta.state.engine) as db:
            assert db.scalars(select(Workspace)).one().id == JOINUS
            assert db.scalars(select(Membership)).one().role == "owner"
            assert db.scalar(select(Invitation)) is None
            with pytest.raises(ValueError, match="이미 등록"):
                invite_owner(db, OWNER)


def test_beta_member_is_scoped_revocable_and_can_rejoin(beta):
    with Session(beta.state.engine) as db, db.begin():
        token = invite_owner(db, OWNER)
    with TestClient(beta) as owner, TestClient(beta) as member:
        assert owner.post(URL + "/register", json=credentials(OWNER, token)).status_code == 201
        endpoint = URL + "/invitations"
        team = URL + "/workspaces/" + str(JOINUS)
        assert owner.post(endpoint, json={"role": "editor"}).status_code == 422
        assert owner.post(endpoint, json={"role": "owner", "email": EDITOR}).status_code == 422
        def invite(role):
            return owner.post(endpoint, json={"role": role, "email": EDITOR}).json()
        cancelled = invite("viewer")
        assert owner.delete(team + "/invitations/" + cancelled["id"]).status_code == 204
        assert member.post(URL + "/register", json=credentials(EDITOR, cancelled["token"])).status_code == 403
        link = invite("viewer")
        response = member.post(URL + "/register", json=credentials(EDITOR, link["token"]))
        assert response.status_code == 201 and response.json()["workspaces"][0]["role"] == "viewer"
        assert member.post(endpoint, json={"role": "editor", "email": OWNER}).status_code == 403
        members = owner.get(team + "/members").json()
        target = next(item["id"] for item in members if item["email"] == EDITOR)
        assert owner.delete(team + "/members/" + target).status_code == 204
        assert member.get("/v1/beta/access").status_code == 401
        assert member.post(URL + "/login", json=credentials(EDITOR)).status_code == 403
        invited = invite("editor")
        joined = member.post(URL + "/login", json=credentials(EDITOR, invited["token"]))
        assert joined.status_code == 200 and joined.json()["workspaces"][0]["role"] == "editor"
        assert member.get("/v1/beta/access").status_code == 204
        assert not owner.get(team + "/invitations").json()


def test_expired_link_has_no_side_effects(beta):
    with Session(beta.state.engine) as db, db.begin():
        token = invite_owner(db, OWNER)
        db.scalars(select(Invitation)).one().expires_at = datetime.now(UTC) - timedelta(seconds=1)
    with TestClient(beta) as user:
        assert user.post(URL + "/register", json=credentials(OWNER, token)).status_code == 403
    with Session(beta.state.engine) as db:
        assert not db.scalar(select(Account)) and not db.scalar(select(Membership))


def test_private_beta_rejects_local_studio(tmp_path):
    with pytest.raises(ValueError, match="팀 로그인"):
        Settings(database_url="", storage_dir=tmp_path, private_beta=True)
