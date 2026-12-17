"""Single rental charges. Only a verified approval can turn a quoted request into a booking."""

import base64
import hashlib
import re
from datetime import UTC, datetime, timedelta
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import httpx
from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import Field
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from .collection_catalog import CommunityInput
from .collections import transaction
from .rental_models import Rental
from .rental_payment_models import RentalPayment
from .rentals import lock_for_payment
from .settings import Settings
from .toss_billing import API_ORIGIN

BASE = "/v1/rentals/{rental_id}/payments"
Mode = Literal["demo", "test", "live"]
Outcome = Literal["paid", "failed", "pending"]
STALE = "결제 요청이 변경되었습니다. 대관 문의에서 최신 견적과 결제 상태를 확인하세요."
DECLINED = {
    (400, "INVALID_REJECT_CARD"), (400, "INVALID_STOPPED_CARD"), (400, "INVALID_CARD_EXPIRATION"),
    (403, "REJECT_CARD_PAYMENT"), (403, "REJECT_CARD_COMPANY"), (403, "REJECT_ACCOUNT_PAYMENT"),
    (404, "NOT_FOUND_PAYMENT_SESSION"), (404, "NOT_FOUND_PAYMENT"),
}


class RentalPaymentRequest(CommunityInput):
    amount_krw: int = Field(strict=True, gt=0)


class RentalApproval(RentalPaymentRequest):
    order_id: str = Field(pattern=r"^rent_[0-9a-f]{32}$")
    payment_key: str | None = Field(default=None, min_length=1, max_length=200)
    demo_result: Literal["success", "failure"] | None = None


class RentalCheckout(RentalPaymentRequest):
    workspace_id: UUID
    mode: Mode
    order_id: str
    customer_key: str
    client_key: str


class RentalPaymentResult(CommunityInput):
    order_id: str
    mode: Mode
    status: Outcome


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def payment_mode(settings: Settings) -> Mode | None:
    mode = settings.rental_payment_mode
    origins = settings.web_origins
    if not origins:
        return None
    if mode == "demo":
        local = {"localhost", "127.0.0.1", "::1"}
        return "demo" if all(urlsplit(origin).hostname in local for origin in origins) else None
    if mode not in ("test", "live"):
        return None
    if mode == "live" and (not settings.secure_cookie or any(urlsplit(o).scheme != "https" for o in origins)):
        return None
    if (re.fullmatch(mode + r"_ck_[A-Za-z0-9_-]+", settings.rental_client_key)
            and re.fullmatch(mode + r"_sk_[A-Za-z0-9_-]+", settings.rental_secret_key)):
        return mode
    return None


def _toss(settings: Settings, order: RentalPayment, key: str | None) -> Outcome:
    # A lookup cannot authorize a new charge. Both paths validate the identical receipt.
    auth = base64.b64encode((settings.rental_secret_key + ":").encode()).decode("ascii")
    headers = {"Authorization": "Basic " + auth}
    try:
        with httpx.Client(base_url=API_ORIGIN, headers=headers, trust_env=False,
                          timeout=httpx.Timeout(65, connect=5)) as client:
            if key is None:
                response = client.get("/v1/payments/orders/" + order.order_id)
            else:
                response = client.post("/v1/payments/confirm", headers={"Idempotency-Key": order.order_id},
                                       json={"orderId": order.order_id, "amount": order.amount_krw, "paymentKey": key})
            data = response.json()
    except (httpx.HTTPError, OSError, ValueError, RecursionError):
        return "pending"
    if not isinstance(data, dict):
        return "pending"
    if response.status_code != 200:
        code = data.get("code")
        if key is not None and isinstance(code, str) and (response.status_code, code) in DECLINED:
            return "failed"
        return "pending"
    payment_key = data.get("paymentKey")
    if (data.get("orderId") != order.order_id or not isinstance(payment_key, str)
            or _digest(payment_key) != order.payment_digest or data.get("currency") != "KRW"
            or type(data.get("totalAmount")) is not int or data["totalAmount"] != order.amount_krw
            or data.get("type") != "NORMAL"):
        return "pending"
    if data.get("status") in ("EXPIRED", "ABORTED"):
        return "failed"
    if (data.get("status") == "DONE" and data.get("method") in ("카드", "간편결제", "CARD", "EASY_PAY")
            and type(data.get("balanceAmount")) is int and data["balanceAmount"] == order.amount_krw):
        return "paid"
    return "pending"


def _current(db: Session, rental: Rental, settings: Settings) -> RentalPayment:
    order = db.scalar(select(RentalPayment).where(
        RentalPayment.rental_id == rental.id, RentalPayment.state.in_(("prepared", "pending", "paid"))
    ).with_for_update())
    if (not order or order.amount_krw != rental.amount_krw or order.mode != payment_mode(settings)
            or order.merchant != _digest(settings.rental_client_key)):
        raise HTTPException(409, STALE)
    return order


def _finish(rental: Rental, order: RentalPayment, outcome: Outcome) -> RentalPaymentResult:
    order.state = outcome
    if outcome == "paid" and rental.status != "paid":
        rental.status = "paid"
        rental.paid_at = datetime.now(UTC)
    elif outcome == "failed":
        rental.status = "quoted"
        rental.payment_mode = None
    return RentalPaymentResult(order_id=order.order_id, status=outcome, mode=order.mode)


def register(app: FastAPI, engine: Engine, settings: Settings):
    @app.post(BASE + "/prepare")
    def prepare(rental_id: UUID, body: RentalPaymentRequest, request: Request, response: Response) -> RentalCheckout:
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            rental = lock_for_payment(db, member, rental_id)
            mode = payment_mode(settings)
            if not mode:
                raise HTTPException(503, "현재 대관 결제를 이용할 수 없습니다. 견적은 그대로 유지됩니다.")
            if rental.status != "quoted" or body.amount_krw != rental.amount_krw:
                raise HTTPException(409, STALE)
            # Opening the card form cannot block other quotes for the same time slot.
            prior = db.scalar(select(RentalPayment).where(
                RentalPayment.rental_id == rental.id, RentalPayment.state == "prepared"))
            if prior:
                prior.state = "superseded"
            rental.payment_mode = mode
            order = RentalPayment(order_id="rent_" + uuid4().hex, rental_id=rental.id, mode=mode,
                                  amount_krw=rental.amount_krw, merchant=_digest(settings.rental_client_key),
                                  state="prepared")
            db.add(order)
            return RentalCheckout(workspace_id=member.workspace_id, amount_krw=order.amount_krw,
                                  mode=mode, order_id=order.order_id,
                                  customer_key=_digest("rental:" + str(member.id)),
                                  client_key=settings.rental_client_key if mode != "demo" else "")

    @app.post(BASE + "/confirm")
    def confirm(rental_id: UUID, body: RentalApproval, request: Request, response: Response) -> RentalPaymentResult:
        # Persist the time-slot lock and immutable order BEFORE contacting the processor.
        # A crash after authorization must leave a recoverable order, never a second charge.
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            rental = lock_for_payment(db, member, rental_id)
            order = _current(db, rental, settings)
            if body.order_id != order.order_id or body.amount_krw != order.amount_krw:
                raise HTTPException(409, STALE)
            if order.mode == "demo":
                if not body.demo_result or body.payment_key is not None:
                    raise HTTPException(422, "모의 결제 결과를 선택하세요.")
                if order.state == "paid":
                    return _finish(rental, order, "paid")
            elif (not body.payment_key or not body.payment_key.isprintable() or body.demo_result is not None):
                raise HTTPException(422, "결제 인증 정보가 올바르지 않습니다.")
            digest = _digest(body.payment_key or "")
            if order.state != "prepared":
                if order.payment_digest != digest:
                    raise HTTPException(409, STALE)
                if order.state == "paid":
                    return _finish(rental, order, "paid")
            else:
                if rental.status != "quoted" or datetime.now(UTC) - order.created_at > timedelta(minutes=30):
                    raise HTTPException(409, STALE)
                if order.mode == "demo":
                    return _finish(rental, order, "paid" if body.demo_result == "success" else "failed")
                rental.status = "paying"
                order.state = "pending"
                order.payment_digest = digest

        # Recheck authorization and the quote after crossing the transaction boundary.
        # A retry uses exactly the original payload and idempotency key, only while fresh.
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            rental = lock_for_payment(db, member, rental_id)
            order = _current(db, rental, settings)
            if order.order_id != body.order_id or order.payment_digest != digest:
                raise HTTPException(409, STALE)
            if order.state == "paid":
                return _finish(rental, order, "paid")
            key = body.payment_key if datetime.now(UTC) - order.created_at <= timedelta(minutes=30) else None
            return _finish(rental, order, _toss(settings, order, key))

    @app.post(BASE + "/recover")
    def recover(rental_id: UUID, request: Request, response: Response) -> RentalPaymentResult:
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            rental = lock_for_payment(db, member, rental_id, recover=True)
            order = _current(db, rental, settings)
            if rental.status == "paid" and order.state == "paid":
                return _finish(rental, order, "paid")
            if rental.status != "paying" or order.state != "pending" or order.mode == "demo":
                raise HTTPException(409, STALE)
            return _finish(rental, order, _toss(settings, order, None))
