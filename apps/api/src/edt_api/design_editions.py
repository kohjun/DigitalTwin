"""Versioned final designs, immutable after issue. Review links only pin one issue."""

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from edt_domain.layout_report import validate_layout
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from .edition_glb import MAX_MODEL_BYTES, validate_edition_glb
from .edition_reports import CustomerScene, EditionReport, check_report, customer_preview
from .models import DesignEdition, EditionFeedback, Venue
from .place_connections import read_connections, whitebox_url
from .place_conversations import ConversationChoice, _project, _verified_final
from .place_reconstruction import Reconstructions, Snapshot
from .places import PlacePreview
from .shared_designs import NO_CACHE
from .workspace_models import EditionLink
from .workspaces import check_origin, digest, tenant_scope

_PATH = "/v1/studio/place-conversations/{venue_id}/editions"
_PUBLIC = "/v1/edition-reviews/{token}"
_GONE = "검토 링크가 만료되었거나 철회되었습니다."
_MISSING = "해당 프로젝트의 발행본을 찾을 수 없습니다."
_REPORT_LIMIT = 16 * 1024 * 1024
_UPLOAD_LIMIT = _REPORT_LIMIT + MAX_MODEL_BYTES + 64 * 1024
_INVALID_FORM = "발행할 사양서와 3D 원본 파일을 함께 보내 주세요."
_MODEL_MIME = "model/gltf-binary"
_ARCHIVE_FORM = {
    "requestBody": {"required": True, "content": {"multipart/form-data": {"schema": {
        "type": "object", "required": ["body", "model"], "properties": {
            "body": {"type": "string", "contentMediaType": "application/json",
                     "contentSchema": {"$ref": "#/components/schemas/IssueEdition"}},
            "model": {"type": "string", "format": "binary", "contentMediaType": _MODEL_MIME},
        },
    }}}},
}


async def _parts(request: Request) -> tuple[str, bytes]:
    # The report includes JPEGs and may exceed the form parser's 1 MiB text
    # limit. Bound both the streamed envelope (even chunked) and the GLB file.
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "multipart/form-data":
        raise HTTPException(415, _INVALID_FORM)

    async def bounded():
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > _UPLOAD_LIMIT:
                raise HTTPException(413, "발행할 사양서와 3D 원본 파일이 너무 큽니다.")
            yield chunk

    parser = MultiPartParser(request.headers, bounded(), max_fields=1, max_files=1, max_part_size=_REPORT_LIMIT)
    try:
        form = await parser.parse()
    except MultiPartException as exc:
        raise HTTPException(422, _INVALID_FORM) from exc
    try:
        report, model = form.get("body"), form.get("model")
        if not isinstance(report, str) or not isinstance(model, UploadFile):
            raise HTTPException(422, _INVALID_FORM)
        if not model.size:
            raise HTTPException(422, _INVALID_FORM)
        if model.size > MAX_MODEL_BYTES:
            raise HTTPException(413, "발행할 3D 원본은 60 MiB 이하여야 합니다.")
        return report, await model.read()
    finally:
        await form.close()


class IssueEdition(EditionReport):
    request_id: uuid.UUID
    expected_version: int = Field(gt=0)
    choice_key: uuid.UUID
    revision: int = Field(ge=0)


class EditionIdentity(BaseModel):
    number: int
    issued_at: datetime

    @field_validator("issued_at")
    @classmethod
    def utc_timestamp(cls, value: datetime) -> datetime:
        # PostgreSQL can return a session-local offset on subsequent reads.
        return value.astimezone(UTC)


class EditionSummary(EditionIdentity):
    title: str
    choice_key: uuid.UUID
    revision: int
    status: Literal["issued", "approved", "changes"]


class IssueLink(BaseModel):
    model_config = ConfigDict(extra="forbid")
    days: int = Field(strict=True, ge=1, le=30)
    allow_review: bool = Field(strict=True, default=False)


class EditionShare(BaseModel):
    id: uuid.UUID
    expires_at: datetime
    allow_review: bool


class NewEditionShare(EditionShare):
    token: str


class EditionComment(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    author: str = Field(min_length=1, max_length=80, pattern=r"^[^\x00-\x1f\x7f]+$")
    decision: Literal["comment", "changes", "approved"]
    note: str = Field(max_length=1200, pattern=r"^[^\x00]*$")
    floor: int | None = Field(default=None, strict=True, ge=0)
    room: int | None = Field(default=None, strict=True, ge=0)
    item: int | None = Field(default=None, strict=True, ge=0)

    @model_validator(mode="after")
    def check_comment(self):
        if self.decision != "approved" and not self.note:
            raise ValueError("검토 내용을 입력하세요.")
        if (self.room is not None and self.floor is None) or (self.item is not None and self.room is None):
            raise ValueError("검토할 층과 공간을 선택하세요.")
        return self


class EditionReview(EditionComment):
    created_at: datetime


class EditionArchive(BaseModel):
    format: Literal["glb-v1"]
    sha256: str
    size: int


class EditionDetail(EditionReport, EditionSummary):
    archive: EditionArchive | None
    choice: ConversationChoice
    reviews: list[EditionReview]
    links: list[EditionShare]


class EditionPublicView(EditionReport, EditionIdentity):
    archived: bool
    allow_review: bool
    scene: list[CustomerScene]


def _find(db: Session, venue_id: uuid.UUID, number: int) -> DesignEdition:
    row = db.scalar(select(DesignEdition).where(DesignEdition.venue_id == venue_id, DesignEdition.number == number))
    if not row:
        raise HTTPException(404, _MISSING)
    return row


def _issue(db: Session, venue_id: uuid.UUID, body: IssueEdition, model: bytes | None) -> DesignEdition:
    payload = body.model_dump_json().encode()
    if len(payload) > _REPORT_LIMIT:
        raise HTTPException(413, "발행할 사양서가 너무 큽니다. 층별 이미지 크기를 확인하세요.")
    fingerprint = hashlib.sha256(payload).hexdigest()
    model_sha256 = hashlib.sha256(model).hexdigest() if model is not None else None
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
               {"key": f"issue/{db.info.get('workspace_id')}/{body.request_id}"})
    old = db.scalar(select(DesignEdition).where(DesignEdition.request_id == body.request_id))
    if old:
        if old.venue_id != venue_id or old.payload_digest != fingerprint or old.model_sha256 != model_sha256:
            raise HTTPException(409, "이 요청 번호는 다른 발행 작업에 사용되었습니다.")
        return old
    if model is None:
        raise HTTPException(422, "3D 원본이 필요합니다. 화면을 새로고침한 뒤 다시 발행하세요.")
    validate_edition_glb(model, len(body.floors), archive=True)

    # Same venue -> version -> layout lock order as the editor. A single
    # conversation version covers every attached floor and outdoor area.
    project = _project(db, venue_id, writing=True)
    head = project.heads.get(body.choice_key)
    if (not head or not project.conversation or body.expected_version != project.number
            or body.revision != head.layout.head_number):
        raise HTTPException(409, "발행 전에 프로젝트가 변경되었습니다. 최신 시안을 다시 확인하세요.")
    ref = next(r for r in project.conversation.choices if r["key"] == str(body.choice_key))
    if not _verified_final(ref, body.revision):
        raise HTTPException(409, "발행할 시안을 최종 선택하고 프로젝트를 다시 저장하세요.")
    snapshot = head.snapshot.model_copy(update={"doc": head.snapshot.doc.without_video_links()})
    scene = {"snapshot": snapshot.model_dump(mode="json"), "connections": ref.get("connections"),
             "layout_id": str(head.layout.id), "name": head.layout.name}
    check_report(scene, body)
    # Keep the lightweight structural shells used only by the editable copy.
    # Reading a published model must not re-run a newer geometry generator.
    upper = (scene["connections"] or {}).get("levels", [])
    scene["whiteboxes"] = [whitebox_url(snapshot)] + [
        whitebox_url(Snapshot.model_validate(level["snapshot"])) for level in upper
    ]
    last = db.scalar(select(func.max(DesignEdition.number)).where(DesignEdition.venue_id == venue_id))
    row = DesignEdition(venue_id=venue_id, number=(last or 0) + 1, request_id=body.request_id,
                        payload_digest=fingerprint, title=body.title, scene=scene,
                        model_format="glb-v1", model_data=model, model_size=len(model), model_sha256=model_sha256,
                        revision=body.revision, choice_key=body.choice_key,
                        report=body.model_dump(mode="json", include={"images", "note", "estimated", "floors"}))
    db.add(row)
    db.flush()
    return row


def _detail(db: Session, store: Reconstructions, row: DesignEdition, engine) -> EditionDetail:
    workspace_id = db.info.get("workspace_id")
    shot = Snapshot.model_validate(row.scene["snapshot"])
    handle = store._remember(shot, workspace_id=workspace_id)
    whiteboxes = row.scene.get("whiteboxes")
    preview = PlacePreview(place=shot.place, reconstruction_id=handle, evidence=shot.evidence,
                           floor=shot.geometry.floors[0], doc=shot.doc, report=validate_layout(shot.geometry, shot.doc),
                           glb_url=whiteboxes[0] if whiteboxes else whitebox_url(shot))
    linked = row.scene.get("connections")
    choice = ConversationChoice(key=row.choice_key, title=row.scene["name"], layout_id=row.scene["layout_id"],
                                revision=row.revision, preview=preview, design_final=True,
                                connections=read_connections(linked, store, workspace_id, with_previews=True,
                                                             preview_urls=whiteboxes[1:] if whiteboxes else None)
                                if linked else None)
    feedback = db.scalars(select(EditionFeedback).where(EditionFeedback.edition_id == row.id)
                          .order_by(EditionFeedback.created_at.desc(), EditionFeedback.id.desc()))
    reviews = [EditionReview(created_at=r.created_at, decision=r.decision, **r.content) for r in feedback]
    status = next((r.decision for r in reviews if r.decision != "comment"), "issued")
    links = []
    if workspace_id:
        with Session(engine) as registry:
            active = registry.scalars(select(EditionLink).where(EditionLink.workspace_id == workspace_id,
                                      EditionLink.edition_id == row.id, EditionLink.expires_at > datetime.now(UTC))
                                      .order_by(EditionLink.expires_at.desc()))
            links = [EditionShare.model_validate(r, from_attributes=True) for r in active]
    archive = (EditionArchive(format=row.model_format, sha256=row.model_sha256, size=row.model_size)
               if row.model_format else None)
    return EditionDetail(number=row.number, issued_at=row.created_at, title=row.title, choice_key=row.choice_key,
                         archive=archive,
                         revision=row.revision, status=status, **row.report, choice=choice, reviews=reviews, links=links)


def _active(registry: Session, token: str, *, lock: bool = False) -> EditionLink:
    query = select(EditionLink).where(EditionLink.digest == digest(token))
    link = registry.scalar(query.with_for_update() if lock else query)
    if not link or link.expires_at <= datetime.now(UTC):
        raise HTTPException(404, _GONE, headers=NO_CACHE)
    return link


def _workspace(db: Session) -> uuid.UUID:
    if not (workspace := db.info.get("workspace_id")):
        raise HTTPException(401, "워크스페이스에 로그인한 뒤 공유하세요.")
    return workspace


def register_editions(app: FastAPI, db_dependency, store: Reconstructions):
    @app.get(_PATH)
    def list_editions(venue_id: uuid.UUID, response: Response, db: db_dependency) -> list[EditionSummary]:
        response.headers.update(NO_CACHE)
        if not db.get(Venue, venue_id):
            raise HTTPException(404, _MISSING)
        latest = select(EditionFeedback.decision).where(
            EditionFeedback.edition_id == DesignEdition.id, EditionFeedback.decision != "comment"
        ).order_by(EditionFeedback.created_at.desc(), EditionFeedback.id.desc()).limit(1).scalar_subquery()
        rows = db.execute(select(DesignEdition.number, DesignEdition.title, DesignEdition.created_at.label("issued_at"),
                                 DesignEdition.choice_key, DesignEdition.revision,
                                 func.coalesce(latest, "issued").label("status"))
                          .where(DesignEdition.venue_id == venue_id).order_by(DesignEdition.number.desc()))
        return [EditionSummary.model_validate(r, from_attributes=True) for r in rows]

    @app.post(_PATH, deprecated=True)
    def issue_edition(venue_id: uuid.UUID, body: IssueEdition, response: Response, db: db_dependency) -> EditionDetail:
        """Only recover receipts for old requests. All new issues must include a model."""
        response.headers.update(NO_CACHE)
        return _detail(db, store, _issue(db, venue_id, body, None), app.state.engine)

    @app.post(_PATH + "/archive", openapi_extra=_ARCHIVE_FORM)
    def archive_edition(venue_id: uuid.UUID, response: Response, db: db_dependency,
                        parts: Annotated[tuple[str, bytes], Depends(_parts)]) -> EditionDetail:
        response.headers.update(NO_CACHE)
        report, model = parts
        try:
            body = IssueEdition.model_validate_json(report)
        except ValidationError as exc:
            raise HTTPException(422, "발행할 사양서 형식을 확인하세요.") from exc
        result = _detail(db, store, _issue(db, venue_id, body, model), app.state.engine)
        db.commit()
        return result

    @app.get(_PATH + "/{number}")
    def read_edition(venue_id: uuid.UUID, number: int, response: Response, db: db_dependency) -> EditionDetail:
        response.headers.update(NO_CACHE)
        return _detail(db, store, _find(db, venue_id, number), app.state.engine)

    @app.get(_PATH + "/{number}/model", response_class=Response, responses={
        200: {"content": {_MODEL_MIME: {"schema": {"type": "string", "format": "binary"}}}},
    })
    def read_edition_model(venue_id: uuid.UUID, number: int, db: db_dependency) -> Response:
        row = db.execute(select(DesignEdition.model_sha256, DesignEdition.model_size, DesignEdition.model_data)
                         .where(DesignEdition.venue_id == venue_id, DesignEdition.number == number)).one_or_none()
        if not row or row.model_data is None:
            raise HTTPException(404, "저장된 3D 원본을 찾을 수 없습니다.", headers=NO_CACHE)
        if len(row.model_data) != row.model_size or hashlib.sha256(row.model_data).hexdigest() != row.model_sha256:
            raise HTTPException(500, "3D 원본 파일이 손상되었습니다. 관리자에게 문의하세요.", headers=NO_CACHE)
        return Response(row.model_data, media_type=_MODEL_MIME, headers={
            **NO_CACHE, "X-Content-SHA256": row.model_sha256, "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'attachment; filename="design-v{number}.glb"',
        })

    @app.post(_PATH + "/{number}/links", status_code=201)
    def share_edition(venue_id: uuid.UUID, number: int, body: IssueLink, response: Response,
                      db: db_dependency) -> NewEditionShare:
        response.headers.update(NO_CACHE)
        workspace = _workspace(db)
        edition = _find(db, venue_id, number)
        token = secrets.token_urlsafe(32)
        with Session(app.state.engine) as registry, registry.begin():
            link = EditionLink(workspace_id=workspace, edition_id=edition.id, digest=digest(token),
                               expires_at=datetime.now(UTC) + timedelta(days=body.days),
                               allow_review=body.allow_review)
            registry.add(link)
            registry.flush()
            return NewEditionShare(id=link.id, expires_at=link.expires_at, allow_review=link.allow_review, token=token)

    @app.delete(_PATH + "/{number}/links/{link_id}", status_code=204)
    def revoke_edition_link(venue_id: uuid.UUID, number: int, link_id: uuid.UUID, db: db_dependency):
        workspace = _workspace(db)
        edition = _find(db, venue_id, number)
        with Session(app.state.engine) as registry, registry.begin():
            link = registry.get(EditionLink, link_id, with_for_update=True)
            if not link or link.workspace_id != workspace or link.edition_id != edition.id:
                raise HTTPException(404, _GONE)
            registry.delete(link)

    @app.get(_PUBLIC)
    def view_design_edition(token: str, response: Response) -> EditionPublicView:
        response.headers.update(NO_CACHE)
        with Session(app.state.engine) as registry:
            link = _active(registry, token)
            with tenant_scope(registry, link.workspace_id):
                row = registry.get(DesignEdition, link.edition_id)
                if not row:
                    raise HTTPException(404, _GONE)
                report = EditionReport(title=row.title, **row.report)
                scene = customer_preview(row.scene, report)
                return EditionPublicView(**report.model_dump(), number=row.number, issued_at=row.created_at,
                                         archived=row.model_format is not None,
                                         allow_review=link.allow_review, scene=scene)

    @app.post(_PUBLIC)
    def review_design_edition(token: str, body: EditionComment, request: Request, response: Response) -> dict[str, bool]:
        check_origin(request, app.state.settings)
        response.headers.update(NO_CACHE)
        with Session(app.state.engine) as registry, registry.begin():
            link = _active(registry, token, lock=True)
            if not link.allow_review:
                raise HTTPException(403, "이 링크는 열람 전용입니다.")
            with tenant_scope(registry, link.workspace_id):
                row = registry.get(DesignEdition, link.edition_id, with_for_update=True)
                if not row:
                    raise HTTPException(404, _GONE)
                target = row.report
                for field, index in (("floors", body.floor), ("rooms", body.room), ("items", body.item)):
                    if index is None:
                        break
                    if index >= len(target[field]):
                        raise HTTPException(422, "이 발행본에 없는 검토 대상입니다.")
                    target = target[field][index]
                content = body.model_dump(mode="json", exclude={"decision"})
                previous = registry.scalars(select(EditionFeedback).where(EditionFeedback.edition_id == row.id)
                                             .order_by(EditionFeedback.created_at.desc(), EditionFeedback.id.desc())
                                             .limit(101)).all()
                if (previous and previous[0].link_id == link.id and previous[0].decision == body.decision
                        and previous[0].content == content):
                    return {"ok": True}
                if len(previous) >= 100:
                    raise HTTPException(429, "이 발행본의 검토 기록 한도에 도달했습니다.")
                registry.add(EditionFeedback(edition_id=row.id, link_id=link.id,
                                             decision=body.decision, content=content))
                return {"ok": True}
