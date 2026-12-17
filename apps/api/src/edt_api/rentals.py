"""Private inquiries. The shared plan and the accepted price are frozen independently."""

import hashlib
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from . import workspaces
from .collection_catalog import CommunityInput, PublicLocation, PublicPlan, plan
from .collection_models import Publication
from .collections import _source, transaction
from .host_models import HostClaim, HostInventoryItem
from .hosts import active_host, official_for
from .rental_models import Rental
from .settings import Settings
from .workspace_models import Membership

ROOT = "/v1/rentals"


class RentalAttachment(CommunityInput):
    layout_id: UUID
    revision: int = Field(ge=0, strict=True)
    preview_id: str = Field(pattern=r"^[a-f0-9]{64}$")


class RentalInquiry(CommunityInput):
    request_id: UUID
    host_id: UUID
    host_version: int = Field(ge=1, strict=True)
    starts_at: datetime
    ends_at: datetime
    guests: int = Field(ge=1, le=100000, strict=True)
    contact: str = Field(min_length=1, max_length=160)
    message: str = Field(min_length=1, max_length=1000)
    equipment: list[HostInventoryItem] = Field(default_factory=list, max_length=200)
    attachment: RentalAttachment | None = None


class RentalReply(CommunityInput):
    decision: Literal["quote", "decline"]
    message: str = Field(min_length=1, max_length=1000)
    amount_krw: int | None = Field(default=None, ge=100, le=1_000_000_000, strict=True)


class RentalVenue(PublicLocation):
    business: str
    title: str
    revision: int


class SharedRentalPlan(PublicPlan):
    revision: int
    custom: bool


class RentalReceipt(BaseModel):
    id: UUID
    incoming: bool
    current: bool
    venue: RentalVenue
    attachment: SharedRentalPlan
    starts_at: datetime
    ends_at: datetime
    guests: int
    contact: str
    message: str
    equipment: list[HostInventoryItem]
    status: Literal["requested", "quoted", "paying", "paid", "declined", "cancelled"]
    reply: str
    amount_krw: int | None
    payment_mode: str | None
    created_at: datetime
    paid_at: datetime | None


def _receipt(row: Rental, member: Membership, version: int | None) -> RentalReceipt:
    return RentalReceipt(
        id=row.id, incoming=row.requester_id != member.id,
        current=version == row.host_version and row.starts_at > datetime.now(UTC),
        venue=row.venue, attachment=row.attachment,
        starts_at=row.starts_at.astimezone(UTC), ends_at=row.ends_at.astimezone(UTC),
        guests=row.guests, contact=row.contact, message=row.message, equipment=row.equipment,
        status=row.status, reply=row.reply, amount_krw=row.amount_krw, payment_mode=row.payment_mode,
        created_at=row.created_at.astimezone(UTC), paid_at=row.paid_at and row.paid_at.astimezone(UTC),
    )


def _get(db: Session, member: Membership, rental_id: UUID, *, incoming=False) -> Rental:
    query = select(Rental).where(Rental.id == rental_id)
    if incoming:
        query = query.join(HostClaim).where(HostClaim.member_id == member.id)
    else:
        query = query.where(Rental.requester_id == member.id)
    row = db.scalar(query.with_for_update(of=Rental))
    if row is None:
        raise HTTPException(404, "대관 문의를 찾을 수 없습니다.")
    return row


def _available(db: Session, place_key: str, start: datetime, end: datetime, *, exclude: UUID | None = None):
    # Serialize competing confirmations even when a new claim replaces the original host.
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": "rental:" + place_key})
    booked = select(Rental.id).where(
        Rental.place_key == place_key, Rental.starts_at < end, Rental.ends_at > start,
        Rental.status.in_(("paying", "paid")),
    )
    if exclude:
        booked = booked.where(Rental.id != exclude)
    if db.scalar(booked) is not None:
        raise HTTPException(409, "이미 예약되었거나 결제 중인 시간입니다. 다른 시간을 선택하세요.")


def _check_terms(host: HostClaim, version: int, starts_at: datetime):
    if host.version != version:
        raise HTTPException(409, "공식 배치 또는 보유 집기가 변경되었습니다. 새 정보를 확인하고 다시 문의하세요.")
    if starts_at <= datetime.now(UTC):
        raise HTTPException(409, "대관 시작 시각이 지났습니다.")


def lock_for_payment(db: Session, member: Membership, rental_id: UUID, *, recover: bool = False) -> Rental:
    row = _get(db, member, rental_id)
    if row.status == "paid" or (recover and row.status == "paying"):
        return row
    if row.status not in ("quoted", "paying") or not row.amount_krw:
        raise HTTPException(409, "결제 가능한 견적이 없습니다.")
    host = active_host(db, row.host_id, lock=True)
    _check_terms(host, row.host_version, row.starts_at)
    _available(db, row.place_key, row.starts_at, row.ends_at, exclude=row.id)
    return row


def _attach(db: Session, member: Membership, host: HostClaim, ref: RentalAttachment | None):
    if ref:
        with workspaces.tenant_scope(db, member.workspace_id):
            view, token, _, _ = _source(db, member, ref)
        if ref.preview_id != token:
            raise HTTPException(409, "첨부 배치가 변경되었습니다. 다시 미리 보세요.")
        return SharedRentalPlan(**view.model_dump(), revision=ref.revision, custom=True)
    entry = db.get(Publication, host.entry_id)
    return SharedRentalPlan(**plan(entry).model_dump(), revision=entry.revision, custom=False)


def _submit(db: Session, member: Membership, body: RentalInquiry) -> RentalReceipt:
    fingerprint = hashlib.sha256(body.model_dump_json().encode()).hexdigest()
    existing = db.scalar(select(Rental).where(
        Rental.requester_id == member.id, Rental.request_id == body.request_id))
    if existing:
        if existing.request_hash != fingerprint:
            raise HTTPException(409, "이전에 전송한 문의와 내용이 다릅니다.")
        current = db.get(HostClaim, existing.host_id)
        return _receipt(existing, member, current.version if current.status == "approved" else None)
    if not body.starts_at.tzinfo or not body.ends_at.tzinfo or body.ends_at <= body.starts_at:
        raise HTTPException(422, "시간대와 시작·종료 시각을 확인하세요.")
    host = active_host(db, body.host_id, lock=True)
    if db.scalar(select(Membership.id).where(
        Membership.account_id == member.account_id, Membership.workspace_id == host.workspace_id
    )):
        raise HTTPException(403, "소속된 호스트 팀의 공간에는 직접 대관을 문의할 수 없습니다.")
    _check_terms(host, body.host_version, body.starts_at)
    stock = {item["name"]: item["quantity"] for item in host.inventory}
    for item in body.equipment:
        if not 0 < item.quantity <= stock.pop(item.name, 0):
            raise HTTPException(422, "요청한 집기 종류와 수량이 보유 목록과 맞지 않습니다.")
    _available(db, host.place_key, body.starts_at, body.ends_at)
    if db.scalar(select(Rental.id).where(
        Rental.requester_id == member.id, Rental.host_id == host.id, Rental.host_version == host.version,
        Rental.starts_at == body.starts_at, Rental.ends_at == body.ends_at,
        Rental.status.in_(("requested", "quoted")),
    )):
        raise HTTPException(409, "같은 시간에 보낸 문의가 있습니다. 대관 내역을 확인하세요.")
    attached = _attach(db, member, host, body.attachment)
    info = host.publication
    venue = RentalVenue(business=host.business, **{k: info[k] for k in RentalVenue.model_fields if k != "business"})
    row = Rental(
        request_id=body.request_id, request_hash=fingerprint, requester_id=member.id,
        host_id=host.id, place_key=host.place_key, host_version=host.version, venue=venue.model_dump(),
        starts_at=body.starts_at, ends_at=body.ends_at, guests=body.guests, contact=body.contact,
        message=body.message, equipment=[item.model_dump() for item in body.equipment],
        attachment=attached.model_dump(mode="json"),
    )
    db.add(row)
    db.flush()
    return _receipt(row, member, host.version)


def register(app: FastAPI, engine: Engine, settings: Settings):
    @app.get(ROOT)
    def inbox(request: Request, response: Response) -> list[RentalReceipt]:
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            rows = db.execute(select(Rental, HostClaim).join(HostClaim).where(
                (Rental.requester_id == member.id) | (HostClaim.member_id == member.id)
            ).order_by(Rental.created_at.desc())).all()
            live = {space.id: space.version for space in official_for(db, list({h.entry_id for _, h in rows})).values()}
            return [_receipt(row, member, live.get(host.id)) for row, host in rows
                    if row.requester_id == member.id or host.id in live]

    @app.post(ROOT, status_code=201)
    def inquire(body: RentalInquiry, request: Request, response: Response) -> RentalReceipt:
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            return _submit(db, member, body)

    @app.post(ROOT + "/{rental_id}/reply")
    def answer(rental_id: UUID, body: RentalReply, request: Request, response: Response) -> RentalReceipt:
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            row = _get(db, member, rental_id, incoming=True)
            host = active_host(db, row.host_id, lock=True)
            if row.status != "requested":
                raise HTTPException(409, "이미 처리된 문의입니다.")
            if (body.decision == "quote") != (body.amount_krw is not None):
                raise HTTPException(422, "견적을 보낼 때만 결제 금액을 지정하세요.")
            if body.decision == "quote":
                _check_terms(host, row.host_version, row.starts_at)
                _available(db, row.place_key, row.starts_at, row.ends_at)
            row.status = "quoted" if body.decision == "quote" else "declined"
            row.reply, row.amount_krw = body.message, body.amount_krw
            return _receipt(row, member, host.version)

    @app.post(ROOT + "/{rental_id}/cancel")
    def cancel(rental_id: UUID, request: Request, response: Response) -> RentalReceipt:
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            row = _get(db, member, rental_id)
            if row.status not in ("requested", "quoted", "cancelled"):
                raise HTTPException(409, "이 단계에서는 문의를 취소할 수 없습니다.")
            row.status = "cancelled"
            return _receipt(row, member, None)
