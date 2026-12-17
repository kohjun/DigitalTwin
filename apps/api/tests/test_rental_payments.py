"""Quoted one-time rental approvals use no actual provider credentials or traffic."""

import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from edt_api.main import create_app
from edt_api.rental_payment_models import RentalPayment
from edt_api.rental_payments import _digest, _toss, payment_mode
from edt_api.settings import Settings

from apps.api.tests.test_rentals import inquiry, quoted, rental_case

AMOUNT = {"amount_krw": 50000}
TEST = {"rental_payment_mode": "test", "rental_client_key": "test_ck_example", "rental_secret_key": "test_sk_example"}


def test_payment_mode_is_separate_from_billing_and_defaults_to_off():
    settings = Settings(database_url="", storage_dir=Path(), billing_mode="live")
    assert not payment_mode(settings)
    demo = replace(settings, rental_payment_mode="demo")
    assert payment_mode(demo) == "demo"
    assert not payment_mode(replace(demo, web_origins=("https://dreyfusslab.com",)))
    test = replace(settings, **TEST)
    assert payment_mode(test) == "test"
    assert not payment_mode(replace(test, rental_secret_key="live_sk_other"))
    live = replace(settings, rental_payment_mode="live", rental_client_key="live_ck_example",
                   rental_secret_key="live_sk_example")
    assert not payment_mode(live)
    assert payment_mode(replace(live, secure_cookie=True, web_origins=("https://dreyfusslab.com",))) == "live"
    assert live.rental_secret_key not in repr(live)


@contextmanager
def order_case(workspace_app, **kwargs):
    original, _ = workspace_app
    app = create_app(replace(original.state.settings, **kwargs))
    try:
        with rental_case(app) as (host, renter, reviewer, _, space):
            rid = quoted(host, renter, space, amount=AMOUNT["amount_krw"])
            yield host, renter, reviewer, space, "/v1/rentals/" + str(rid) + "/payments/"
    finally:
        app.state.engine.dispose()


def _prepare(renter, path):
    checkout = renter.post(path + "prepare", json=AMOUNT).raise_for_status().json()
    return {**AMOUNT, "order_id": checkout["order_id"]}


def test_demo_approval_retry_and_ownership(workspace_app, monkeypatch):
    def no_network(*args):
        pytest.fail("demo must not contact the payment processor")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", no_network)
    with order_case(workspace_app, rental_payment_mode="demo") as (host, renter, _, _, path):
        assert host.post(path + "prepare", json=AMOUNT).status_code == 404
        assert renter.post(path + "prepare", json={"amount_krw": 100}).status_code == 409
        assert renter.post(path + "prepare", json=AMOUNT, headers={"X-Workspace-Id": str(uuid4())}).status_code == 409
        stale = _prepare(renter, path)
        first = _prepare(renter, path)
        assert renter.post(path + "confirm", json={**stale, "demo_result": "success"}).status_code == 409
        assert renter.post(path + "confirm", json={**first, "payment_key": "token"}).status_code == 422
        assert renter.post(path + "confirm", json={**first, "demo_result": "failure"}).json()["status"] == "failed"
        second = {**_prepare(renter, path), "demo_result": "success"}
        assert second["order_id"] != first["order_id"]
        assert renter.post(path + "confirm", json={**second, "amount_krw": 1}).status_code == 409
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda _: renter.post(path + "confirm", json=second), range(2)))
        assert all(r.json()["status"] == "paid" for r in responses)
        row = renter.get("/v1/rentals").json()[0]
        assert row["status"] == "paid" and row["payment_mode"] == "demo" and row["paid_at"]
        assert renter.post(path + "prepare", json=AMOUNT).status_code == 409
        assert renter.post(path + "recover").json()["status"] == "paid"


def test_racing_quotes_only_reserve_the_slot_once(workspace_app):
    with order_case(workspace_app, rental_payment_mode="demo") as (host, buyer, other, space, path):
        second_path = f"/v1/rentals/{quoted(host, other, space)}/payments/"
        first = {**_prepare(buyer, path), "demo_result": "success"}
        second = {**_prepare(other, second_path), "demo_result": "success"}
        with ThreadPoolExecutor(max_workers=2) as pool:
            a = pool.submit(buyer.post, path + "confirm", json=first)
            b = pool.submit(other.post, second_path + "confirm", json=second)
            assert sorted([a.result().status_code, b.result().status_code]) == [200, 409]
        rows = host.get("/v1/rentals").raise_for_status().json()
        assert sorted(r["status"] for r in rows) == ["paid", "quoted"]
        body = inquiry(space)
        assert buyer.post("/v1/rentals", json=body).status_code == 409
        body["starts_at"] = body["ends_at"]
        body["ends_at"] = (datetime.fromisoformat(body["starts_at"]) + timedelta(hours=2)).isoformat()
        assert buyer.post("/v1/rentals", json=body).status_code == 201


def _receipt(order_id: str) -> dict:
    return {"orderId": order_id, "paymentKey": "test-payment-key", "status": "DONE", "currency": "KRW",
            "method": "카드", "type": "NORMAL", "totalAmount": 50000, "balanceAmount": 50000}


@pytest.mark.parametrize("invalid", [
    {"orderId": "another-order"}, {"paymentKey": "another-payment"}, {"currency": "USD"},
    {"method": "계좌이체"}, {"totalAmount": 49999}, {"balanceAmount": 1}, {"type": "BILLING"},
    {"status": "READY"}, {"status": "PARTIAL_CANCELED"},
])
def test_mismatched_receipt_never_books(monkeypatch, invalid):
    order = RentalPayment(order_id="rent_" + uuid4().hex, amount_krw=50000, payment_digest=_digest("test-payment-key"))
    settings = Settings(database_url="", storage_dir=Path(), **TEST)
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request",
                        lambda *_: httpx.Response(200, json={**_receipt(order.order_id), **invalid}))
    assert _toss(settings, order, None) == "pending"


def test_card_decline_then_one_approval_for_duplicate_returns(workspace_app, monkeypatch):
    attempts = []

    def provider(_transport, request):
        order_id = json.loads(request.content)["orderId"]
        attempts.append(order_id)
        if len(attempts) == 1:
            return httpx.Response(403, json={"code": "REJECT_CARD_COMPANY"})
        return httpx.Response(200, json=_receipt(order_id))

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", provider)
    with order_case(workspace_app, **TEST) as (_, renter, _, _, path):
        first = {**_prepare(renter, path), "payment_key": "declined-key"}
        assert renter.post(path + "confirm", json=first).json()["status"] == "failed"
        second = {**_prepare(renter, path), "payment_key": "test-payment-key"}
        assert first["order_id"] != second["order_id"]
        with ThreadPoolExecutor(max_workers=2) as pool:
            returns = list(pool.map(lambda _: renter.post(path + "confirm", json=second), range(2)))
        assert all(r.json()["status"] == "paid" and r.json()["mode"] == "test" for r in returns)
        assert renter.post(path + "confirm", json=first).status_code == 409
        assert attempts == [first["order_id"], second["order_id"]]


def test_timeout_recovers_by_order_only_even_after_revocation(workspace_app, monkeypatch):
    calls = []

    def provider(_transport, request):
        calls.append(request.method)
        assert request.url.host == "api.tosspayments.com"
        if request.method == "POST":
            assert request.url.path == "/v1/payments/confirm"
            assert request.headers["Idempotency-Key"] == approval["order_id"]
            assert json.loads(request.content) == {
                "orderId": approval["order_id"], "amount": 50000, "paymentKey": approval["payment_key"]}
            raise httpx.ReadTimeout("lost approval response")
        assert request.url.path == "/v1/payments/orders/" + approval["order_id"]
        return httpx.Response(200, json=_receipt(approval["order_id"]))

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", provider)
    with order_case(workspace_app, **TEST) as (_, renter, reviewer, space, path):
        approval = {**_prepare(renter, path), "payment_key": "test-payment-key"}
        assert renter.post(path + "confirm", json={**approval, "demo_result": "success"}).status_code == 422
        response = renter.post(path + "confirm", json=approval).raise_for_status()
        assert response.json()["status"] == "pending"
        assert renter.post(path + "prepare", json=AMOUNT).status_code == 409
        assert renter.post(path + "confirm", json={**approval, "payment_key": "other"}).status_code == 409
        reviewer.post("/v1/hosts/" + space["id"] + "/review",
                      json={"version": space["version"], "decision": "revoke", "reason": "회수"}).raise_for_status()
        assert renter.post(path + "confirm", json=approval).status_code in (403, 404, 409)
        result = renter.post(path + "recover").raise_for_status()
        assert result.json()["status"] == "paid"
        assert approval["payment_key"] not in result.text
        assert renter.post(path + "recover").json() == result.json()
        assert calls == ["POST", "GET"]
