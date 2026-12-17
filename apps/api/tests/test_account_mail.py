"""Run account workflows against migrated PostgreSQL, capturing only outbound mail."""

import re
import smtplib
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier

import pytest
from edt_api import account_mail
from edt_api.main import create_app
from edt_api.settings import Settings
from edt_api.workspace_models import MailChallenge, PasswordFailure
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

ACCOUNT = "/v1/account"
EMAIL = "owner+team@example.test"
LOGIN = {"email": EMAIL, "password": "first-password-test"}
SIGNUP = {**LOGIN, "workspace_name": "행사팀", "issue_recovery_code": True}
RESET = {"email": EMAIL, "new_password": "changed-password-test", "method": "email"}


@pytest.fixture
def mail_app(workspace_database, tmp_path, monkeypatch):
    url, _ = workspace_database
    settings = Settings(
        database_url=url, storage_dir=tmp_path, workspace_required=True,
        smtp_host="smtp.example.test", smtp_user="test-mail", smtp_sender="no-reply@example.test",
        smtp_password="mail-test-secret",
    )
    outbox = []

    def capture(config, recipient, subject, body):
        assert config.smtp_host == "smtp.example.test"
        outbox.append((recipient, subject, body))

    monkeypatch.setattr(account_mail, "deliver", capture)
    app = create_app(settings)
    try:
        yield app, outbox
    finally:
        app.state.engine.dispose()


@pytest.fixture
def clock(monkeypatch):
    # Advance the mail clock only. Login sessions still use real time.
    class Clock:
        current = datetime.now(UTC)

        @classmethod
        def now(cls, zone):
            return cls.current.astimezone(zone)

    monkeypatch.setattr(account_mail, "datetime", Clock)
    return Clock


def send(client, purpose="signup", email=EMAIL):
    return client.post(ACCOUNT + "/email-code", json={"purpose": purpose, "email": email})


def latest_code(outbox):
    recipient, subject, body = outbox[-1]
    assert subject.startswith("[DreyfussLab] ")
    assert recipient == EMAIL
    [code] = re.findall(r"\b[0-9]{8}(?![0-9])", body)
    return code


def signup(client, outbox):
    assert send(client).status_code == 204
    response = client.post(ACCOUNT + "/register", json={**SIGNUP, "email_code": latest_code(outbox)})
    assert response.status_code == 201
    return response.json()


def test_password_limit_is_shared_and_reset_restores_access(mail_app):
    app, outbox = mail_app
    with TestClient(app) as owner, TestClient(app) as visitor:
        created = signup(owner, outbox)
        for _ in range(5):
            wrong = {"email": EMAIL.upper(), "password": "incorrect"}
            assert visitor.post(ACCOUNT + "/login", json=wrong).status_code == 401
        assert owner.post(ACCOUNT + "/recovery-code", json={"password": "incorrect"}).status_code == 403
        denied = visitor.post(ACCOUNT + "/login", json=LOGIN)
        assert denied.status_code == 429 and 0 < int(denied.headers["retry-after"]) <= 60
        assert owner.get(ACCOUNT).json()["active"] == created["active"]
        # Failed attempts do not lock another address or disclose membership.
        other = {"email": "other@example.test", "password": "incorrect"}
        assert visitor.post(ACCOUNT + "/login", json=other).status_code == 401
        assert visitor.post(ACCOUNT + "/reset-password", json={
            **RESET, "method": "recovery", "recovery_code": created["recovery_code"],
        }).status_code == 204
        assert visitor.post(ACCOUNT + "/login", json={**LOGIN, "password": RESET["new_password"]}).status_code == 200
        assert not owner.get(ACCOUNT).json()["active"]


def test_password_limit_expires_without_extending_on_denial(mail_app):
    app, outbox = mail_app
    with TestClient(app) as client:
        signup(client, outbox)
        with Session(app.state.engine) as db:
            for _ in range(6):
                assert client.post(ACCOUNT + "/login", json={**LOGIN, "password": "wrong"}).status_code == 401
            record = db.scalars(select(PasswordFailure)).one()
            assert record.recipient != EMAIL
            before = record.last_failed
            assert client.post(ACCOUNT + "/login", json=LOGIN).status_code == 429
            db.refresh(record)
            assert record.last_failed == before
            record.last_failed -= timedelta(minutes=1)
            db.commit()
        assert client.post(ACCOUNT + "/login", json={**LOGIN, "password": "wrong"}).status_code == 401
        assert client.post(ACCOUNT + "/login", json=LOGIN).status_code == 200
        with Session(app.state.engine) as db:
            assert db.scalar(select(PasswordFailure)) is None


def test_signup_code_required_bound_to_address_and_single_use(mail_app):
    app, outbox = mail_app
    with TestClient(app) as client:
        assert client.get(ACCOUNT).json()["mail_enabled"]
        assert client.post(ACCOUNT + "/register", json=SIGNUP).status_code == 400
        response = send(client, email="  " + EMAIL.upper() + " ")
        assert response.status_code == 204 and not response.content
        code = latest_code(outbox)
        with Session(app.state.engine) as db:
            challenge = db.scalars(select(MailChallenge)).one()
            assert challenge.code_digest and challenge.code_digest != code
            assert challenge.recipient != EMAIL
        body = {**SIGNUP, "email_code": code}
        other = {**body, "email": "other@example.test"}
        assert client.post(ACCOUNT + "/register", json=other).status_code == 400
        assert client.post(ACCOUNT + "/register", json={**body, "email_code": "wrong"}).status_code == 400
        assert client.get(ACCOUNT).json()["active"] is None
        created = client.post(ACCOUNT + "/register", json=body)
        assert created.status_code == 201
        assert created.json()["email_verified"] and created.json()["email"] == EMAIL
        assert client.get(ACCOUNT).json()["email_verified"]
        assert client.post(ACCOUNT + "/register", json=body).status_code == 400
        assert send(client, "reset").status_code == 429
        assert len(outbox) == 1


def test_expiry_failures_and_resend_budget(mail_app, clock):
    app, outbox = mail_app
    with TestClient(app) as client:
        assert send(client).status_code == 204
        original = {**SIGNUP, "email_code": latest_code(outbox)}
        clock.current += timedelta(minutes=10)
        assert client.post(ACCOUNT + "/register", json=original).status_code == 400
        assert send(client).status_code == 204
        for _ in range(5):
            invalid = client.post(ACCOUNT + "/register", json={**SIGNUP, "email_code": "wrong"})
            assert invalid.status_code == 400
        blocked = {**SIGNUP, "email_code": latest_code(outbox)}
        assert client.post(ACCOUNT + "/register", json=blocked).status_code == 400
        clock.current += timedelta(seconds=59)
        assert send(client).status_code == 429
        clock.current += timedelta(seconds=1)
        for _ in range(4):
            assert send(client).status_code == 204
            clock.current += timedelta(minutes=1)
        assert send(client).status_code == 429
        assert len(outbox) == 6
        clock.current += timedelta(minutes=5)
        assert signup(client, outbox)["email_verified"]


def test_legacy_account_verifies_own_address_before_reset(workspace_app, mail_app, clock):
    old, _ = workspace_app
    app, outbox = mail_app
    with TestClient(old) as original:
        assert send(original).status_code == 409
        created = original.post(ACCOUNT + "/register", json=SIGNUP)
        assert created.status_code == 201 and not created.json()["email_verified"]
    with TestClient(app) as client:
        assert send(client, "verify").status_code == 401
        assert send(client, "reset").status_code == 204
        assert not re.search("[0-9]{8}", outbox[-1][2])
        reset = {**RESET, "recovery_code": "00000000"}
        assert client.post(ACCOUNT + "/reset-password", json=reset).status_code == 400
        login = client.post(ACCOUNT + "/login", json=LOGIN)
        assert login.status_code == 200 and not login.json()["email_verified"]
        assert send(client, "verify", email="other@example.test").status_code == 403
        clock.current += timedelta(minutes=1)
        assert send(client, "verify").status_code == 204
        payload = {"email_code": latest_code(outbox)}
        verified = client.post(ACCOUNT + "/verify-email", json=payload)
        assert verified.status_code == 200 and verified.json()["email_verified"]
        assert client.post(ACCOUNT + "/verify-email", json=payload).status_code == 400
    with TestClient(app) as reopened:
        assert reopened.post(ACCOUNT + "/login", json=LOGIN).json()["email_verified"]
        clock.current += timedelta(minutes=1)
        assert send(reopened, "reset").status_code == 204
        assert latest_code(outbox)


def test_reset_invalidates_all_sessions_old_password_and_recovery_code(mail_app, clock):
    app, outbox = mail_app
    with TestClient(app) as laptop, TestClient(app) as phone, TestClient(app) as visitor:
        identity = signup(laptop, outbox)
        assert phone.post(ACCOUNT + "/login", json=LOGIN).status_code == 200
        clock.current += timedelta(minutes=1)
        assert send(visitor, "reset").status_code == 204
        code = latest_code(outbox)
        assert laptop.post(ACCOUNT + "/verify-email", json={"email_code": code}).status_code == 400
        assert visitor.post(ACCOUNT + "/reset-password", json={**RESET, "recovery_code": "wrong"}).status_code == 400
        assert phone.get(ACCOUNT).json()["active"] == identity["active"]
        payload = {**RESET, "recovery_code": code}
        assert visitor.post(ACCOUNT + "/reset-password", json=payload).status_code == 204
        for client in (laptop, phone, visitor):
            assert client.get(ACCOUNT).json()["active"] is None
        assert visitor.post(ACCOUNT + "/reset-password", json=payload).status_code == 400
        old = {**RESET, "method": "recovery", "recovery_code": identity["recovery_code"]}
        assert visitor.post(ACCOUNT + "/reset-password", json=old).status_code == 400
        assert phone.post(ACCOUNT + "/login", json=LOGIN).status_code == 401
        updated = phone.post(ACCOUNT + "/login", json={**LOGIN, "password": RESET["new_password"]})
        assert updated.status_code == 200 and updated.json()["active"] == identity["active"]
        assert updated.json()["email_verified"] and not updated.json()["has_recovery_code"]


def test_recovery_change_invalidates_pending_email_reset(mail_app, clock):
    app, outbox = mail_app
    with TestClient(app) as client:
        identity = signup(client, outbox)
        clock.current += timedelta(minutes=1)
        assert send(client, "reset").status_code == 204
        pending = {**RESET, "recovery_code": latest_code(outbox)}
        recovery = {**RESET, "method": "recovery", "recovery_code": identity["recovery_code"]}
        assert client.post(ACCOUNT + "/reset-password", json=recovery).status_code == 204
        assert client.post(ACCOUNT + "/reset-password", json=pending).status_code == 400


def test_smtp_failure_allows_immediate_retry_without_exposing_provider_detail(mail_app, monkeypatch):
    app, outbox = mail_app

    def unavailable(*_):
        raise smtplib.SMTPException("internal-mail-detail")

    with TestClient(app) as client:
        with monkeypatch.context() as patch:
            patch.setattr(account_mail, "deliver", unavailable)
            failed = send(client)
            assert failed.status_code == 503 and "internal-mail-detail" not in failed.text
        assert not outbox
        assert signup(client, outbox)["email_verified"]


def test_failed_resend_preserves_original_code_expiry_and_budgets(mail_app, clock, monkeypatch):
    app, outbox = mail_app

    def unavailable(*_):
        raise smtplib.SMTPException("delivery failed")

    with TestClient(app) as client:
        start = clock.current
        for _ in range(4):
            assert send(client).status_code == 204
            last_sent = clock.current
            clock.current += timedelta(minutes=1)
        original = {**SIGNUP, "email_code": latest_code(outbox)}
        assert client.post(ACCOUNT + "/register", json={**SIGNUP, "email_code": "wrong"}).status_code == 400
        with monkeypatch.context() as patch:
            patch.setattr(account_mail, "deliver", unavailable)
            assert send(client).status_code == 503
            assert send(client, "reset").status_code == 503
        with Session(app.state.engine) as db:
            record = db.scalars(select(MailChallenge)).one()
            assert record.window_start == start and record.sent_at == last_sent
            assert record.sent_count == 4 and record.failures == 1
        assert client.post(ACCOUNT + "/register", json=original).status_code == 201
        assert send(client, "reset").status_code == 204
        clock.current += timedelta(minutes=1)
        assert send(client, "reset").status_code == 429
        assert len(outbox) == 5


def test_late_smtp_failure_cannot_overwrite_newer_delivery(mail_app, clock, monkeypatch):
    app, outbox = mail_app
    capture = account_mail.deliver
    with TestClient(app) as first, TestClient(app) as second:
        assert send(first).status_code == 204
        clock.current += timedelta(minutes=1)

        def delayed_failure(*_):
            clock.current += timedelta(minutes=1)
            monkeypatch.setattr(account_mail, "deliver", capture)
            assert send(second).status_code == 204
            raise smtplib.SMTPException("late delivery failure")

        monkeypatch.setattr(account_mail, "deliver", delayed_failure)
        assert send(first).status_code == 503
        assert len(outbox) == 2
        assert send(first).status_code == 429
        body = {**SIGNUP, "email_code": latest_code(outbox)}
        assert second.post(ACCOUNT + "/register", json=body).status_code == 201


def test_smtp_error_after_code_use_cannot_revive_previous_challenge(mail_app, clock, monkeypatch):
    app, outbox = mail_app
    capture = account_mail.deliver
    with TestClient(app) as first, TestClient(app) as second:
        assert send(first).status_code == 204
        clock.current += timedelta(minutes=1)

        def failed_acknowledgement(*args):
            capture(*args)
            body = {**SIGNUP, "email_code": latest_code(outbox)}
            assert second.post(ACCOUNT + "/register", json=body).status_code == 201
            raise smtplib.SMTPException("provider connection closed")

        monkeypatch.setattr(account_mail, "deliver", failed_acknowledgement)
        assert send(first).status_code == 503
        assert second.get(ACCOUNT).json()["email_verified"]
        with Session(app.state.engine) as db:
            record = db.scalars(select(MailChallenge)).one()
            assert not record.code_digest and record.sent_count == 2


def test_simultaneous_requests_reserve_one_delivery(mail_app):
    app, outbox = mail_app
    ready = Barrier(2)

    def request(_):
        with TestClient(app) as client:
            ready.wait(timeout=10)
            return send(client).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(request, range(2))) == [204, 429]
    assert len(outbox) == 1
