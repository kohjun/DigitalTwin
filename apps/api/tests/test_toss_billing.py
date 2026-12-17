"""Toss contracts use a local HTTPX transport; no provider requests leave these tests."""

import base64
import hashlib
import json
import uuid
from dataclasses import replace
from datetime import datetime
from pathlib import Path

import httpx
import pytest
from cryptography.fernet import Fernet
from edt_api.main import create_app
from edt_api.settings import Settings
from edt_api.subscription_ledger import BillingDeclined, BillingUncertain, Subscription
from edt_api.toss_billing import configured_terms, get_billing_gateway, provider_context
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

pytest_plugins = ["apps.api.tests.test_workspaces"]

CUSTOMER = "gp_mock_customer_0123456789"
ORDER = "gp_charge_987654321"
PAYMENT = {
    "orderId": ORDER,
    "paymentKey": "mock-approved-payment",
    "currency": "KRW",
    "type": "BILLING",
    "totalAmount": 9800,
    "balanceAmount": 9800,
    "status": "DONE",
    "approvedAt": "2026-01-25T12:37:03+09:00",
}
RECEIPT = "https://dashboard.tosspayments.com/sales-slip?transactionId=test_receipt_1&ref=PX"


def billing_settings(**kwargs):
    base = Settings(
        database_url="",
        storage_dir=Path(),
        billing_mode="test",
        toss_client_key="test_ck_integration",
        toss_secret_key="test_sk_integration",
        billing_encryption_key=Fernet.generate_key().decode(),
        billing_plan_name="설계팀",
        billing_monthly_krw=9800,
        billing_storage_bytes=2000,
        billing_monthly_runs=12,
        billing_free_storage_bytes=200,
        billing_free_monthly_runs=2,
    )
    return replace(base, **kwargs)


def test_configuration_fails_closed_and_secret_is_hidden():
    settings = billing_settings()
    assert settings.toss_secret_key not in repr(settings) and settings.billing_encryption_key not in repr(
        settings
    )
    assert configured_terms(settings).storage_bytes == 2000
    assert provider_context(settings).startswith("test:")
    for alteration in (
        {"billing_mode": "development"},
        {"toss_secret_key": "live_sk_example"},
        {"toss_client_key": "test_gck_widget"},
        {"billing_encryption_key": "not-fernet"},
        {"billing_mode": "live", "toss_client_key": "live_ck_mock", "toss_secret_key": "live_sk_mock"},
    ):
        assert get_billing_gateway(replace(settings, **alteration)) is None
    for alteration in (
        {"billing_free_monthly_runs": None},
        {"workspace_upload_limit_bytes": 300},
        {"billing_monthly_krw": 99},
        {"billing_storage_bytes": 199},
        {"workspace_monthly_run_limit": 8},
        {"billing_monthly_runs": 2, "billing_storage_bytes": 200},
    ):
        assert configured_terms(replace(settings, **alteration)) is None


def test_billing_protocol_and_customer_and_merchant_binding(caplog):
    settings = billing_settings()
    calls = []

    def respond(req):
        assert req.headers["authorization"] == "Basic " + base64.b64encode(b"test_sk_integration:").decode()
        assert req.url.host == "api.tosspayments.com" and req.url.scheme == "https"
        assert req.extensions["timeout"]["read"] >= 60
        calls.append(req.method)
        if req.method == "GET":
            assert req.url.path == "/v1/payments/orders/" + ORDER and "idempotency-key" not in req.headers
            return httpx.Response(200, json=PAYMENT)
        body = json.loads(req.content)
        if req.url.path.endswith("/issue"):
            assert req.headers["idempotency-key"] == hashlib.sha256(b"issue_stable\0private-auth").hexdigest()
            assert body == {"authKey": "private-auth", "customerKey": CUSTOMER}
            return httpx.Response(
                200, json={"method": "카드", "billingKey": "private+billing-key", "customerKey": CUSTOMER}
            )
        assert req.url.raw_path == b"/v1/billing/private%2Bbilling-key"
        assert req.headers["idempotency-key"] == ORDER
        assert body == {"orderId": ORDER, "orderName": "설계팀", "amount": 9800, "customerKey": CUSTOMER}
        return httpx.Response(200, json={**PAYMENT, "receipt": {"url": RECEIPT}})

    transport = httpx.MockTransport(respond)
    service = get_billing_gateway(settings, transport=transport)
    ref = service.issue("private-auth", CUSTOMER, "issue_stable")
    assert "private+billing-key" not in ref and CUSTOMER not in ref
    for invalid_service, invalid_ref, invalid_customer in (
        (service, ref, CUSTOMER + "2"),
        (service, ref[:-10], CUSTOMER),
        (
            get_billing_gateway(replace(settings, toss_client_key="test_ck_other"), transport=transport),
            ref,
            CUSTOMER,
        ),
    ):
        with pytest.raises(BillingUncertain):
            invalid_service.charge(invalid_ref, invalid_customer, ORDER, "설계팀", 9800, ORDER)
    confirmed = service.charge(ref, CUSTOMER, ORDER, "설계팀", 9800, ORDER)
    assert confirmed.approved_at == datetime.fromisoformat(PAYMENT["approvedAt"])
    assert confirmed.payment_key == PAYMENT["paymentKey"] and confirmed.receipt_url is None
    assert service.lookup(ORDER, 9800).payment_key == confirmed.payment_key and calls == [
        "POST",
        "POST",
        "GET",
    ]
    assert all(
        secret not in caplog.text for secret in ("private-auth", "private+billing-key", "test_sk_integration")
    )


@pytest.mark.parametrize(
    "mismatch",
    [
        {"status": "IN_PROGRESS"},
        {"orderId": "different-order"},
        {"totalAmount": 99},
        {"totalAmount": "9800"},
        {"currency": "USD"},
        {"balanceAmount": 9700},
        {"type": "NORMAL"},
        {"paymentKey": None},
    ],
)
def test_lookup_does_not_grant_unverified_money(mismatch):
    transport = httpx.MockTransport(lambda req: httpx.Response(200, json={**PAYMENT, **mismatch}))
    with pytest.raises(BillingUncertain):
        get_billing_gateway(billing_settings(), transport=transport).lookup(ORDER, 9800)


def test_response_errors_distinguish_known_not_found_decline_and_ambiguous():
    def request(status, code):
        transport = httpx.MockTransport(
            lambda req: httpx.Response(status, json={"code": code, "message": "SECRET"})
        )
        return get_billing_gateway(billing_settings(), transport=transport)

    assert request(404, "NOT_FOUND_PAYMENT").lookup(ORDER, 9800) is None
    for status, code in (
        (403, "UNAUTHORIZED_KEY"),
        (404, "NOT_FOUND"),
        (409, "ALREADY_PROCESSED_PAYMENT"),
        (500, "FAILED_BILLING_AUTO_CANCEL"),
    ):
        with pytest.raises(BillingUncertain, match="결제사") as exc:
            request(status, code).lookup(ORDER, 9800)
        assert "SECRET" not in str(exc.value)
    with pytest.raises(BillingDeclined):
        request(403, "REJECT_CARD_COMPANY").issue("auth", CUSTOMER, "issue_id")
    with pytest.raises(BillingUncertain):
        request(400, "ALREADY_PROCESSED_PAYMENT").issue("auth", CUSTOMER, "issue_id")

    def timeout(req):
        raise httpx.ReadTimeout("sensitive URL from low-level error")

    service = get_billing_gateway(billing_settings(), transport=httpx.MockTransport(timeout))
    with pytest.raises(BillingUncertain) as exc:
        service.lookup(ORDER, 9800)
    assert "sensitive" not in str(exc.value)


def test_receipt_is_only_the_official_card_statement_after_verified_live_payment():
    settings = billing_settings(
        billing_mode="live",
        toss_client_key="live_ck_fixture",
        toss_secret_key="live_sk_fixture",
        secure_cookie=True,
        web_origins=("https://example.test",),
    )
    for candidate, expected in (
        (RECEIPT, RECEIPT),
        (RECEIPT.replace("https:", "http:"), None),
        (RECEIPT.replace("dashboard.", "evil."), None),
        (RECEIPT + "&next=https://example.test", None),
        (RECEIPT.replace("test_receipt_1", PAYMENT["paymentKey"]), None),
        (RECEIPT.replace("dashboard.", "example.test@dashboard."), None),
    ):
        transport = httpx.MockTransport(
            lambda req, url=candidate: httpx.Response(200, json={**PAYMENT, "receipt": {"url": url}})
        )
        service = get_billing_gateway(settings, transport=transport)
        assert service.lookup(ORDER, 9800).receipt_url == expected


def test_owner_consent_then_replay_after_timeout_and_cancel_without_provider(workspace_app, tmp_path):
    _, config = workspace_app
    settings = billing_settings(database_url=config.get_main_option("sqlalchemy.url"), storage_dir=tmp_path)
    app = create_app(settings)
    orders = {}
    calls = []

    def provider(req):
        calls.append(req.url.path)
        if req.method == "GET":
            order_id = req.url.path.rsplit("/", 1)[1]
            return httpx.Response(200, json=orders[order_id])
        body = json.loads(req.content)
        if req.url.path.endswith("/issue"):
            assert body["authKey"] == "private-callback-key"
            return httpx.Response(
                200,
                json={
                    "billingKey": "private-card-token",
                    "method": "카드",
                    "customerKey": body["customerKey"],
                },
            )
        assert body["orderId"] not in orders
        orders[body["orderId"]] = {**PAYMENT, "orderId": body["orderId"]}
        raise httpx.ReadTimeout("provider already charged; response lost")

    app.state.billing_gateway = get_billing_gateway(settings, transport=httpx.MockTransport(provider))
    origin = {"origin": "http://localhost:4310"}
    try:
        with TestClient(app) as owner, TestClient(app) as colleague, TestClient(app) as guest:
            register = "/v1/account/register"
            team = (
                owner.post(
                    register,
                    json={
                        "workspace_name": "설계",
                        "email": "billing-owner@example.test",
                        "password": "owner-password-test",
                    },
                )
                .raise_for_status()
                .json()["active"]
            )
            other = (
                colleague.post(
                    register,
                    json={
                        "workspace_name": "다른 팀",
                        "email": "colleague@example.test",
                        "password": "editor-password-test",
                    },
                )
                .raise_for_status()
                .json()["active"]
            )
            route = f"/v1/account/workspaces/{team}/subscription"
            public = guest.get("/v1/billing/offer").raise_for_status()
            terms = public.json()["offer"]
            consent = {"consent": True, "terms": terms}
            assert (
                "key" not in public.text and public.json()["mode"] == "test" and terms["monthly_krw"] == 9800
            )
            assert guest.get(route).status_code == 401 and colleague.get(route).status_code == 403
            assert owner.post(route + "/checkout", json=consent).status_code == 403
            assert (
                owner.post(
                    route + "/checkout", json=consent, headers={"origin": "https://foreign.test"}
                ).status_code
                == 403
            )
            for changed in (
                {**consent, "consent": False},
                {**consent, "terms": {**terms, "monthly_krw": 500}},
            ):
                assert owner.post(route + "/checkout", json=changed, headers=origin).status_code == 409
            token = owner.post("/v1/account/invitations", json={"role": "editor"}).json()["token"]
            colleague.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
            assert colleague.post(route + "/checkout", json=consent, headers=origin).status_code == 403
            checkout = owner.post(route + "/checkout", json=consent, headers=origin).raise_for_status()
            assert "no-store" in checkout.headers["Cache-Control"]
            card = checkout.json()
            callback = {
                "checkout_id": card["checkout_id"],
                "customer_key": card["customer_key"],
                "auth_key": "private-callback-key",
            }
            assert (
                owner.post(
                    route + "/confirm", json={**callback, "customer_key": CUSTOMER}, headers=origin
                ).status_code
                == 409
            )
            assert (
                owner.post(route.replace(team, other) + "/confirm", json=callback, headers=origin).status_code
                == 403
            )
            wrong = owner.post(
                route + "/confirm", json={**callback, "checkout_id": "private-invalid-value"}, headers=origin
            )
            assert wrong.status_code == 422 and "private-invalid-value" not in wrong.text and not calls
            first = (
                owner.post(route + "/confirm", json=callback, headers=origin)
                .raise_for_status()
                .json()["billing"]
            )
            assert first["state"] == "past_due" and first["invoices"][0]["status"] == "uncertain"
            order = {"order_id": first["invoices"][0]["order_id"]}
            assert guest.post(route + "/verify", json=order, headers=origin).status_code == 401
            assert colleague.post(route + "/verify", json=order, headers=origin).status_code == 403
            assert owner.post(route + "/verify", json=order).status_code == 403
            assert owner.post(route + "/retry", json=order, headers=origin).status_code == 409
            stale = {"enabled": False, "expected_target": card["checkout_id"]}
            assert owner.post(route + "/renewal", json=stale, headers=origin).status_code == 409
            checked = owner.post(route + "/verify", json=order, headers=origin).raise_for_status().json()
            assert checked["billing"]["state"] == "active" and checked["effective_plan"] == terms
            second = owner.post(route + "/confirm", json=callback, headers=origin).raise_for_status()
            result = second.json()["billing"]
            assert (
                second.json()["effective_plan"] == terms and result["invoices"][0]["payment_mode"] == "test"
            )
            assert result["state"] == "active" and result["invoices"][0]["status"] == "paid"
            assert len(orders) == 1 and len(calls) == 3 and calls[-1].startswith("/v1/payments/orders/")
            assert "private-card-token" not in second.text and "mock-approved-payment" not in second.text
            with Session(app.state.engine) as db:
                sealed = db.get(Subscription, uuid.UUID(team)).billing_ref
                assert sealed and not any(
                    secret in sealed for secret in ("private-card-token", "private-callback-key")
                )
            owner.post(route + "/renewal", json={"enabled": False}, headers=origin).raise_for_status()
            assert (
                owner.post(route + "/renewal", json={"enabled": True}, headers=origin)
                .raise_for_status()
                .json()["billing"]["state"]
                == "active"
            )
            app.state.billing_gateway = None
            cancel = (
                owner.post(route + "/renewal", json={"enabled": False}, headers=origin)
                .raise_for_status()
                .json()
            )
            assert (
                cancel["billing"]["state"] == "canceling"
                and cancel["billing"]["paid_through"] == result["paid_through"]
            )
            assert not cancel["billing"]["can_resume"] and not cancel["billing"]["can_retry"]
            assert cancel["effective_plan"] == terms
            assert not cancel["enabled"] and guest.get("/v1/billing/offer").json()["offer"] is None
            assert len(calls) == 3
            # A redeploy to another merchant can display invoices but cannot use this test mandate.
            other_app = create_app(replace(settings, toss_client_key="test_ck_another_fixture"))
            try:
                with TestClient(other_app, cookies=owner.cookies) as redeployed:
                    snapshot = redeployed.get(route).raise_for_status().json()
                    assert snapshot["effective_plan"] is None and snapshot["billing"]["state"] == "canceling"
                    assert not snapshot["billing"]["can_resume"] and not snapshot["billing"]["can_retry"]
            finally:
                other_app.state.engine.dispose()
    finally:
        app.state.engine.dispose()


def test_public_free_pricing_shows_operator_limits_even_without_paid_offer(tmp_path):
    settings = billing_settings(
        database_url="sqlite://",
        storage_dir=tmp_path,
        billing_mode="off",
        workspace_monthly_run_limit=4,
        workspace_upload_limit_bytes=100,
        billing_free_monthly_runs=None,
        billing_free_storage_bytes=200,
    )
    app = create_app(settings)
    with TestClient(app) as guest:
        result = guest.get("/v1/billing/offer").raise_for_status().json()
        assert result == {
            "mode": "off",
            "enabled": False,
            "offer": None,
            "free_monthly_runs": 4,
            "free_storage_bytes": 100,
        }
