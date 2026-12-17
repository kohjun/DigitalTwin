"""Browser-managed, single-project grants for the external layout tools."""

import secrets
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from . import workspaces
from .models import Venue
from .settings import Settings
from .workspace_models import ExternalGrant, Membership

ACCESS = "/v1/studio/external-access"
LIFETIME = timedelta(days=7)


class ExternalAccessCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    venue_id: uuid.UUID
    name: str = Field(min_length=1, max_length=80)


class ExternalAccessBrief(BaseModel):
    id: uuid.UUID
    venue_id: uuid.UUID
    name: str
    expires_at: datetime
    workspace_id: uuid.UUID


class ExternalAccessIssued(ExternalAccessBrief):
    token: str


def _editor(member: Membership) -> Membership:
    if member.role not in {"owner", "editor"}:
        raise HTTPException(403, "외부 연결에는 프로젝트 편집 권한이 필요합니다.")
    return member


def _signed_in(db: Session, request: Request, settings: Settings) -> Membership:
    workspaces.check_origin(request, settings)
    account = workspaces.session_row(db, request)
    if account is None:
        raise HTTPException(401, "워크스페이스에 로그인하세요.")
    workspaces.check_active_workspace(request, account.workspace_id)
    member = db.scalar(select(Membership).where(
        Membership.account_id == account.account_id, Membership.workspace_id == account.workspace_id,
    ).with_for_update(read=True))
    if member is None:
        raise HTTPException(403, "이 워크스페이스에 접근할 수 없습니다.")
    return _editor(member)


def own_grant(db: Session, request: Request, settings: Settings,
              grant_id: uuid.UUID) -> tuple[ExternalGrant, Membership]:
    """Approval and revocation require the issuer's current browser session."""
    member = _signed_in(db, request, settings)
    grant = db.scalar(select(ExternalGrant).where(
        ExternalGrant.id == grant_id, ExternalGrant.membership_id == member.id,
    ).with_for_update())
    if grant is None or grant.expires_at <= datetime.now(UTC):
        raise HTTPException(404, "사용 중인 외부 연결을 찾을 수 없습니다.")
    return grant, member


def authorize(db: Session, request: Request) -> tuple[ExternalGrant, Membership]:
    """Never fall back to browser cookies or local access on the external API."""
    invalid = HTTPException(401, "유효한 외부 연결 키가 필요합니다.", headers={"WWW-Authenticate": "Bearer"})
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token.startswith("dfl_") or len(token) > 128:
        raise invalid
    digest = workspaces.digest(token)
    # Match the lock order used by revocation and membership removal. Check the
    # grant again after acquiring the membership lock in case it was revoked.
    member = db.scalar(select(Membership).where(Membership.id == select(ExternalGrant.membership_id).where(
        ExternalGrant.digest == digest,
    ).scalar_subquery()).with_for_update(read=True))
    if member is None:
        raise invalid
    if request.headers.get("X-Workspace-Id") != str(member.workspace_id):
        raise HTTPException(403, "외부 연결에 지정한 워크스페이스를 확인하세요.")
    grant = db.scalar(select(ExternalGrant).where(
        ExternalGrant.digest == digest, ExternalGrant.membership_id == member.id,
    ).with_for_update())
    if grant is None or grant.expires_at <= datetime.now(UTC):
        raise invalid
    return grant, _editor(member)


def _brief(grant: ExternalGrant, member: Membership) -> ExternalAccessBrief:
    return ExternalAccessBrief(id=grant.id, venue_id=grant.venue_id, name=grant.name,
                               expires_at=grant.expires_at.astimezone(UTC), workspace_id=member.workspace_id)


def register(app: FastAPI, engine: Engine, settings: Settings) -> None:
    @app.post(ACCESS, status_code=201)
    def issue_external_access(body: ExternalAccessCreate, request: Request, response: Response) -> ExternalAccessIssued:
        response.headers["Cache-Control"] = "no-store"
        with Session(engine) as db, db.begin():
            member = _signed_in(db, request, settings)
            tenant = {"schema_translate_map": {None: workspaces.schema_name(member.workspace_id)}}
            venue_id = db.scalar(select(Venue.id).where(Venue.id == body.venue_id).with_for_update(read=True),
                                 execution_options=tenant)
            if venue_id is None:
                raise HTTPException(404, "이 팀의 프로젝트를 찾을 수 없습니다.")
            token = "dfl_" + secrets.token_urlsafe(32)
            now = datetime.now(UTC)
            grant = ExternalGrant(id=uuid.uuid4(), membership_id=member.id, venue_id=venue_id, name=body.name,
                                  digest=workspaces.digest(token), created_at=now, expires_at=now + LIFETIME)
            db.add(grant)
            return ExternalAccessIssued(**_brief(grant, member).model_dump(), token=token)

    @app.get(ACCESS)
    def list_external_access(request: Request, response: Response) -> list[ExternalAccessBrief]:
        response.headers["Cache-Control"] = "no-store"
        with Session(engine) as db:
            member = _signed_in(db, request, settings)
            grants = db.scalars(select(ExternalGrant).where(
                ExternalGrant.membership_id == member.id, ExternalGrant.expires_at > datetime.now(UTC),
            ).order_by(ExternalGrant.created_at.desc()))
            return [_brief(grant, member) for grant in grants]

    @app.delete(ACCESS + "/{grant_id}", status_code=204)
    def revoke_external_access(grant_id: uuid.UUID, request: Request, response: Response):
        response.headers["Cache-Control"] = "no-store"
        with Session(engine) as db, db.begin():
            grant, _ = own_grant(db, request, settings, grant_id)
            db.delete(grant)
