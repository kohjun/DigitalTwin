"""Exercise the requester, host and reviewer through their independent sessions."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from edt_api.workspace_models import Account
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.api.tests.test_collections import OWN, _publish, _source
from apps.api.tests.test_hosts import apply, decide, manage
from apps.api.tests.test_rehearsal_sharing import register

ROOT = "/v1/rentals"


@contextmanager
def rental_case(app):
    with TestClient(app) as host, TestClient(app) as renter, TestClient(app) as reviewer:
        register(host, "rental-host")
        register(renter, "rental-guest")
        register(reviewer, "rental-review")
        with Session(app.state.engine) as db:
            account = db.scalar(select(Account.id).where(Account.email == "rental-review@example.test"))
        settings = app.state.settings
        previous = settings.host_reviewers
        object.__setattr__(settings, "host_reviewers", (str(account),))
        try:
            entry = _publish(host, _source(host))
            approved = decide(reviewer, apply(host, entry)).raise_for_status().json()
            space = manage(host, approved).raise_for_status().json()
            yield host, renter, reviewer, entry, space
        finally:
            object.__setattr__(settings, "host_reviewers", previous)


@pytest.fixture
def case(workspace_app):
    with rental_case(workspace_app[0]) as data:
        yield data


def inquiry(space):
    starts = (datetime.now(UTC) + timedelta(days=2)).replace(hour=6, minute=0, second=0, microsecond=0)
    return {
        "request_id": str(uuid4()), "host_id": space["id"], "host_version": space["version"],
        "starts_at": starts.isoformat(), "ends_at": (starts + timedelta(hours=2)).isoformat(),
        "guests": 8, "contact": "organizer@example.test", "message": "독서 모임",
        "equipment": [{"name": "의자", "quantity": 8}],
    }


def quote(host, key, amount=50000):
    return host.post(f"{ROOT}/{key}/reply", json={"decision": "quote", "message": "집기 포함", "amount_krw": amount})


def quoted(host, renter, space, amount=50000):
    key = renter.post(ROOT, json=inquiry(space)).raise_for_status().json()["id"]
    quote(host, key, amount).raise_for_status()
    return key


def test_private_plan_duplicate_and_cancellation(case):
    host, renter, reviewer, _, space = case
    ref = _source(renter)
    preview = renter.post(OWN + "/preview", json=ref).raise_for_status().json()
    attachment = {**ref, "preview_id": preview["preview_id"]}
    body = dict(inquiry(space), attachment=attachment)
    assert renter.post(ROOT, json={**body, "attachment": {**attachment, "revision": 0}}).status_code == 409
    assert renter.post(ROOT, json={**body, "attachment": {**attachment, "preview_id": "a"*64}}).status_code == 409
    with ThreadPoolExecutor(2) as workers:
        first, second = workers.map(lambda _: renter.post(ROOT, json=body).raise_for_status().json(), range(2))
    assert first == second and first["attachment"]["custom"] and first["attachment"]["revision"] == 1
    assert renter.post(ROOT, json={**body, "guests": 10}).status_code == 409
    assert renter.post(ROOT, json={**body, "request_id": str(uuid4())}).status_code == 409
    assert reviewer.get(ROOT).json() == []
    inbox = host.get(ROOT)
    assert len(inbox.json()) == 1 and inbox.json()[0]["incoming"]
    for secret in ("private-team", "private_object", "private-tag", ref["layout_id"], preview["preview_id"]):
        assert secret not in inbox.text
    key = first["id"]
    assert quote(reviewer, key).status_code == quote(renter, key).status_code == 404
    assert quote(host, key, -1).status_code == 422
    assert quote(host, key).json()["status"] == "quoted"
    assert quote(host, key, 70000).status_code == 409
    assert renter.get(ROOT).json()[0]["amount_krw"] == 50000
    assert host.post(f"{ROOT}/{key}/cancel").status_code == 404
    assert renter.post(f"{ROOT}/{key}/cancel").json()["status"] == "cancelled"
    assert host.get(ROOT).json()[0]["status"] == "cancelled"


def test_terms_recheck_authority_and_equipment(case):
    host, renter, reviewer, entry, space = case
    body = inquiry(space)
    for change in ({"guests": 0}, {"ends_at": body["starts_at"]}, {"equipment": body["equipment"] * 2},
                   {"equipment": [{"name": "의자", "quantity": 11}]}, {"amount_krw": 100}):
        result = renter.post(ROOT, json={**body, **change})
        assert result.status_code == 422 and "organizer@" not in result.text
    assert host.post(ROOT, json=body).status_code == 403
    key = renter.post(ROOT, json=body).json()["id"]
    assert not host.get(ROOT).json()[0]["attachment"]["custom"]
    space = manage(host, space, notes="새 운영 시간").raise_for_status().json()
    assert quote(host, key).status_code == 409
    assert not renter.get(ROOT).json()[0]["current"]
    new = renter.post(ROOT, json=inquiry(space)).raise_for_status().json()
    assert host.post(ROOT + "/" + new["id"] + "/reply", json={
        "decision": "decline", "message": "대관 불가",
    }).json()["status"] == "declined"
    key = quoted(host, renter, space)
    revoked = decide(reviewer, space, "suspend").raise_for_status().json()
    assert host.get(ROOT).json() == []
    assert not renter.get(ROOT).json()[0]["current"]
    assert renter.post(f"{ROOT}/{key}/payments/prepare", json={"amount_krw": 50000}).status_code == 409
    assert renter.post(ROOT, json=inquiry(space)).status_code == 409
    assert decide(reviewer, revoked, "approve").status_code == 200
    assert host.delete(f"{OWN}/{entry}").status_code == 204
    assert host.get(ROOT).json() == []
    assert renter.get(ROOT).json()[0]["status"] == "quoted"
