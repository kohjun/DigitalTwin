"""Review venue authority separately from the underlying floor plan's measurement tier."""

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID, uuid4

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import Field, field_validator
from sqlalchemy import Engine, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .collection_catalog import CommunityInput, Text, description, place_identity
from .collection_models import Publication
from .collections import transaction
from .host_models import HostClaim, HostDecision, HostInventoryItem, OfficialSpace
from .settings import Settings
from .workspace_models import Membership

HOSTS = "/v1/hosts"
OPEN = ("pending", "approved", "suspended")
TRANSITIONS = {
    "approve": (("pending", "suspended"), "approved"),
    "decline": (("pending",), "declined"),
    "suspend": (("approved",), "suspended"),
    "revoke": (("approved", "suspended"), "revoked"),
}


class HostApplication(CommunityInput):
    entry_id: str = Field(min_length=1, max_length=36)
    business: Text
    contact: str = Field(min_length=1, max_length=160)
    evidence: str = Field(min_length=5, max_length=1500)


class HostUpdate(CommunityInput):
    version: int = Field(ge=1, strict=True)
    entry_id: str = Field(min_length=1, max_length=36)
    inventory: list[HostInventoryItem] = Field(max_length=200)
    notes: str = Field(max_length=1000)

    @field_validator("inventory")
    @classmethod
    def distinct_names(cls, rows):
        if len({"".join(row.name.casefold().split()) for row in rows}) != len(rows):
            raise ValueError("같은 집기는 한 항목에 합쳐 주세요.")
        return rows


class HostReview(CommunityInput):
    version: int = Field(ge=1, strict=True)
    decision: Literal["approve", "decline", "suspend", "revoke"]
    reason: str = Field(min_length=1, max_length=500)


class HostRecord(OfficialSpace):
    place: str
    branch: str
    floor: str
    place_key: str
    title: str
    revision: int
    tier: str
    contact: str
    evidence: str
    status: Literal["pending", "approved", "declined", "suspended", "revoked"]
    reason: str
    active: bool
    can_review: bool
    created_at: datetime
    updated_at: datetime


class HostDesk(CommunityInput):
    owner: bool
    reviewer: bool
    mine: list[HostRecord]
    review: list[HostRecord]


def _active():
    return (select(HostClaim, Publication.details)
            .join(Membership, Membership.id == HostClaim.member_id)
            .join(Publication, Publication.id == HostClaim.entry_id)
            .where(HostClaim.status == "approved", Membership.role == "owner",
                   Membership.workspace_id == HostClaim.workspace_id, Publication.member_id == Membership.id)
            .execution_options(populate_existing=True))


def active_host(db: Session, host_id: UUID, *, lock=False) -> HostClaim:
    """Issuing or settling an inquiry locks the authority row until commit."""
    query = _active().where(HostClaim.id == host_id)
    if lock:
        query = query.with_for_update(of=HostClaim)
    pair = db.execute(query).first()
    if not pair or pair[0].place_key != place_identity(description(pair[0].entry_id, pair[1])):
        raise HTTPException(409, "호스트 인증이나 공식 공간 공개 상태가 변경되었습니다.")
    return pair[0]


def official_for(db: Session, entry_ids: list[str]) -> dict[str, OfficialSpace]:
    if not entry_ids:
        return {}
    return {
        row.entry_id: OfficialSpace.model_validate(row, from_attributes=True)
        for row, details in db.execute(_active().where(HostClaim.entry_id.in_(entry_ids)))
        if row.place_key == place_identity(description(row.entry_id, details))
    }


def _record(row: HostClaim, *, active: bool, reviewer=False) -> HostRecord:
    return HostRecord(
        **OfficialSpace.model_validate(row, from_attributes=True).model_dump(), **row.publication,
        place_key=row.place_key, contact=row.contact, evidence=row.evidence, status=row.status,
        reason=row.reason, active=active, can_review=reviewer and row.status in OPEN,
        created_at=row.created_at.astimezone(UTC), updated_at=row.updated_at.astimezone(UTC),
    )


def _save(db: Session, row: HostClaim, actor: UUID | None, action: str, reason: str):
    row.version += 1
    row.updated_at = datetime.now(UTC)
    # The two unique indexes arbitrate concurrent submissions and cross-reviewer approvals.
    try:
        db.flush()
    except IntegrityError as exc:
        if action not in ("apply", "approve"):
            raise
        raise HTTPException(409, "같은 지점·층에 진행 중인 신청이나 승인된 호스트가 있습니다.") from exc
    db.add(HostDecision(host_id=row.id, version=row.version, actor_id=actor, action=action,
                        reason=reason, entry_id=row.entry_id, created_at=row.updated_at))


def release_publication(db: Session, entry_id: str):
    """Called under the publication lock, before changing its location or withdrawing it."""
    for row in db.scalars(select(HostClaim).where(
        HostClaim.entry_id == entry_id, HostClaim.status.in_(OPEN)
    ).with_for_update()):
        row.status = "revoked"
        row.reason = "공개 철회 또는 장소 변경으로 인증이 종료되었습니다. 새 공개 배치로 다시 신청하세요."
        _save(db, row, None, "release", row.reason)


def _owned_plan(db: Session, member: Membership, entry_id: str) -> tuple[str, dict]:
    if member.role != "owner":
        raise HTTPException(403, "팀 소유자만 호스트를 신청하거나 공식 공간을 관리할 수 있습니다.")
    entry = db.scalar(select(Publication).where(
        Publication.id == entry_id, Publication.member_id == member.id
    ).with_for_update(read=True))
    if not entry:
        raise HTTPException(404, "현재 팀에서 직접 공개한 배치를 선택하세요.")
    info = description(entry.id, entry.details)
    return place_identity(info), {
        "place": info.place, "branch": info.branch, "floor": info.floor, "title": info.title,
        "revision": entry.revision, "tier": entry.snapshot["tier"],
    }


def _locked(db: Session, host_id: UUID, version: int, member_id: UUID | None = None):
    query = select(HostClaim).where(HostClaim.id == host_id)
    if member_id:
        query = query.where(HostClaim.member_id == member_id)
    row = db.scalar(query.with_for_update().execution_options(populate_existing=True))
    if not row:
        raise HTTPException(404, "호스트 신청을 찾을 수 없습니다.")
    if row.version != version:
        raise HTTPException(409, "호스트 정보가 변경되었습니다. 최신 정보를 다시 확인하세요.")
    return row


def _teams(member: Membership):
    return select(Membership.workspace_id).where(Membership.account_id == member.account_id)


def register(app: FastAPI, engine: Engine, settings: Settings):
    @app.get(HOSTS)
    def host_desk(request: Request, response: Response) -> HostDesk:
        with transaction(engine, settings, request, response) as (db, member):
            owner = member.role == "owner"
            reviewer = str(member.account_id) in settings.host_reviewers
            query = select(HostClaim).order_by(HostClaim.updated_at.desc())
            mine = db.scalars(query.where(HostClaim.member_id == member.id)).all() if owner else []
            # Reviewers may belong to more than one team. Do not expose a teammate's private proof.
            review = db.scalars(query.where(
                ~HostClaim.workspace_id.in_(_teams(member))
            )).all() if reviewer else []
            live = official_for(db, [r.entry_id for r in (*mine, *review) if r.status == "approved"])
            active = {s.id for s in live.values()}
            return HostDesk(owner=owner, reviewer=reviewer,
                            mine=[_record(r, active=r.id in active) for r in mine],
                            review=[_record(r, active=r.id in active, reviewer=True) for r in review])

    @app.post(HOSTS, status_code=201)
    def apply_host(body: HostApplication, request: Request, response: Response) -> HostRecord:
        with transaction(engine, settings, request, response) as (db, member):
            key, publication = _owned_plan(db, member, body.entry_id)
            row = HostClaim(id=uuid4(), workspace_id=member.workspace_id, member_id=member.id,
                            **body.model_dump(), place_key=key, publication=publication,
                            inventory=[], notes="", status="pending", reason="", version=0,
                            created_at=datetime.now(UTC))
            db.add(row)
            _save(db, row, member.account_id, "apply", "")
            return _record(row, active=False)

    @app.put(HOSTS + "/{host_id}")
    def update_host(host_id: UUID, body: HostUpdate, request: Request, response: Response) -> HostRecord:
        with transaction(engine, settings, request, response) as (db, member):
            key, publication = _owned_plan(db, member, body.entry_id)
            row = _locked(db, host_id, body.version, member.id)
            active_host(db, row.id)
            if key != row.place_key:
                raise HTTPException(409, "승인된 장소와 지점·층이 같은 공개 배치를 선택하세요.")
            # An unchanged save must not invalidate inquiries tied to this official version.
            inventory = [item.model_dump() for item in body.inventory]
            if (row.entry_id == body.entry_id and row.publication == publication
                    and row.inventory == inventory and row.notes == body.notes):
                return _record(row, active=True)
            row.entry_id, row.publication = body.entry_id, publication
            row.inventory = inventory
            row.notes = body.notes
            _save(db, row, member.account_id, "update", "")
            return _record(row, active=True)

    @app.post(HOSTS + "/{host_id}/review")
    def review_host(host_id: UUID, body: HostReview, request: Request, response: Response) -> HostRecord:
        with transaction(engine, settings, request, response) as (db, member):
            if str(member.account_id) not in settings.host_reviewers:
                raise HTTPException(403, "호스트 심사 권한이 필요합니다.")
            row = _locked(db, host_id, body.version)
            if row.workspace_id in db.scalars(_teams(member)):
                raise HTTPException(403, "자신이 참여하는 팀의 신청은 다른 심사자가 검토해야 합니다.")
            allowed, result = TRANSITIONS[body.decision]
            if row.status not in allowed:
                raise HTTPException(409, "현재 상태에서는 해당 결정을 내릴 수 없습니다.")
            row.status, row.reason = result, body.reason
            _save(db, row, member.account_id, body.decision, row.reason)
            if result == "approved":
                active_host(db, row.id)
            return _record(row, active=result == "approved", reviewer=True)
