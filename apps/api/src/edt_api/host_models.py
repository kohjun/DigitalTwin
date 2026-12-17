"""Platform registry of manual host decisions. Public output is an explicit allowlist."""

from datetime import datetime
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import DateTime, ForeignKey, String, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .workspace_models import Registry


class HostInventoryItem(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=80)
    quantity: int = Field(ge=0, le=100000, strict=True)


class OfficialSpace(BaseModel):
    id: UUID
    entry_id: str
    business: str
    inventory: list[HostInventoryItem]
    notes: str
    version: int


class HostClaim(Registry):
    __tablename__ = "gp_host_claim"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    workspace_id: Mapped[UUID] = mapped_column(ForeignKey("gp_workspace.id"), index=True)
    member_id: Mapped[UUID | None] = mapped_column(ForeignKey("gp_membership.id", ondelete="SET NULL"))
    # Keep review history after a publication is withdrawn. A withdrawn ID cannot authorize access.
    entry_id: Mapped[str] = mapped_column(String(36), index=True)
    place_key: Mapped[str] = mapped_column(String(24))
    publication: Mapped[dict] = mapped_column(JSONB)
    business: Mapped[str] = mapped_column(String(80))
    contact: Mapped[str] = mapped_column(String(160))
    evidence: Mapped[str] = mapped_column(String(1500))
    status: Mapped[str] = mapped_column(String(12))
    reason: Mapped[str] = mapped_column(String(500))
    inventory: Mapped[list] = mapped_column(JSONB)
    notes: Mapped[str] = mapped_column(String(1000))
    version: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class HostDecision(Registry):
    __tablename__ = "gp_host_decision"

    host_id: Mapped[UUID] = mapped_column(ForeignKey("gp_host_claim.id"), primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    actor_id: Mapped[UUID | None] = mapped_column(Uuid)
    action: Mapped[str] = mapped_column(String(12))
    entry_id: Mapped[str] = mapped_column(String(36))
    reason: Mapped[str] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
