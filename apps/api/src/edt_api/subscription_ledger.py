"""Workspace subscriptions and durable, period-scoped card charge attempts (public registry)."""

import calendar
import hashlib
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta, timezone
from typing import Annotated, Literal, Protocol

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import DateTime, ForeignKey, Index, String, Text, UniqueConstraint, Uuid, select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, Session, mapped_column

from .workspace_models import Registry, Workspace

KST = timezone(timedelta(hours=9))
CHECKOUT_LIFETIME = timedelta(minutes=30)
RECHECK = timedelta(minutes=5)
# Toss retains the idempotency record for 15 days. Keep a margin for transit/clock skew.
CHARGE_REPLAY_WINDOW = timedelta(days=14)


class PlanTerms(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    name: str = Field(min_length=1, max_length=100)
    monthly_krw: Annotated[int, Field(strict=True, ge=1, le=2_147_483_647)]
    storage_bytes: Annotated[int, Field(strict=True, ge=0, le=2**53 - 1)]
    monthly_runs: Annotated[int, Field(strict=True, ge=0, le=2_147_483_647)]


class Checkout(BaseModel):
    id: uuid.UUID
    customer_key: str
    terms: PlanTerms
    expires_at: datetime


class InvoiceView(BaseModel):
    order_id: str
    amount_krw: int
    status: Literal["pending", "paid", "declined", "uncertain", "void"]
    period_start: datetime
    period_end: datetime
    paid_at: datetime | None
    plan_name: str
    receipt_url: str | None = None
    payment_mode: Literal["test", "live"] | None = None


class BillingView(BaseModel):
    state: Literal["free", "checkout", "active", "past_due", "canceling", "ended"] = "free"
    terms: PlanTerms | None = None
    paid_through: datetime | None = None
    cancel_at_period_end: bool = False
    checkout_id: uuid.UUID | None = None
    invoices: list[InvoiceView] = Field(default_factory=list)
    can_retry: bool = False
    can_resume: bool = False


class BillingDeclined(Exception):
    """The provider definitively ruled out payment for this order."""


class BillingUncertain(Exception):
    """No authoritative outcome is available. Reconcile the same order."""


@dataclass(frozen=True)
class VerifiedPayment:
    payment_key: str = field(repr=False)
    receipt_url: str | None = field(default=None, repr=False)
    approved_at: datetime | None = None


class Gateway(Protocol):
    provider_context: str

    def issue(self, auth_key: str, customer_key: str, idempotency_key: str) -> str: ...
    def charge(
        self,
        billing_ref: str,
        customer_key: str,
        order_id: str,
        order_name: str,
        amount_krw: int,
        idempotency_key: str,
    ) -> VerifiedPayment: ...
    def lookup(self, order_id: str, amount_krw: int) -> VerifiedPayment | None: ...


class Subscription(Registry):
    __tablename__ = "gp_subscription"
    __table_args__ = (Index("ix_gp_subscription_due", "next_action_at"),)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("gp_workspace.id", ondelete="CASCADE"), primary_key=True
    )
    owner_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    agreement_id: Mapped[uuid.UUID] = mapped_column(Uuid, unique=True)
    provider_context: Mapped[str] = mapped_column(String(100))
    customer_key: Mapped[str] = mapped_column(String(64), unique=True)
    state: Mapped[str] = mapped_column(String(16))
    terms: Mapped[dict] = mapped_column(JSONB)
    consent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    checkout_expires: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    billing_ref: Mapped[str | None] = mapped_column(Text)
    anchor_day: Mapped[int | None]
    paid_from: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    paid_through: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancel_at_end: Mapped[bool]
    next_action_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Invoice(Registry):
    __tablename__ = "gp_billing_invoice"
    __table_args__ = (UniqueConstraint("agreement_id", "period_no"),)
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("gp_workspace.id", ondelete="CASCADE"), index=True
    )
    agreement_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    provider_context: Mapped[str] = mapped_column(String(100))
    consent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    consented_by: Mapped[uuid.UUID] = mapped_column(Uuid)
    period_no: Mapped[int]
    terms: Mapped[dict] = mapped_column(JSONB)
    period_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    period_end: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    receipt_url: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16))


class ChargeAttempt(Registry):
    __tablename__ = "gp_billing_attempt"
    __table_args__ = (UniqueConstraint("invoice_id", "number"),)
    order_id: Mapped[str] = mapped_column(String(48), primary_key=True)
    invoice_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_billing_invoice.id", ondelete="CASCADE"))
    number: Mapped[int]
    status: Mapped[str] = mapped_column(String(16))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    receipt_digest: Mapped[str | None] = mapped_column(String(64))


def next_month(start: datetime, anchor_day: int) -> datetime:
    local = start.astimezone(KST)
    year = local.year + (local.month == 12)
    month = local.month % 12 + 1
    return local.replace(
        year=year, month=month, day=min(anchor_day, calendar.monthrange(year, month)[1])
    ).astimezone(UTC)


def entitlements(
    db: Session,
    workspace_id: uuid.UUID,
    now: datetime | None = None,
    *,
    provider_context: str | None = None,
    live_only: bool = False,
) -> PlanTerms | None:
    # Called from project sessions with a tenant-only search path as well as from the public registry.
    value = db.execute(
        text("""
        SELECT terms FROM public.gp_subscription WHERE workspace_id = :workspace_id
        AND paid_from <= :now AND paid_through > :now AND state = 'active'
        AND (CAST(:provider_context AS VARCHAR) IS NULL OR provider_context = :provider_context)
        AND (NOT :live_only OR starts_with(provider_context, 'live:'))
    """),
        {
            "workspace_id": workspace_id,
            "now": now or datetime.now(UTC),
            "provider_context": provider_context,
            "live_only": live_only,
        },
    ).scalar_one_or_none()
    return PlanTerms.model_validate(value) if value else None


def workspace_entitlements(db: Session, now: datetime | None = None) -> PlanTerms | None:
    workspace_id = db.info.get("workspace_id")
    if not workspace_id:
        return None
    mode = db.info.get("billing_mode", "off")
    if mode == "off":
        return entitlements(db, workspace_id, now, live_only=True)
    context = db.info.get("billing_provider_context")
    if mode in ("test", "live") and context and context.startswith(mode + ":"):
        return entitlements(db, workspace_id, now, provider_context=context)
    return None


def _subscription(db: Session, workspace_id: uuid.UUID, lock: bool = False) -> Subscription | None:
    query = (
        select(Subscription)
        .where(Subscription.workspace_id == workspace_id)
        .execution_options(populate_existing=True)
    )
    return db.scalar(query.with_for_update() if lock else query)


def read(db: Session, workspace_id: uuid.UUID, now: datetime | None = None) -> BillingView:
    now = now or datetime.now(UTC)
    sub = _subscription(db, workspace_id)
    if sub is None:
        return BillingView()
    last_order = (
        select(ChargeAttempt.order_id)
        .where(ChargeAttempt.invoice_id == Invoice.id)
        .order_by(ChargeAttempt.number.desc())
        .limit(1)
        .scalar_subquery()
    )
    rows = db.execute(
        select(Invoice, last_order)
        .where(Invoice.workspace_id == workspace_id)
        .order_by(
            (Invoice.agreement_id == sub.agreement_id).desc(),
            Invoice.period_start.desc(), Invoice.period_no.desc(), Invoice.id.desc(),
        )
    )
    invoices = []
    for invoice, order_id in rows:
        mode = invoice.provider_context.partition(":")[0]
        invoices.append(
            InvoiceView(
                order_id=order_id,
                amount_krw=invoice.terms["monthly_krw"],
                status=invoice.status,
                period_start=invoice.period_start,
                period_end=invoice.period_end,
                paid_at=invoice.paid_at,
                plan_name=invoice.terms["name"],
                receipt_url=invoice.receipt_url,
                payment_mode=mode if mode in ("test", "live") else None,
            )
        )
    state = sub.state
    if state == "checkout" and sub.checkout_expires <= now:
        state = "ended"
    if state == "active":
        if sub.paid_through <= now:
            state = "ended" if sub.cancel_at_end else "past_due"
        elif sub.cancel_at_end:
            state = "canceling"
    can_use_card = sub.billing_ref is not None and (
        db.info.get("billing_action_context", sub.provider_context) == sub.provider_context
    )
    return BillingView(
        state=state,
        terms=sub.terms,
        paid_through=sub.paid_through,
        cancel_at_period_end=sub.cancel_at_end,
        checkout_id=sub.agreement_id if state == "checkout" else None,
        invoices=invoices,
        can_retry=state == "past_due" and can_use_card and not sub.cancel_at_end,
        can_resume=state == "canceling" and can_use_card,
    )


def _finish(sub: Subscription):
    sub.state = "ended"
    sub.cancel_at_end = True
    sub.next_action_at = None
    sub.billing_ref = None


def prepare(
    db: Session,
    workspace_id: uuid.UUID,
    owner_id: uuid.UUID,
    terms: PlanTerms,
    now: datetime | None = None,
    *,
    provider_context: str = "",
) -> Checkout:
    now = now or datetime.now(UTC)
    # Serialize first enrollment even before the subscription row exists.
    if db.scalar(select(Workspace.id).where(Workspace.id == workspace_id).with_for_update()) is None:
        raise HTTPException(404, "워크스페이스를 찾을 수 없습니다")
    sub = _subscription(db, workspace_id, True)
    if sub and sub.state == "active" and sub.cancel_at_end and sub.paid_through <= now:
        _finish(sub)
    if sub is not None and sub.state not in ("checkout", "ended"):
        raise HTTPException(409, "기존 구독과 결제 상태를 먼저 확인하세요")
    if not (
        sub
        and sub.state == "checkout"
        and sub.owner_id == owner_id
        and sub.terms == terms.model_dump()
        and sub.provider_context == provider_context
        and sub.checkout_expires > now
    ):
        if sub is None:
            sub = Subscription(workspace_id=workspace_id)
            db.add(sub)
        sub.agreement_id, sub.customer_key = uuid.uuid4(), "gp_" + uuid.uuid4().hex
        sub.provider_context = provider_context
        sub.owner_id, sub.terms, sub.state = owner_id, terms.model_dump(), "checkout"
        sub.consent_at, sub.checkout_expires = now, now + CHECKOUT_LIFETIME
        sub.paid_from = sub.paid_through = sub.anchor_day = sub.billing_ref = None
        sub.cancel_at_end, sub.next_action_at = False, sub.checkout_expires
    result = Checkout(
        id=sub.agreement_id, customer_key=sub.customer_key, terms=sub.terms, expires_at=sub.checkout_expires
    )
    db.commit()
    return result


def _latest(db: Session, sub: Subscription) -> Invoice | None:
    return db.scalar(
        select(Invoice)
        .where(Invoice.agreement_id == sub.agreement_id)
        .order_by(Invoice.period_no.desc())
        .limit(1)
        .execution_options(populate_existing=True)
    )


def _attempt(db: Session, invoice: Invoice) -> ChargeAttempt:
    return db.scalars(
        select(ChargeAttempt)
        .where(ChargeAttempt.invoice_id == invoice.id)
        .order_by(ChargeAttempt.number.desc())
        .limit(1)
        .execution_options(populate_existing=True)
    ).one()


def _new_attempt(db: Session, invoice: Invoice, number: int):
    invoice.status = "pending"
    db.add(
        ChargeAttempt(
            invoice_id=invoice.id, order_id="gp_" + uuid.uuid4().hex, number=number, status="pending"
        )
    )


def _anchor(sub: Subscription, start: datetime) -> int:
    if sub.paid_through and sub.paid_through.astimezone(KST).date() == start.astimezone(KST).date():
        return sub.anchor_day
    return start.astimezone(KST).day


def _new_invoice(db: Session, sub: Subscription, now: datetime, previous: Invoice | None):
    invoice = Invoice(
        workspace_id=sub.workspace_id,
        agreement_id=sub.agreement_id,
        provider_context=sub.provider_context,
        consent_at=sub.consent_at,
        consented_by=sub.owner_id,
        period_no=previous.period_no + 1 if previous else 1,
        terms=sub.terms,
        period_start=now,
        period_end=next_month(now, _anchor(sub, now)),
        status="pending",
    )
    db.add(invoice)
    db.flush()
    _new_attempt(db, invoice, 1)
    sub.state, sub.next_action_at = "past_due", now
    return invoice


def _record_paid(
    sub: Subscription, invoice: Invoice, attempt: ChargeAttempt, payment: VerifiedPayment, start: datetime
) -> None:
    sub.anchor_day = _anchor(sub, start)
    sub.paid_from, sub.paid_through = start, next_month(start, sub.anchor_day)
    sub.state = "active"
    sub.next_action_at = sub.paid_through if sub.billing_ref else None
    invoice.period_start, invoice.period_end = sub.paid_from, sub.paid_through
    invoice.status = attempt.status = "paid"
    invoice.paid_at = payment.approved_at or start
    attempt.receipt_digest = hashlib.sha256(payment.payment_key.encode()).hexdigest()
    invoice.receipt_url = payment.receipt_url


def _dispatch(db: Session, workspace_id: uuid.UUID, invoice_id: uuid.UUID, gateway: Gateway, now: datetime):
    # Commit the intent before crossing the network. If the process dies after approval,
    # another session can retrieve the original order and finish the same invoice.
    db.commit()
    sub = _subscription(db, workspace_id, True)
    invoice = db.get(Invoice, invoice_id, populate_existing=True)
    if sub.agreement_id != invoice.agreement_id or invoice.status in ("paid", "void", "declined"):
        db.commit()
        return
    if not sub.billing_ref or sub.provider_context != getattr(gateway, "provider_context", ""):
        raise HTTPException(409, "동의한 결제 환경과 결제수단을 확인하세요")
    attempt = _attempt(db, invoice)
    recovery = attempt.sent_at is not None
    if not recovery and not sub.cancel_at_end:
        attempt.sent_at = now
        db.commit()
        sub = _subscription(db, workspace_id, True)
        invoice = db.get(Invoice, invoice_id, populate_existing=True)
        attempt = db.get(ChargeAttempt, attempt.order_id, populate_existing=True)
        if (
            sub.agreement_id != invoice.agreement_id
            or attempt.status != "pending"
            or invoice.status != "pending"
        ):
            db.commit()
            return
    try:
        receipt = (
            gateway.lookup(attempt.order_id, invoice.terms["monthly_krw"])
            if recovery or sub.cancel_at_end
            else None
        )
        if not receipt:
            if sub.cancel_at_end:
                if attempt.sent_at and now - attempt.sent_at < CHARGE_REPLAY_WINDOW:
                    raise BillingUncertain()
                invoice.status = attempt.status = "void"
                _finish(sub)
                db.commit()
                return
            if recovery and now - attempt.sent_at >= CHARGE_REPLAY_WINDOW:
                raise BillingUncertain()
            receipt = gateway.charge(
                sub.billing_ref,
                sub.customer_key,
                attempt.order_id,
                invoice.terms["name"],
                invoice.terms["monthly_krw"],
                attempt.order_id,
            )
        if not receipt:
            raise BillingUncertain()
    except BillingDeclined:
        invoice.status = attempt.status = "declined"
        sub.next_action_at = None
        if sub.cancel_at_end:
            _finish(sub)
    except BillingUncertain:
        invoice.status = attempt.status = "uncertain"
        sub.next_action_at = now + RECHECK
    else:
        # The subscription only accrues time after a verified payment. A missed month
        # or a temporarily disconnected provider does not create retroactive invoices.
        payment = VerifiedPayment(receipt) if isinstance(receipt, str) else receipt
        _record_paid(sub, invoice, attempt, payment, now)
    db.commit()


def reconcile_restored(
    db: Session,
    order_id: str,
    gateway: Gateway,
    *,
    confirmed_no_payment: bool = False,
    now: datetime | None = None,
) -> Literal["paid", "void", "uncertain"]:
    """Operator-only lookup. A stale backup is never sufficient authority for a new debit."""
    now = now or datetime.now(UTC)
    workspace = db.scalar(
        select(Invoice.workspace_id).join(ChargeAttempt).where(ChargeAttempt.order_id == order_id)
    )
    sub = _subscription(db, workspace, True) if workspace else None
    if (
        sub is None
        or sub.state != "past_due"
        or sub.billing_ref is not None
        or not sub.cancel_at_end
        or sub.next_action_at is not None
        or sub.provider_context != gateway.provider_context
    ):
        raise ValueError("이 결제 환경에서 확인할 복원 거래가 없습니다.")
    invoice = _latest(db, sub)
    attempt = _attempt(db, invoice) if invoice else None
    if (
        not attempt
        or attempt.order_id != order_id
        or invoice.status != "uncertain"
        or attempt.status != "uncertain"
    ):
        raise ValueError("현재 구독의 복원 보류 주문 번호를 확인하세요.")
    try:
        payment = gateway.lookup(order_id, invoice.terms["monthly_krw"])
    except (BillingUncertain, BillingDeclined):
        payment = None
        # Only a verified NOT_FOUND from this merchant can support the independent no-payment attestation.
        confirmed_no_payment = False
    result = "uncertain"
    if payment is None and confirmed_no_payment:
        invoice.status = attempt.status = "void"
        _finish(sub)
        result = "void"
    elif payment is not None and payment.approved_at is not None:
        approved = payment.approved_at
        if approved.tzinfo is not None and invoice.consent_at <= approved <= now:
            # Recover the originally purchased month without moving its end to the restore date.
            _record_paid(sub, invoice, attempt, payment, max(approved, invoice.period_start))
            if sub.paid_through <= now:
                _finish(sub)
            result = "paid"
    db.commit()
    return result


def activate(
    db: Session,
    workspace_id: uuid.UUID,
    owner_id: uuid.UUID,
    checkout_id: uuid.UUID,
    customer_key: str,
    auth_key: str,
    gateway: Gateway,
    now: datetime | None = None,
    *,
    provider_context: str = "",
) -> BillingView:
    now = now or datetime.now(UTC)
    sub = _subscription(db, workspace_id, True)
    if (
        not sub
        or (sub.agreement_id, sub.owner_id, sub.customer_key, sub.provider_context)
        != (checkout_id, owner_id, customer_key, provider_context)
        or provider_context != getattr(gateway, "provider_context", "")
    ):
        raise HTTPException(409, "이 워크스페이스에서 동의한 구독 신청을 확인하세요")
    existing = _latest(db, sub)
    if existing is not None:
        # A replayed card redirect cannot start an additional billing cycle or retry a decline.
        if existing.period_no == 1 and existing.status in ("pending", "uncertain") and sub.billing_ref:
            _dispatch(db, workspace_id, existing.id, gateway, now)
        else:
            db.commit()
        return read(db, workspace_id, now)
    if sub.state != "checkout" or sub.checkout_expires <= now:
        raise HTTPException(409, "구독 동의가 만료되었습니다. 조건을 다시 확인하세요")
    try:
        sub.billing_ref = gateway.issue(auth_key, customer_key, "issue_" + checkout_id.hex)
    except BillingDeclined:
        _finish(sub)
        db.commit()
        raise HTTPException(
            409, "결제수단 등록을 완료하지 못했습니다. 구독 조건을 확인하고 다시 신청하세요"
        ) from None
    except BillingUncertain:
        raise HTTPException(
            502, "결제수단 등록 결과를 확인하고 있습니다. 같은 신청에서 다시 시도하세요"
        ) from None
    if not sub.billing_ref:
        raise HTTPException(502, "결제수단 등록 결과를 확인할 수 없습니다")
    invoice = _new_invoice(db, sub, now, None)
    _dispatch(db, workspace_id, invoice.id, gateway, now)
    return read(db, workspace_id, now)


def _current_order(db: Session, sub: Subscription, order_id: str) -> tuple[Invoice, ChargeAttempt]:
    # Call only while holding the subscription lock. A request from another tab may refer
    # to a prior enrollment, an earlier billing cycle or an already retried decline.
    invoice = _latest(db, sub)
    attempt = _attempt(db, invoice) if invoice is not None else None
    if invoice is None or attempt is None or attempt.order_id != order_id:
        raise HTTPException(409, "결제 내역이 바뀌었습니다. 최신 주문을 확인하세요.")
    return invoice, attempt


def verify_payment(
    db: Session, workspace_id: uuid.UUID, order_id: str, gateway: Gateway, now: datetime | None = None
) -> BillingView:
    """Look up the displayed order without authorizing a new debit or changing its retry schedule."""
    now = now or datetime.now(UTC)
    sub = _subscription(db, workspace_id, True)
    if not sub or not sub.billing_ref or sub.provider_context != gateway.provider_context:
        raise HTTPException(409, "현재 구독의 결제 상태를 확인하세요.")
    invoice, attempt = _current_order(db, sub, order_id)
    if attempt.sent_at and invoice.status in ("pending", "uncertain"):
        try:
            receipt = gateway.lookup(order_id, invoice.terms["monthly_krw"])
        except (BillingUncertain, BillingDeclined):
            receipt = None
        if receipt:
            _record_paid(sub, invoice, attempt, receipt, now)
    db.commit()
    return read(db, workspace_id, now)


def change_renewal(
    db: Session,
    workspace_id: uuid.UUID,
    enabled: bool,
    now: datetime | None = None,
    *,
    provider_context: str | None = "",
    expected_target: str | None = None,
) -> BillingView:
    now = now or datetime.now(UTC)
    sub = _subscription(db, workspace_id, True)
    if not sub:
        raise HTTPException(409, "변경할 구독이 없습니다")
    if expected_target is not None:
        if sub.state == "checkout":
            if expected_target != str(sub.agreement_id):
                raise HTTPException(409, "구독 신청이 바뀌었습니다. 최신 신청을 확인하세요.")
        else:
            _current_order(db, sub, expected_target)
    if enabled:
        if (
            not sub.billing_ref
            or sub.provider_context != provider_context
            or sub.state != "active"
            or sub.paid_through <= now
        ):
            raise HTTPException(409, "이용 중인 결제 기간에 갱신을 재개할 수 있습니다")
        sub.cancel_at_end = False
    else:
        sub.cancel_at_end = True
        current = _latest(db, sub)
        if sub.state == "active" and sub.paid_through > now:
            sub.next_action_at = sub.paid_through
        elif current and current.status in ("pending", "uncertain") and not sub.billing_ref:
            # A restored snapshot cannot establish which debits or cancellations happened since its cutoff.
            sub.next_action_at = None
        elif current and current.status in ("pending", "uncertain") and _attempt(db, current).sent_at:
            # Stop new debits immediately; an in-flight approval can still be reconciled.
            sub.next_action_at = now
        else:
            if current and current.status == "pending":
                current.status = _attempt(db, current).status = "void"
            _finish(sub)
    db.commit()
    return read(db, workspace_id, now)


def _process(db: Session, sub: Subscription, gateway: Gateway, now: datetime, manual: bool):
    if sub.state == "checkout" or (sub.state == "active" and sub.cancel_at_end):
        _finish(sub)
        db.commit()
        return
    invoice = _latest(db, sub)
    if sub.state == "active":
        invoice = _new_invoice(db, sub, now, invoice)
    elif invoice.status == "declined":
        if not manual or sub.cancel_at_end:
            db.commit()
            return
        _new_attempt(db, invoice, _attempt(db, invoice).number + 1)
    _dispatch(db, sub.workspace_id, invoice.id, gateway, now)


def retry(
    db: Session, workspace_id: uuid.UUID, gateway: Gateway, now: datetime | None = None,
    *, expected_order: str | None = None,
) -> BillingView:
    now = now or datetime.now(UTC)
    sub = _subscription(db, workspace_id, True)
    if not sub or sub.state not in ("past_due", "active"):
        raise HTTPException(409, "재확인할 결제가 없습니다")
    if not sub.billing_ref or sub.provider_context != getattr(gateway, "provider_context", ""):
        raise HTTPException(409, "거래 상태를 운영자에게 확인하세요")
    if expected_order is not None:
        invoice, _ = _current_order(db, sub, expected_order)
        if invoice.status in ("pending", "uncertain") or sub.cancel_at_end:
            raise HTTPException(409, "결제 상태가 바뀌었습니다. 최신 결제 내역을 확인하세요.")
    if sub.state == "past_due" or sub.paid_through <= now:
        _process(db, sub, gateway, now, manual=True)
    else:
        db.commit()
    return read(db, workspace_id, now)


def process_due(db: Session, gateway: Gateway, now: datetime | None = None) -> bool:
    now = now or datetime.now(UTC)
    sub = db.scalar(
        select(Subscription)
        .where(
            Subscription.next_action_at <= now,
            Subscription.provider_context == getattr(gateway, "provider_context", ""),
        )
        .order_by(Subscription.next_action_at, Subscription.workspace_id)
        .limit(1)
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    if not sub:
        db.commit()
        return False
    _process(db, sub, gateway, now, manual=False)
    return True
