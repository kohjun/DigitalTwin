"""Shared account registry. Project tables are kept in a schema per workspace."""

import uuid
from datetime import UTC, datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    UniqueConstraint,
    Uuid,
    false,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Registry(DeclarativeBase):
    pass


class Account(Registry):
    __tablename__ = "gp_account"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(254), unique=True)
    password_hash: Mapped[str] = mapped_column(String(250))
    recovery_code_digest: Mapped[str | None] = mapped_column(String(64))
    email_verified: Mapped[bool] = mapped_column(server_default=false())


class PasswordFailure(Registry):
    __tablename__ = "gp_password_failure"
    recipient: Mapped[str] = mapped_column(String(64), primary_key=True)
    failures: Mapped[int]
    last_failed: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class MailChallenge(Registry):
    __tablename__ = "gp_mail_challenge"
    recipient: Mapped[str] = mapped_column(String(64), primary_key=True)
    purpose: Mapped[str] = mapped_column(String(12))
    code_digest: Mapped[str] = mapped_column(String(64))
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    sent_count: Mapped[int]
    failures: Mapped[int]


class Workspace(Registry):
    __tablename__ = "gp_workspace"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(100))
    upload_limit_bytes: Mapped[int | None] = mapped_column(BigInteger)
    monthly_run_limit: Mapped[int | None]


class Membership(Registry):
    __tablename__ = "gp_membership"
    __table_args__ = (UniqueConstraint("account_id", "workspace_id"),)
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_account.id", ondelete="CASCADE"), index=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_workspace.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(12))


class ExternalGrant(Registry):
    __tablename__ = "gp_external_grant"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    membership_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_membership.id", ondelete="CASCADE"), index=True)
    venue_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(80))
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class ExternalProposal(Registry):
    __tablename__ = "gp_external_proposal"
    __table_args__ = (UniqueConstraint("grant_id", "request_id"),)
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    grant_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_external_grant.id", ondelete="CASCADE"))
    request_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    layout_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    base_revision: Mapped[int]
    payload: Mapped[dict] = mapped_column(JSONB)
    result_revision: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class LoginSession(Registry):
    __tablename__ = "gp_login_session"
    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_account.id", ondelete="CASCADE"), index=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_workspace.id", ondelete="CASCADE"))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Invitation(Registry):
    __tablename__ = "gp_invitation"
    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_workspace.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(12))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class SharedDesign(Registry):
    __tablename__ = "gp_shared_design"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_workspace.id", ondelete="CASCADE"), index=True)
    layout_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    revision: Mapped[int]
    snapshot: Mapped[dict] = mapped_column(JSONB)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    allow_review: Mapped[bool] = mapped_column(server_default=false())


class EditionLink(Registry):
    """Public token lookup only. The scene and reviews stay in the owning schema."""

    __tablename__ = "gp_edition_link"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_workspace.id", ondelete="CASCADE"))
    edition_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    allow_review: Mapped[bool]


class DesignReview(Registry):
    __tablename__ = "gp_design_review"
    __table_args__ = (
        Index("ix_gp_design_review_revision", "workspace_id", "layout_id", "revision"),
        CheckConstraint("option IN ('a', 'b')", name="ck_design_review_option"),
    )
    # Review records belong to the workspace after the public link is revoked.
    share_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_workspace.id", ondelete="CASCADE"))
    layout_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    revision: Mapped[int]
    submission_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    decision: Mapped[str] = mapped_column(String(24))
    reviewer: Mapped[str] = mapped_column(String(80))
    note: Mapped[str] = mapped_column(String(1200))
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    scope: Mapped[list] = mapped_column(JSONB, server_default="[]")
    option: Mapped[str | None] = mapped_column(String(1))
    compared: Mapped[list] = mapped_column(JSONB, server_default="[]")
