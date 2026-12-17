"""Public plan and owner-only subscription endpoints for the active workspace."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from . import subscription_ledger as ledger
from .settings import Settings
from .storage_usage import effective_limit
from .toss_billing import configured_terms, get_billing_gateway, provider_context


class BillingOffer(BaseModel):
    enabled: bool
    mode: Literal["off", "test", "live"]
    offer: ledger.PlanTerms | None
    free_storage_bytes: int | None
    free_monthly_runs: int | None


class SubscriptionStatus(BillingOffer):
    billing: ledger.BillingView
    effective_plan: ledger.PlanTerms | None


class CheckoutConsent(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    consent: StrictBool
    terms: ledger.PlanTerms


class CheckoutDetails(BaseModel):
    checkout_id: UUID
    client_key: str
    customer_key: str
    expires_at: datetime
    terms: ledger.PlanTerms


class ConfirmCard(BaseModel):
    model_config = ConfigDict(extra="forbid")
    checkout_id: UUID
    customer_key: str = Field(pattern=r"^[A-Za-z0-9_.=@-]{22,255}$")
    auth_key: str = Field(min_length=1, max_length=300, repr=False)


class ChangeRenewal(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: StrictBool
    expected_target: str | None = Field(default=None, min_length=1, max_length=48)


class PaymentOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")
    order_id: str = Field(min_length=1, max_length=48)


class RetryPayment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # Older clients send an empty object.
    order_id: str | None = Field(default=None, min_length=1, max_length=48)


def register(app: FastAPI, engine: Engine, settings: Settings, require_owner) -> None:
    app.state.billing_gateway = get_billing_gateway(settings)
    merchant = provider_context(settings)
    base = "/v1/account/workspaces/{workspace_id}/subscription"

    def offer() -> BillingOffer:
        gateway = app.state.billing_gateway
        mode = settings.billing_mode if gateway and settings.billing_mode in ("test", "live") else "off"
        terms = configured_terms(settings) if mode != "off" else None
        return BillingOffer(
            enabled=terms is not None,
            mode=mode,
            offer=terms,
            free_storage_bytes=effective_limit(
                settings.billing_free_storage_bytes, settings.workspace_upload_limit_bytes
            ),
            free_monthly_runs=effective_limit(
                settings.billing_free_monthly_runs, settings.workspace_monthly_run_limit
            ),
        )

    def status(db: Session, view: ledger.BillingView):
        return SubscriptionStatus(
            **offer().model_dump(), billing=view, effective_plan=ledger.workspace_entitlements(db)
        )

    def gateway():
        if app.state.billing_gateway is None:
            raise HTTPException(503, "결제 서비스 연결을 확인해 주세요")
        return app.state.billing_gateway

    def owner(db: Session, request: Request, response: Response, workspace_id: UUID):
        response.headers["Cache-Control"] = "private, no-store"
        if request.method == "POST" and request.headers.get("origin") not in settings.web_origins:
            raise HTTPException(403, "허용된 사이트에서 요청해 주세요")
        service = app.state.billing_gateway
        db.info.update(
            workspace_id=workspace_id,
            billing_mode=settings.billing_mode,
            billing_provider_context=merchant,
            billing_action_context=service.provider_context if service else None,
        )
        return require_owner(db, request, workspace_id)

    @app.get("/v1/billing/offer")
    def public_billing_offer(response: Response) -> BillingOffer:
        response.headers["Cache-Control"] = "no-store"
        return offer()

    @app.get(base)
    def workspace_subscription(
        workspace_id: UUID, request: Request, response: Response
    ) -> SubscriptionStatus:
        with Session(engine) as db:
            owner(db, request, response, workspace_id)
            return status(db, ledger.read(db, workspace_id))

    @app.post(base + "/checkout")
    def subscription_checkout(
        workspace_id: UUID, body: CheckoutConsent, request: Request, response: Response
    ) -> CheckoutDetails:
        with Session(engine) as db:
            row = owner(db, request, response, workspace_id)
            terms = offer().offer
            if terms is None:
                raise HTTPException(503, "현재 신청 가능한 유료 요금제가 없습니다")
            if not body.consent or body.terms != terms:
                raise HTTPException(409, "현재 요금과 정기 결제 조건을 다시 확인해 주세요")
            checkout = ledger.prepare(
                db, workspace_id, row.account_id, terms, provider_context=gateway().provider_context
            )
            return CheckoutDetails(
                checkout_id=checkout.id,
                client_key=settings.toss_client_key,
                customer_key=checkout.customer_key,
                expires_at=checkout.expires_at,
                terms=terms,
            )

    @app.post(base + "/confirm")
    def subscription_confirm(
        workspace_id: UUID, body: ConfirmCard, request: Request, response: Response
    ) -> SubscriptionStatus:
        with Session(engine) as db:
            row = owner(db, request, response, workspace_id)
            service = gateway()
            return status(
                db,
                ledger.activate(
                    db,
                    workspace_id,
                    row.account_id,
                    body.checkout_id,
                    body.customer_key,
                    body.auth_key,
                    service,
                    provider_context=service.provider_context,
                ),
            )

    @app.post(base + "/renewal")
    def subscription_renewal(
        workspace_id: UUID, body: ChangeRenewal, request: Request, response: Response
    ) -> SubscriptionStatus:
        with Session(engine) as db:
            owner(db, request, response, workspace_id)
            context = gateway().provider_context if body.enabled else None
            view = ledger.change_renewal(
                db, workspace_id, body.enabled, provider_context=context, expected_target=body.expected_target
            )
            return status(db, view)

    @app.post(base + "/verify")
    def subscription_verify(
        workspace_id: UUID, body: PaymentOrder, request: Request, response: Response
    ) -> SubscriptionStatus:
        with Session(engine) as db:
            owner(db, request, response, workspace_id)
            return status(db, ledger.verify_payment(db, workspace_id, body.order_id, gateway()))

    @app.post(base + "/retry")
    def subscription_retry(
        workspace_id: UUID, request: Request, response: Response, body: RetryPayment | None = None
    ) -> SubscriptionStatus:
        with Session(engine) as db:
            owner(db, request, response, workspace_id)
            view = ledger.retry(db, workspace_id, gateway(), expected_order=body.order_id if body else None)
            return status(db, view)
