"""Community data is separate from workspace layouts and private share links."""

import uuid
from datetime import UTC, datetime

from sqlalchemy import DateTime, ForeignKey, String, UniqueConstraint, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .workspace_models import Registry


class Publication(Registry):
    __tablename__ = "gp_public_layout"
    __table_args__ = (UniqueConstraint("member_id", "layout_id", "revision"),)
    # The three built-in entries have stable keys and take their plans from source.
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    member_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("gp_membership.id", ondelete="CASCADE"), index=True)
    layout_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    revision: Mapped[int]
    details: Mapped[dict] = mapped_column(JSONB)
    snapshot: Mapped[dict | None] = mapped_column(JSONB)
    preview_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(UTC))


class Reaction(Registry):
    __tablename__ = "gp_collection_reaction"
    entry_id: Mapped[str] = mapped_column(ForeignKey("gp_public_layout.id", ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_account.id", ondelete="CASCADE"), primary_key=True)
    liked: Mapped[bool] = mapped_column(default=False)
    saved: Mapped[bool] = mapped_column(default=False)


class CollectionCopy(Registry):
    __tablename__ = "gp_collection_copy"
    member_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_membership.id", ondelete="CASCADE"), primary_key=True)
    request_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    # Copies survive withdrawal. This receipt has no reference to private source data.
    entry_id: Mapped[str] = mapped_column(String(36))
    venue_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    layout_id: Mapped[uuid.UUID] = mapped_column(Uuid)


class CollectionNote(Registry):
    __tablename__ = "gp_collection_note"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    entry_id: Mapped[str] = mapped_column(ForeignKey("gp_public_layout.id", ondelete="CASCADE"), index=True)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("gp_account.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(16))
    message: Mapped[str] = mapped_column(String(500))
    change: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
    decision: Mapped[str | None] = mapped_column(String(12))
    result_revision: Mapped[int | None]
