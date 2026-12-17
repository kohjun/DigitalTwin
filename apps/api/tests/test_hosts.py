"""Hosts have authority only while their reviewed place, publication and ownership match."""

from uuid import UUID

import pytest
from edt_api.collections import OWN, PUBLIC
from edt_api.host_models import HostDecision
from edt_api.hosts import HOSTS
from edt_api.main import create_app
from edt_api.settings import Settings
from edt_api.workspace_models import Account, Membership
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.api.tests.test_collections import LOCATION, _publish, _source
from apps.api.tests.test_rehearsal_sharing import register

PROOF = {"business": "늘봄", "contact": "private@example.test", "evidence": "private authorization record"}
STOCK = [{"name": "의자", "quantity": 10}, {"name": "원탁", "quantity": 0}]


@pytest.fixture
def desks(workspace_app, workspace_database, tmp_path):
    initial, _ = workspace_app
    with TestClient(initial) as first, TestClient(initial) as second:
        register(first, "venue-owner")
        admin_workspace = register(second, "reviewer")
    with Session(initial.state.engine) as db:
        # An allowlisted applicant cannot clear their own application.
        reviewers = tuple(str(i) for i in db.scalars(select(Account.id)))
    app = create_app(Settings(database_url=workspace_database[0], storage_dir=tmp_path,
                              workspace_required=True, host_reviewers=reviewers))
    try:
        with TestClient(app) as owner, TestClient(app) as admin, TestClient(app) as other, TestClient(app) as guest:
            for who, name in [(owner, "venue-owner"), (admin, "reviewer")]:
                who.post("/v1/account/login", json={
                    "email": name + "@example.test", "password": "rehearsal-sharing-tests",
                }).raise_for_status()
            register(other, "other-host")
            yield owner, admin, other, guest, admin_workspace
    finally:
        app.state.engine.dispose()


def apply(owner, entry):
    return owner.post(HOSTS, json={"entry_id": entry, **PROOF}).raise_for_status().json()


def decide(reviewer, record, action="approve"):
    return reviewer.post(f"{HOSTS}/{record['id']}/review", json={
        "decision": action, "reason": "private review outcome", "version": record["version"],
    })


def manage(owner, record, **changes):
    update = {"entry_id": record["entry_id"], "inventory": STOCK, "notes": "반납은 안내 데스크에서",
              "version": record["version"], **changes}
    return owner.put(f"{HOSTS}/{record['id']}", json=update)


def official(guest):
    response = guest.get(PUBLIC, params={"official_only": True}).raise_for_status()
    assert "private" not in response.text
    return [entry["official"] for entry in response.json()]


def test_host_private_evidence_and_independent_reviewer(desks):
    owner, admin, other, guest, admin_workspace = desks
    assert guest.get(HOSTS).status_code == 401
    entry = _publish(owner, _source(owner))
    assert other.post(HOSTS, json={"entry_id": entry, **PROOF}).status_code == 404
    assert owner.post(HOSTS, json={"entry_id": "cafe", **PROOF}).status_code == 404
    bad = owner.post(HOSTS, json={"entry_id": entry, **PROOF, "status": "approved"})
    assert bad.status_code == 422 and "private" not in bad.text
    pending = apply(owner, entry)
    assert pending["status"] == "pending" and pending["version"] == 1 and not pending["active"]
    assert owner.post(HOSTS, json={"entry_id": entry, **PROOF}).status_code == 409
    assert manage(owner, pending).status_code == 409
    assert not official(guest)
    assert not owner.get(HOSTS).json()["review"]
    assert admin.get(HOSTS).json()["review"][0]["can_review"]
    assert "private" not in other.get(HOSTS).text
    assert decide(owner, pending).status_code == decide(other, pending).status_code == 403
    declined = decide(admin, pending, "decline").raise_for_status().json()
    assert declined["status"] == "declined" and not declined["active"]
    assert decide(admin, declined).status_code == 409
    pending = apply(owner, entry)
    invitation = owner.post("/v1/account/invitations", json={"role": "editor"}).raise_for_status().json()
    admin.post("/v1/account/invitations/accept", json={"token": invitation["token"]}).raise_for_status()
    assert "private" not in admin.get(HOSTS).text
    assert admin.post(HOSTS, json={"entry_id": entry, **PROOF}).status_code == 403
    admin.post(f"/v1/account/workspaces/{admin_workspace}/select").raise_for_status()
    assert decide(admin, pending).status_code == 403


def test_official_inventory_same_floor_swap_and_automatic_revocation(desks):
    owner, admin, other, guest, _ = desks
    first = _publish(owner, _source(owner))
    second = _publish(owner, _source(owner), floor="1F")
    elsewhere = _publish(owner, _source(owner), floor="2층")
    entry = apply(owner, first)
    live = decide(admin, entry).raise_for_status().json()
    assert live["status"] == "approved" and live["active"]
    assert official(guest)[0]["entry_id"] == first
    assert manage(other, live).status_code == 404
    assert manage(owner, live, entry_id=elsewhere).status_code == 409
    assert manage(owner, live, inventory=STOCK + STOCK).status_code == 422
    assert manage(owner, live, inventory=[{"name": "의자", "quantity": -1}]).status_code == 422
    updated = manage(owner, live, entry_id=second).raise_for_status().json()
    assert manage(owner, updated).raise_for_status().json() == updated
    assert manage(owner, live).status_code == decide(admin, live, "revoke").status_code == 409
    assert updated["version"] == 3
    assert official(guest) == [{
        "id": entry["id"], "entry_id": second, "business": PROOF["business"],
        "version": 3, "inventory": STOCK, "notes": updated["notes"],
    }]
    assert guest.get(PUBLIC + "/" + first).json()["item"]["official"] is None
    owner.delete(OWN + "/" + first).raise_for_status()
    owner.patch(OWN + "/" + second, json=LOCATION).raise_for_status()
    assert official(guest)
    owner.patch(OWN + "/" + second, json={**LOCATION, "floor": "2층"}).raise_for_status()
    assert not official(guest)
    owner.patch(OWN + "/" + second, json=LOCATION).raise_for_status()
    assert not official(guest)
    assert owner.get(HOSTS).json()["mine"][0]["status"] == "revoked"
    decide(admin, apply(owner, second)).raise_for_status()
    owner.delete(OWN + "/" + second).raise_for_status()
    assert not official(guest)
    assert owner.get(HOSTS).json()["mine"][0]["status"] == "revoked"


def test_dispute_freezes_authority_and_reserves_place_until_revocation(desks, workspace_app):
    owner, admin, other, guest, _ = desks
    first = apply(owner, _publish(owner, _source(owner)))
    competitor = apply(other, _publish(other, _source(other), floor="1F"))
    approved = decide(admin, first).raise_for_status().json()
    assert decide(admin, competitor).status_code == 409
    suspended = decide(admin, approved, "suspend").raise_for_status().json()
    assert not official(guest) and not suspended["active"]
    assert manage(owner, suspended).status_code == 409
    assert decide(admin, competitor).status_code == 409
    restored = decide(admin, suspended).raise_for_status().json()
    assert restored["active"] and official(guest)
    revoked = decide(admin, restored, "revoke").raise_for_status().json()
    assert not official(guest) and not revoked["active"]
    assert manage(owner, revoked).status_code == 409
    assert decide(admin, revoked).status_code == 409
    decide(admin, competitor).raise_for_status()
    assert official(guest)[0]["id"] == competitor["id"]
    with Session(workspace_app[0].state.engine) as db, db.begin():
        actions = db.scalars(select(HostDecision.action).where(
            HostDecision.host_id == UUID(first["id"])
        ).order_by(HostDecision.version)).all()
        assert actions == ["apply", "approve", "suspend", "approve", "revoke"]
        member = db.scalar(select(Membership).join(Account).where(Account.email == "other-host@example.test"))
        member.role = "editor"
    assert not official(guest)
    assert not other.get(HOSTS).json()["mine"]
