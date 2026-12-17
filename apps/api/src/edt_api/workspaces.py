"""Organization accounts, membership and scoped database sessions."""

import hashlib
import hmac
import re
import secrets
import uuid
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import Engine, delete, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.schema import CreateSchema

from . import account_mail, billing_routes
from .models import Base, ProjectTourPath
from .settings import Settings
from .simulation_usage import RunBudgetChange
from .storage_usage import BudgetChange
from .workspace_models import (
    Account,
    ExternalGrant,
    Invitation,
    LoginSession,
    Membership,
    PasswordFailure,
    Workspace,
)

COOKIE = "groundplan_session"
SESSION_SECONDS = 7 * 24 * 3600
PASSWORD_LIMIT = 6
PASSWORD_COOLDOWN = timedelta(minutes=1)


def schema_name(workspace_id: uuid.UUID) -> str:
    return "gp_" + workspace_id.hex


def scoped_engine(engine: Engine, workspace_id: uuid.UUID):
    return engine.execution_options(schema_translate_map={None: schema_name(workspace_id)})


@contextmanager
def tenant_scope(db: Session, workspace_id: uuid.UUID):
    """Keep a registry operation and one workspace edit in the same transaction."""
    db.flush()
    connection = db.connection()
    previous = connection.get_execution_options().get("schema_translate_map")
    previous_info = db.info.get("workspace_id")
    connection.execution_options(schema_translate_map={None: schema_name(workspace_id)})
    db.info["workspace_id"] = workspace_id
    try:
        yield
        db.flush()
    finally:
        connection.execution_options(schema_translate_map=previous)
        db.info["workspace_id"] = previous_info


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def password_hash(password: str, salt: str) -> str:
    key = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2**15, r=8, p=2, maxmem=64 * 1024**2)
    return salt + "." + key.hex()


def matches_password(account: Account | None, password: str) -> bool:
    stored = account.password_hash if account else None
    salt = stored.partition(".")[0] if stored else "0" * 32
    candidate = password_hash(password, salt)
    return stored is not None and hmac.compare_digest(stored, candidate)


def check_password(db: Session, owner: Account | None, email: str, password: str) -> bool:
    # Serialize the first failure even for unknown addresses. Keep the same
    # response and cooldown regardless of whether the email exists.
    key = digest(email)
    db.execute(text("SELECT pg_advisory_xact_lock(719255103, hashtext(:key))"), {"key": key})
    now = datetime.now(UTC)
    db.execute(delete(PasswordFailure).where(PasswordFailure.last_failed <= now - PASSWORD_COOLDOWN))
    record = db.get(PasswordFailure, key, with_for_update=True)
    if record and record.failures >= PASSWORD_LIMIT:
        seconds = max(1, int((record.last_failed + PASSWORD_COOLDOWN - now).total_seconds()) + 1)
        raise HTTPException(429, f"비밀번호 확인 횟수를 초과했습니다. {seconds}초 후 다시 시도하세요.",
                            headers={"Retry-After": str(seconds)})
    if matches_password(owner, password):
        if record:
            db.delete(record)
        return True
    if record is None:
        record = PasswordFailure(recipient=key, failures=0)
        db.add(record)
    record.failures += 1
    record.last_failed = datetime.now(UTC)
    db.commit()
    return False


def replace_recovery_code(account: Account) -> str:
    code = secrets.token_hex(16)
    account.recovery_code_digest = digest(code)
    return "-".join(code[i:i + 4].upper() for i in range(0, len(code), 4))


def provision(db: Session, account_id: uuid.UUID | None, name: str, *, workspace_id: uuid.UUID | None = None) -> Workspace:
    # Register the same tenant tables as Alembic even outside the FastAPI process.
    from . import agent_models, event_models, field_models, sim_models  # noqa: F401

    db.execute(text("SELECT pg_advisory_xact_lock_shared(719255101)"))
    workspace = Workspace(id=workspace_id or uuid.uuid4(), name=name)
    db.add(workspace)
    db.flush()
    if account_id is not None:
        db.add(Membership(workspace_id=workspace.id, account_id=account_id, role="owner"))
    schema = schema_name(workspace.id)
    connection = db.connection()
    connection.execute(CreateSchema(schema))
    # Use the same transaction for account, schema, project tables and migration stamp.
    prior_map = connection.get_execution_options().get("schema_translate_map")
    connection.execution_options(schema_translate_map={None: schema})
    try:
        Base.metadata.create_all(connection, checkfirst=False)
    finally:
        connection.execution_options(schema_translate_map=prior_map)
    connection.execute(text(f'CREATE TABLE "{schema}".alembic_version (version_num varchar(32) PRIMARY KEY)'))
    connection.execute(text(f'INSERT INTO "{schema}".alembic_version SELECT version_num FROM public.alembic_version'))
    return workspace


class AccountEmail(BaseModel):
    email: str = Field(min_length=3, max_length=254)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        value = value.strip().casefold()
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
            raise ValueError("이메일 주소를 확인하세요")
        return value


class Credentials(AccountEmail):
    password: str = Field(min_length=1, max_length=256)
    invite_token: str = Field(default="", max_length=128)


class Registration(Credentials):
    password: str = Field(min_length=12, max_length=256)
    workspace_name: str = Field(default="", max_length=100)
    issue_recovery_code: bool = False
    email_code: str = Field(default="", max_length=16)


class MailRequest(AccountEmail):
    purpose: account_mail.Purpose
    invite_token: str = Field(default="", max_length=128)


class VerifyAddress(BaseModel):
    email_code: str = Field(min_length=1, max_length=16)


class ConfirmPassword(BaseModel):
    password: str = Field(min_length=1, max_length=256)


class ResetPassword(AccountEmail):
    recovery_code: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=12, max_length=256)
    method: Literal["recovery", "email"] = "recovery"


class IssuedRecoveryCode(BaseModel):
    recovery_code: str


class WorkspaceBrief(BaseModel):
    id: uuid.UUID
    name: str
    role: str


class Identity(BaseModel):
    mode: Literal["workspace", "local"]
    email: str | None = None
    active: uuid.UUID | None = None
    workspaces: list[WorkspaceBrief] = []
    has_recovery_code: bool = False
    mail_enabled: bool = False
    email_verified: bool = False
    private_beta: bool = False


class RegisteredIdentity(Identity):
    recovery_code: str | None = None


class TeamRole(BaseModel):
    role: Literal["editor", "viewer"]


class InviteRequest(TeamRole):
    role: Literal["editor", "viewer"] = "viewer"
    email: str | None = Field(default=None, max_length=254)


class InviteOut(BaseModel):
    id: str
    token: str
    expires_at: datetime


class PendingInvitation(TeamRole):
    id: str
    expires_at: datetime


class TeamMember(BaseModel):
    id: uuid.UUID
    email: str
    role: Literal["owner", "editor", "viewer"]


class AcceptInvitation(BaseModel):
    token: str = Field(min_length=32, max_length=128)


def beta_digest(token: str, email: str) -> str:
    return digest(f"private-beta-v1\0{email}\0{token}")


def beta_invitation(db: Session, email: str, token: str) -> Invitation:
    invitation = db.get(Invitation, beta_digest(token, email), with_for_update=True) if token else None
    if not invitation or invitation.expires_at <= datetime.now(UTC):
        raise HTTPException(403, "초대 링크와 초대받은 이메일을 확인하세요. 링크가 만료되면 새로 요청하세요.")
    if invitation.role == "owner" and db.scalar(select(Membership.id).where(
        Membership.workspace_id == invitation.workspace_id, Membership.role == "owner"
    )):
        raise HTTPException(409, "이미 소유자가 등록된 팀입니다.")
    return invitation


def join_invited_team(db: Session, account: Account, invitation: Invitation) -> uuid.UUID:
    team = invitation.workspace_id
    if db.scalar(select(Membership.id).where(Membership.workspace_id == team, Membership.account_id == account.id)):
        raise HTTPException(409, "이미 참여한 팀입니다. 초대 없이 로그인하세요.")
    db.add(Membership(account_id=account.id, workspace_id=team, role=invitation.role))
    db.delete(invitation)
    return team


def session_row(db: Session, request: Request) -> LoginSession | None:
    token = request.cookies.get(COOKIE)
    if not token:
        return None
    row = db.get(LoginSession, digest(token))
    return row if row and row.expires_at > datetime.now(UTC) else None


def membership(db: Session, session: LoginSession) -> Membership:
    result = db.scalar(select(Membership).where(Membership.account_id == session.account_id, Membership.workspace_id == session.workspace_id))
    if result is None:
        raise HTTPException(403, "이 워크스페이스에 접근할 수 없습니다")
    return result


def check_origin(request: Request, settings: Settings):
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return
    origin = request.headers.get("origin")
    if origin and origin not in settings.web_origins:
        raise HTTPException(403, "허용된 사이트에서 요청해 주세요")


def check_active_workspace(request: Request, workspace_id: uuid.UUID | None):
    # Cookies are shared across tabs. A tab's existing draft still belongs to its original team.
    expected = request.headers.get("X-Workspace-Id")
    active = str(workspace_id) if workspace_id else "local"
    if expected is not None and expected != active:
        raise HTTPException(409, "다른 탭에서 작업 팀이 바뀌었습니다. 새로고침한 뒤 팀을 확인하세요.")


def request_workspace(registry: Session, request: Request, settings: Settings, *,
                      read_only: bool = False, require_editor: bool = False) -> uuid.UUID | None:
    check_origin(request, settings)
    session = session_row(registry, request)
    if session is None:
        if settings.workspace_required or request.cookies.get(COOKIE):
            raise HTTPException(401, "워크스페이스에 로그인하세요")
        check_active_workspace(request, None)
        return None
    check_active_workspace(request, session.workspace_id)
    member = membership(registry, session)
    request.state.project_member_id = member.id
    request.state.can_edit_places = member.role != "viewer"
    if member.role == "viewer" and (require_editor or (not read_only and request.method not in {"GET", "HEAD", "OPTIONS"})):
        raise HTTPException(403, "이 작업에는 편집 권한이 필요합니다")
    return member.workspace_id


def register(app: FastAPI, engine: Engine, settings: Settings) -> None:
    def signed_in(db: Session, request: Request):
        check_origin(request, settings)
        row = session_row(db, request)
        if row is None:
            raise HTTPException(401, "로그인하세요")
        check_active_workspace(request, row.workspace_id)
        return row

    def identity(db: Session, row: LoginSession) -> Identity:
        items = db.execute(select(Workspace, Membership.role).join(Membership).where(Membership.account_id == row.account_id).order_by(Workspace.name))
        account = db.get(Account, row.account_id)
        return Identity(mode="workspace", email=account.email, active=row.workspace_id, private_beta=settings.private_beta,
                        mail_enabled=bool(settings.smtp_host), email_verified=account.email_verified,
                        has_recovery_code=account.recovery_code_digest is not None,
                        workspaces=[WorkspaceBrief(id=w.id, name=w.name, role=role) for w, role in items])

    def require_owner(db, request, workspace_id):
        row = signed_in(db, request)
        if row.workspace_id != workspace_id or membership(db, row).role != "owner":
            raise HTTPException(403, "현재 워크스페이스의 소유자 권한이 필요합니다")
        return row

    billing_routes.register(app, engine, settings, require_owner)

    def member_to_edit(db, workspace_id, member_id):
        member = db.scalar(select(Membership).where(Membership.workspace_id == workspace_id,
                                                    Membership.id == member_id).with_for_update())
        if member is None:
            raise HTTPException(404, "이 워크스페이스에서 팀원을 찾을 수 없습니다")
        if member.role == "owner":
            raise HTTPException(409, "소유자 계정은 팀원 권한 변경 대상에서 제외됩니다")
        return member

    @app.put("/v1/account/workspaces/{workspace_id}/upload-budget", status_code=204)
    def set_upload_budget(workspace_id: uuid.UUID, body: BudgetChange, request: Request):
        with Session(engine) as db:
            require_owner(db, request, workspace_id)
            team = db.get(Workspace, workspace_id, with_for_update=True)
            if team.upload_limit_bytes != body.previous_bytes and team.upload_limit_bytes != body.limit_bytes:
                raise HTTPException(409, "다른 곳에서 예산을 변경했습니다. 최신 사용량을 확인하세요")
            if settings.workspace_upload_limit_bytes is not None and body.limit_bytes is not None and body.limit_bytes > settings.workspace_upload_limit_bytes:
                raise HTTPException(422, "팀 예산은 서비스 업로드 한도 이하여야 합니다")
            team.upload_limit_bytes = body.limit_bytes
            db.commit()

    @app.put("/v1/account/workspaces/{workspace_id}/simulation-budget", status_code=204)
    def set_simulation_budget(workspace_id: uuid.UUID, body: RunBudgetChange, request: Request):
        with Session(engine) as db:
            require_owner(db, request, workspace_id)
            team = db.get(Workspace, workspace_id, with_for_update=True)
            if team.monthly_run_limit not in (body.previous_runs, body.limit_runs):
                raise HTTPException(409, "다른 곳에서 실행 한도를 변경했습니다. 사용량을 새로고침하세요.")
            ceiling = settings.workspace_monthly_run_limit
            if ceiling is not None and body.limit_runs is not None and body.limit_runs > ceiling:
                raise HTTPException(422, f"팀 한도는 서비스 한도 {ceiling}회 이하여야 합니다.")
            team.monthly_run_limit = body.limit_runs
            db.commit()

    @app.get("/v1/account/workspaces/{workspace_id}/members")
    def members(workspace_id: uuid.UUID, request: Request) -> list[TeamMember]:
        with Session(engine) as db:
            require_owner(db, request, workspace_id)
            rows = db.execute(select(Membership.id, Account.email, Membership.role).join(Account).where(
                Membership.workspace_id == workspace_id).order_by(Account.email))
            return [TeamMember(id=member_id, email=email, role=role) for member_id, email, role in rows]

    @app.patch("/v1/account/workspaces/{workspace_id}/members/{member_id}", status_code=204)
    def change_member_role(workspace_id: uuid.UUID, member_id: uuid.UUID, body: TeamRole, request: Request):
        with Session(engine) as db:
            require_owner(db, request, workspace_id)
            member_to_edit(db, workspace_id, member_id).role = body.role
            if body.role == "viewer":
                # Restoring edit access must not reactivate previously issued keys.
                db.execute(delete(ExternalGrant).where(ExternalGrant.membership_id == member_id))
                # Viewers cannot open the private studio to stop sharing a tour.
                with tenant_scope(db, workspace_id):
                    db.execute(update(ProjectTourPath).where(
                        ProjectTourPath.member_id == member_id, ProjectTourPath.shared,
                    ).values(shared=False, revision=ProjectTourPath.revision + 1))
            db.commit()

    @app.delete("/v1/account/workspaces/{workspace_id}/members/{member_id}", status_code=204)
    def remove_member(workspace_id: uuid.UUID, member_id: uuid.UUID, request: Request):
        with Session(engine) as db:
            require_owner(db, request, workspace_id)
            member = member_to_edit(db, workspace_id, member_id)
            db.execute(delete(LoginSession).where(LoginSession.workspace_id == workspace_id,
                                                 LoginSession.account_id == member.account_id))
            with tenant_scope(db, workspace_id):
                db.execute(delete(ProjectTourPath).where(ProjectTourPath.member_id == member_id))
            db.delete(member)
            db.commit()

    def issue(db: Session, response: Response, account_id: uuid.UUID, workspace_id: uuid.UUID) -> Identity:
        token = secrets.token_urlsafe(32)
        row = LoginSession(digest=digest(token), account_id=account_id, workspace_id=workspace_id,
                           expires_at=datetime.now(UTC) + timedelta(seconds=SESSION_SECONDS))
        db.add(row)
        result = identity(db, row)
        db.commit()
        response.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True, secure=settings.secure_cookie, samesite="lax", path="/")
        return result

    @app.get("/v1/beta/access", status_code=204, include_in_schema=False)
    def beta_access(request: Request, response: Response):
        response.headers["Cache-Control"] = "private, no-store"
        if not settings.private_beta:
            raise HTTPException(401, "비공개 베타가 활성화되지 않았습니다.")
        with Session(engine) as db:
            row = session_row(db, request)
            if row is None:
                raise HTTPException(401, "로그인이 필요합니다.")
            membership(db, row)

    @app.get("/v1/account")
    def account(request: Request, response: Response) -> Identity:
        response.headers["Cache-Control"] = "no-store"
        with Session(engine) as db:
            row = session_row(db, request)
            return identity(db, row) if row else Identity(
                mode="workspace" if settings.workspace_required else "local", mail_enabled=bool(settings.smtp_host),
                private_beta=settings.private_beta,
            )

    @app.post("/v1/account/email-code", status_code=204)
    def request_email_code(body: MailRequest, request: Request):
        check_origin(request, settings)
        if settings.private_beta and body.purpose == "signup":
            with Session(engine) as db:
                beta_invitation(db, body.email, body.invite_token)
        if body.purpose == "verify":
            with Session(engine) as db:
                row = signed_in(db, request)
                if db.get(Account, row.account_id).email != body.email:
                    raise HTTPException(403, "로그인한 이메일을 확인하세요.")
        account_mail.send_code(engine, settings, body.email, body.purpose)

    @app.post("/v1/account/verify-email")
    def verify_email(body: VerifyAddress, request: Request) -> Identity:
        with Session(engine) as db:
            row = signed_in(db, request)
            owner = db.get(Account, row.account_id, with_for_update=True)
            account_mail.consume_code(db, settings, owner.email, "verify", body.email_code, owner)
            owner.email_verified = True
            result = identity(db, row)
            db.commit()
            return result

    @app.post("/v1/account/register", status_code=201)
    def signup(body: Registration, request: Request, response: Response) -> RegisteredIdentity:
        check_origin(request, settings)
        name = body.workspace_name.strip()
        if not name and not settings.private_beta:
            raise HTTPException(422, "워크스페이스 이름을 입력하세요")
        with Session(engine) as db:
            invite = beta_invitation(db, body.email, body.invite_token) if settings.private_beta else None
            if settings.smtp_host:
                account_mail.consume_code(db, settings, body.email, "signup", body.email_code)
            owner = Account(email=body.email, password_hash=password_hash(body.password, secrets.token_hex(16)),
                            email_verified=bool(settings.smtp_host))
            code = replace_recovery_code(owner) if body.issue_recovery_code else None
            db.add(owner)
            try:
                db.flush()
            except IntegrityError as error:
                raise HTTPException(409, "이 이메일로 가입할 수 없습니다") from error
            team = join_invited_team(db, owner, invite) if invite else provision(db, owner.id, name).id
            response.headers["Cache-Control"] = "no-store"
            session = issue(db, response, owner.id, team)
            return RegisteredIdentity(**session.model_dump(), recovery_code=code)

    @app.post("/v1/account/login")
    def login(body: Credentials, request: Request, response: Response) -> Identity:
        check_origin(request, settings)
        with Session(engine) as db:
            # A password reset cannot finish between credential verification and session issuance.
            accepting = settings.private_beta and bool(body.invite_token)
            owner = db.scalar(select(Account).where(Account.email == body.email).with_for_update(read=not accepting))
            if not check_password(db, owner, body.email, body.password):
                raise HTTPException(401, "이메일 또는 비밀번호를 확인하세요")
            if accepting:
                invite = beta_invitation(db, body.email, body.invite_token)
                return issue(db, response, owner.id, join_invited_team(db, owner, invite))
            default = db.scalar(
                select(Membership).where(Membership.account_id == owner.id)
                .order_by((Membership.role == "owner").desc(), Membership.id)
                .limit(1).with_for_update(read=True)
            )
            if default is None:
                raise HTTPException(403, "접근할 수 있는 워크스페이스가 없습니다")
            return issue(db, response, owner.id, default.workspace_id)

    @app.post("/v1/account/recovery-code")
    def new_recovery_code(body: ConfirmPassword, request: Request, response: Response) -> IssuedRecoveryCode:
        with Session(engine) as db:
            session = signed_in(db, request)
            owner = db.get(Account, session.account_id, with_for_update=True)
            if db.get(LoginSession, session.digest, populate_existing=True) is None:
                raise HTTPException(401, "로그인하세요")
            if not check_password(db, owner, owner.email, body.password):
                raise HTTPException(403, "현재 비밀번호를 확인하세요")
            code = replace_recovery_code(owner)
            db.commit()
            response.headers["Cache-Control"] = "no-store"
            return IssuedRecoveryCode(recovery_code=code)

    @app.post("/v1/account/reset-password", status_code=204)
    def reset_password(body: ResetPassword, request: Request):
        check_origin(request, settings)
        code = re.sub(r"[\s-]", "", body.recovery_code).lower()
        with Session(engine) as db:
            if body.method == "email":
                owner = db.scalar(select(Account).where(Account.email == body.email).with_for_update())
                if not owner or not owner.email_verified:
                    raise HTTPException(400, account_mail.INVALID)
                account_mail.consume_code(db, settings, body.email, "reset", body.recovery_code, owner)
            else:
                owner = db.scalar(select(Account).where(Account.email == body.email,
                                                        Account.recovery_code_digest == digest(code)).with_for_update())
                if owner is None:
                    raise HTTPException(400, "이메일과 현재 복구 코드를 확인하세요")
            owner.password_hash = password_hash(body.new_password, secrets.token_hex(16))
            owner.recovery_code_digest = None
            db.execute(delete(PasswordFailure).where(PasswordFailure.recipient == digest(owner.email)))
            db.execute(delete(LoginSession).where(LoginSession.account_id == owner.id))
            db.commit()

    @app.post("/v1/account/logout", status_code=204)
    def logout(request: Request, response: Response):
        check_origin(request, settings)
        with Session(engine) as db:
            token = request.cookies.get(COOKIE)
            if token:
                db.execute(delete(LoginSession).where(LoginSession.digest == digest(token)))
                db.commit()
        response.delete_cookie(COOKIE, path="/", secure=settings.secure_cookie, httponly=True, samesite="lax")

    @app.post("/v1/account/workspaces/{workspace_id}/select")
    def select_workspace(workspace_id: uuid.UUID, request: Request) -> Identity:
        with Session(engine) as db:
            row = signed_in(db, request)
            # Match remove_member's lock order: membership first, then its sessions.
            target = db.scalar(select(Membership).where(
                Membership.account_id == row.account_id, Membership.workspace_id == workspace_id,
            ).with_for_update(read=True))
            if target is None:
                raise HTTPException(403, "이 워크스페이스에 접근할 수 없습니다")
            row = locked_session(db, request, row)
            row.workspace_id = workspace_id
            result = identity(db, row)
            db.commit()
            return result

    def locked_session(db: Session, request: Request, row: LoginSession) -> LoginSession:
        current = db.get(LoginSession, row.digest, with_for_update=True, populate_existing=True)
        if not current or current.expires_at <= datetime.now(UTC):
            raise HTTPException(401, "로그인하세요")
        check_active_workspace(request, current.workspace_id)
        return current

    @app.get("/v1/account/workspaces/{workspace_id}/invitations")
    def pending_invitations(workspace_id: uuid.UUID, request: Request, response: Response) -> list[PendingInvitation]:
        response.headers["Cache-Control"] = "no-store"
        with Session(engine) as db:
            require_owner(db, request, workspace_id)
            rows = db.scalars(select(Invitation).where(
                Invitation.workspace_id == workspace_id, Invitation.expires_at > datetime.now(UTC),
            ).order_by(Invitation.expires_at.desc()))
            return [PendingInvitation(id=r.digest, role=r.role, expires_at=r.expires_at.astimezone(UTC)) for r in rows]

    @app.delete("/v1/account/workspaces/{workspace_id}/invitations/{invitation_id}", status_code=204)
    def revoke_invitation(workspace_id: uuid.UUID, invitation_id: str, request: Request):
        with Session(engine) as db:
            require_owner(db, request, workspace_id)
            removed = db.scalar(delete(Invitation).where(
                Invitation.workspace_id == workspace_id, Invitation.digest == invitation_id,
            ).returning(Invitation.digest))
            if removed is None:
                raise HTTPException(404, "이미 사용했거나 취소된 초대입니다. 팀원을 확인하세요.")
            db.commit()

    @app.post("/v1/account/invitations", status_code=201)
    def invite(body: InviteRequest, request: Request, response: Response) -> InviteOut:
        response.headers["Cache-Control"] = "no-store"
        with Session(engine) as db:
            row = signed_in(db, request)
            if membership(db, row).role != "owner":
                raise HTTPException(403, "소유자만 초대할 수 있습니다")
            token = secrets.token_urlsafe(32)
            if settings.private_beta:
                try:
                    email = AccountEmail(email=body.email or "").email
                except ValueError:
                    raise HTTPException(422, "초대할 이메일 주소를 입력하세요.") from None
                if db.scalar(select(Account.id).join(Membership).where(
                        Account.email == email, Membership.workspace_id == row.workspace_id)):
                    raise HTTPException(422, "이미 팀에 참여한 이메일입니다.")
                invitation_id = beta_digest(token, email)
            else:
                invitation_id = digest(token)
            expires = datetime.now(UTC) + timedelta(days=2)
            db.add(Invitation(digest=invitation_id, workspace_id=row.workspace_id, role=body.role, expires_at=expires))
            db.commit()
            return InviteOut(id=invitation_id, token=token, expires_at=expires)

    @app.post("/v1/account/invitations/accept")
    def accept(body: AcceptInvitation, request: Request) -> Identity:
        with Session(engine) as db:
            row = signed_in(db, request)
            # Two different links can be accepted concurrently by the same account.
            account = db.get(Account, row.account_id, with_for_update=True)
            invitation = (beta_invitation(db, account.email, body.token) if settings.private_beta
                          else db.get(Invitation, digest(body.token), with_for_update=True))
            if invitation is None or invitation.expires_at <= datetime.now(UTC):
                raise HTTPException(404, "유효한 초대를 찾을 수 없습니다")
            member = db.scalar(select(Membership).where(Membership.account_id == row.account_id, Membership.workspace_id == invitation.workspace_id))
            if member:
                raise HTTPException(409, "이미 참여한 팀입니다. 계정에서 팀을 선택하세요.")
            row = locked_session(db, request, row)
            db.add(Membership(account_id=row.account_id, workspace_id=invitation.workspace_id, role=invitation.role))
            row.workspace_id = invitation.workspace_id
            db.delete(invitation)
            result = identity(db, row)
            db.commit()
            return result
