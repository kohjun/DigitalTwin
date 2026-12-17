"""One inquiry pins what the requester actually shared and the terms the host offered."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import DateTime, ForeignKey, Index, String, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .workspace_models import Registry


class Rental(Registry):
    __tablename__ = "gp_rental"
    __table_args__ = (
        Index("ix_gp_rental_place_time", "place_key", "starts_at", "ends_at"),
        Index("ix_gp_rental_request", "requester_id", "request_id", unique=True),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    request_id: Mapped[UUID] = mapped_column(Uuid)
    request_hash: Mapped[str] = mapped_column(String(64))
    # Keep the receipt after membership removal. A new membership cannot inherit it.
    requester_id: Mapped[UUID] = mapped_column(Uuid)
    host_id: Mapped[UUID] = mapped_column(ForeignKey("gp_host_claim.id"), index=True)
    host_version: Mapped[int]
    place_key: Mapped[str] = mapped_column(String(64))
    venue: Mapped[dict] = mapped_column(JSONB)
    attachment: Mapped[dict] = mapped_column(JSONB)
    equipment: Mapped[list] = mapped_column(JSONB)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    guests: Mapped[int]
    contact: Mapped[str] = mapped_column(String(160))
    message: Mapped[str] = mapped_column(String(1000))
    status: Mapped[str] = mapped_column(String(16), default="requested")
    reply: Mapped[str] = mapped_column(String(1000), default="")
    amount_krw: Mapped[int | None]
    payment_mode: Mapped[str | None] = mapped_column(String(12))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
