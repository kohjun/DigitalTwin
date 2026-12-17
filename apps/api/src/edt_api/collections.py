"""Opt-in publication, independent copies and review of community suggestions."""

import hashlib
import json
from contextlib import contextmanager
from datetime import datetime
from typing import Literal
from uuid import UUID, uuid4

from edt_domain.schema import LayoutDoc, VenueGeometry
from fastapi import FastAPI, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from . import workspaces
from .collection_catalog import (
    Category,
    CollectionDetail,
    CollectionItem,
    CommunityInput,
    Description,
    PublicLocation,
    PublicPlan,
    ReactionOut,
    catalog,
    description,
    place_identity,
    plan,
    reaction,
)
from .collection_documents import EXAMPLES, new_copy, snapshot
from .collection_models import CollectionCopy, CollectionNote, Publication, Reaction
from .event_models import Layout
from .events import Actor, head
from .external_layouts import Change, commit_layout
from .models import VenueVersion
from .settings import Settings
from .workspace_models import Account, Membership

PUBLIC = "/v1/collections"
OWN = "/v1/studio/publications"


class PreviewInput(CommunityInput):
    layout_id: UUID
    revision: int = Field(ge=0, strict=True)


class PublicationPreview(PublicPlan):
    preview_id: str


class PublishInput(Description, PreviewInput):
    preview_id: str = Field(pattern=r"^[0-9a-f]{64}$")


class PublicationReceipt(BaseModel):
    id: str


class ReportInput(CommunityInput):
    message: str = Field(min_length=1, max_length=500)


class SuggestionInput(ReportInput):
    change: Change | None = None


class CommunityNote(SuggestionInput):
    id: UUID
    kind: Literal["duplicate", "suggestion"]
    created_at: datetime


class MyPublication(Description, PreviewInput):
    id: str
    tier: str
    notes: list[CommunityNote]


class DecisionOut(BaseModel):
    revision: int | None


class ReactionInput(CommunityInput):
    liked: bool | None = None
    saved: bool | None = None


class CopyRequest(CommunityInput):
    request_id: UUID


class AvailabilityInput(CommunityInput):
    ids: list[UUID] = Field(min_length=1, max_length=100)


class CopyReceipt(BaseModel):
    venue_id: UUID
    layout_id: UUID


def _source(db: Session, member: Membership, body: PreviewInput):
    # Lock in the same order as the geometry editor. A public preview can never
    # be swapped for an updated document between confirmation and publication.
    db.scalar(select(VenueVersion.id).join(Layout, Layout.venue_version_id == VenueVersion.id)
              .where(Layout.id == body.layout_id).with_for_update(of=VenueVersion))
    layout = db.scalar(select(Layout).where(Layout.id == body.layout_id).with_for_update())
    if not layout:
        raise HTTPException(404, "현재 팀에서 배치를 찾을 수 없습니다.")
    if layout.head_number != body.revision:
        raise HTTPException(409, "원본이 변경되었습니다. 최신 버전을 다시 확인하세요.")
    version = layout.venue_version
    tier = {"basic": "도면 검수 · Basic", "standard": "도면 검수 · Standard"}.get(version.fidelity_tier, "미검수 초안")
    try:
        geometry, doc, lookup = snapshot(VenueGeometry.model_validate(version.geometry),
                                         LayoutDoc.model_validate(head(db, layout).doc))
    except ValueError as exc:
        raise HTTPException(422, "한 층의 구조와 가구 배치를 먼저 확인하세요.") from exc
    view = PublicPlan(geometry=geometry, layout=doc, tier=tier)
    raw = json.dumps([str(member.id), str(layout.id), layout.head_number, version.revision,
                      view.model_dump(mode="json")], sort_keys=True, separators=(",", ":"))
    return view, hashlib.sha256(raw.encode()).hexdigest(), lookup, version.venue_id


def _entry(db: Session, key: str, owner: Membership | None = None) -> Publication:
    query = select(Publication).where(Publication.id == key)
    if owner:
        query = query.where(Publication.member_id == owner.id)
    row = db.scalar(query.with_for_update(read=not owner))
    if not row:
        raise HTTPException(404, "공개 배치를 찾을 수 없습니다.")
    return row


def _same_author(db: Session, row: Publication, member: Membership) -> bool:
    return db.scalar(select(Membership.account_id).where(Membership.id == row.member_id)) == member.account_id


@contextmanager
def transaction(engine: Engine, settings: Settings, request: Request, response: Response, *, guest=False, edit=False):
    response.headers["Cache-Control"] = "private, no-store"
    workspaces.check_origin(request, settings)
    with Session(engine) as db, db.begin():
        session = workspaces.session_row(db, request)
        member = None
        if session:
            query = select(Membership).where(
                Membership.workspace_id == session.workspace_id, Membership.account_id == session.account_id)
            if not guest:
                workspaces.check_active_workspace(request, session.workspace_id)
                query = query.with_for_update()
            member = db.scalar(query)
        if not guest and not member:
            raise HTTPException(401, "로그인 후 이용할 수 있습니다.")
        if edit and member.role not in {"owner", "editor"}:
            raise HTTPException(403, "이 작업에는 팀 편집 권한이 필요합니다.")
        yield db, member


def register(app: FastAPI, engine: Engine, settings: Settings):
    from .hosts import official_for, release_publication

    @app.get(PUBLIC)
    def browse(request: Request, response: Response, q: str = Query("", max_length=240),
               category: Category | None = None, place_key: str | None = None,
               saved: bool = False, liked: bool = False, official_only: bool = False,
               offset: int = Query(0, ge=0)) -> list[CollectionItem]:
        with transaction(engine, settings, request, response, guest=True) as (db, member):
            return catalog(db, member, query=q, category=category, place_key=place_key,
                           saved=saved, liked=liked, official_only=official_only, offset=offset)

    @app.post(PUBLIC + "/availability")
    def availability(body: AvailabilityInput, response: Response) -> dict[str, str]:
        # Recheck only currently displayed public cards, without fetching the plans again.
        response.headers["Cache-Control"] = "no-store"
        with Session(engine) as db:
            rows = db.execute(select(Publication.id, Publication.details)
                              .where(Publication.id.in_([str(k) for k in body.ids]))).all()
            active = official_for(db, [key for key, _ in rows])
            return {key: place_identity(description(key, details)) + (
                f".{active[key].id}.{active[key].version}" if key in active else "") for key, details in rows}

    @app.get(PUBLIC + "/{entry_id}")
    def collection_detail(entry_id: str, request: Request, response: Response) -> CollectionDetail:
        with transaction(engine, settings, request, response, guest=True) as (db, member):
            item, *related = catalog(db, member, item_id=entry_id)
            return CollectionDetail(item=item, related=related)

    @app.put(PUBLIC + "/{entry_id}/reaction")
    def react(entry_id: str, body: ReactionInput, request: Request, response: Response) -> ReactionOut:
        with transaction(engine, settings, request, response) as (db, member):
            _entry(db, entry_id)
            if body.saved is None and body.liked is None:
                raise HTTPException(422, "좋아요 또는 저장 상태를 지정하세요.")
            account = member.account_id
            # The same account may have two sessions in different workspaces.
            db.scalar(select(Account.id).where(Account.id == account).with_for_update())
            flags = db.get(Reaction, (entry_id, account))
            if flags is None:
                flags = Reaction(entry_id=entry_id, account_id=account)
                db.add(flags)
            if body.liked is not None:
                flags.liked = body.liked
            if body.saved is not None:
                flags.saved = body.saved
            db.flush()
            return reaction(db, entry_id, account)

    @app.post(PUBLIC + "/{entry_id}/copy", status_code=201)
    def copy_public_layout(entry_id: str, body: CopyRequest, request: Request, response: Response) -> CopyReceipt:
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            row = _entry(db, entry_id)
            receipt = db.get(CollectionCopy, (member.id, body.request_id))
            if receipt:
                if receipt.entry_id != entry_id:
                    raise HTTPException(409, "이 요청 ID는 다른 사본에 사용했습니다.")
                return CopyReceipt(venue_id=receipt.venue_id, layout_id=receipt.layout_id)
            view = plan(row)
            info = description(row.id, row.details)
            with workspaces.tenant_scope(db, member.workspace_id):
                venue, version, layout = new_copy(info.title, info.category, view.geometry, view.layout)
                db.add_all([venue, version, layout])
            db.add(CollectionCopy(member_id=member.id, request_id=body.request_id, entry_id=row.id,
                                  venue_id=venue.id, layout_id=layout.id))
            return CopyReceipt(venue_id=venue.id, layout_id=layout.id)

    def note(db, member, key, message, change, kind):
        row = _entry(db, key)
        if key in EXAMPLES or _same_author(db, row, member):
            raise HTTPException(403, "다른 사람이 공개한 배치에만 의견을 보낼 수 있습니다.")
        if change and not any(item.id == change.object_id for item in plan(row).layout.objects):
            raise HTTPException(422, "이 배치에 있는 가구를 선택하세요.")
        db.add(CollectionNote(entry_id=row.id, account_id=member.account_id, message=message, kind=kind,
                              change=change.model_dump(mode="json") if change else None))

    @app.post(PUBLIC + "/{entry_id}/reports", status_code=204)
    def report_duplicate(entry_id: str, body: ReportInput, request: Request, response: Response):
        with transaction(engine, settings, request, response) as (db, member):
            note(db, member, entry_id, body.message, None, "duplicate")

    @app.post(PUBLIC + "/{entry_id}/suggestions", status_code=204)
    def suggest(entry_id: str, body: SuggestionInput, request: Request, response: Response):
        with transaction(engine, settings, request, response) as (db, member):
            note(db, member, entry_id, body.message, body.change, "suggestion")

    @app.post(OWN + "/preview")
    def publication_preview(body: PreviewInput, request: Request, response: Response) -> PublicationPreview:
        with transaction(engine, settings, request, response, edit=True) as (db, member), workspaces.tenant_scope(db, member.workspace_id):
            view, token, _, _ = _source(db, member, body)
            return PublicationPreview(**view.model_dump(), preview_id=token)

    @app.post(OWN, status_code=201)
    def publish(body: PublishInput, request: Request, response: Response) -> PublicationReceipt:
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            details = body.model_dump(include=set(Description.model_fields))
            existing = db.scalar(select(Publication).where(
                Publication.member_id == member.id, Publication.layout_id == body.layout_id,
                Publication.revision == body.revision))
            if existing:
                if existing.details == details and existing.preview_id == body.preview_id:
                    return PublicationReceipt(id=existing.id)
                raise HTTPException(409, "이미 공개한 버전입니다. 내 공개 배치에서 관리하세요.")
            with workspaces.tenant_scope(db, member.workspace_id):
                view, token, _, _ = _source(db, member, body)
                if token != body.preview_id:
                    raise HTTPException(409, "공개할 내용이 달라졌습니다. 미리보기를 다시 확인하세요.")
            key = str(uuid4())
            db.add(Publication(id=key, member_id=member.id, layout_id=body.layout_id, revision=body.revision,
                               details=details, preview_id=token, snapshot=view.model_dump(mode="json")))
            return PublicationReceipt(id=key)

    @app.get(OWN)
    def my_publications(request: Request, response: Response) -> list[MyPublication]:
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            rows = db.scalars(select(Publication).where(Publication.member_id == member.id)
                              .order_by(Publication.created_at.desc())).all()
            pending = {r.id: [] for r in rows}
            if pending:
                for n in db.scalars(select(CollectionNote).where(
                    CollectionNote.entry_id.in_(pending.keys()), CollectionNote.decision.is_(None)
                ).order_by(CollectionNote.created_at.desc())):
                    pending[n.entry_id].append(CommunityNote(id=n.id, kind=n.kind, message=n.message,
                                                            change=n.change, created_at=n.created_at))
            return [MyPublication(id=r.id, layout_id=r.layout_id, revision=r.revision, **r.details,
                                  tier=r.snapshot["tier"], notes=pending[r.id]) for r in rows]

    @app.patch(OWN + "/{entry_id}", status_code=204)
    def correct_location(entry_id: str, body: PublicLocation, request: Request, response: Response):
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            row = _entry(db, entry_id, member)
            details = {**row.details, **body.model_dump()}
            if place_identity(description(row.id, details)) != place_identity(description(row.id, row.details)):
                release_publication(db, row.id)
            row.details = details

    @app.delete(OWN + "/{entry_id}", status_code=204)
    def withdraw(entry_id: str, request: Request, response: Response):
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            row = _entry(db, entry_id, member)
            release_publication(db, row.id)
            db.delete(row)

    @app.post(OWN + "/{entry_id}/notes/{note_id}/{decision}")
    def review_note(entry_id: str, note_id: UUID, decision: Literal["accept", "reject"],
                    request: Request, response: Response) -> DecisionOut:
        with transaction(engine, settings, request, response, edit=True) as (db, member):
            row = _entry(db, entry_id, member)
            note = db.scalar(select(CollectionNote).where(
                CollectionNote.entry_id == entry_id, CollectionNote.id == note_id).with_for_update())
            if not note:
                raise HTTPException(404, "이 배치에서 받은 의견을 찾을 수 없습니다.")
            if note.decision and note.decision != decision:
                raise HTTPException(409, "이미 처리한 의견입니다.")
            if not note.decision and decision == "accept" and note.change:
                ref = PreviewInput(layout_id=row.layout_id, revision=row.revision)
                with workspaces.tenant_scope(db, member.workspace_id):
                    _, token, lookup, venue_id = _source(db, member, ref)
                    change = note.change
                    if token != row.preview_id or change["object_id"] not in lookup:
                        raise HTTPException(409, "원본이 변경되어 이 제안을 적용할 수 없습니다.")
                    edit = Change.model_validate({**change, "object_id": lookup[change["object_id"]]})
                    revision = commit_layout(db, venue_id, row.layout_id, row.revision, [edit],
                                             actor=Actor(kind="user", id="collection"))
                note.result_revision = revision
            note.decision = decision
            return DecisionOut(revision=note.result_revision)
