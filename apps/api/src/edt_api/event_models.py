"""행사 경계의 DB 테이블. docs/03-data-model.md 3절입니다."""

from __future__ import annotations

import uuid
from datetime import date, time

from sqlalchemy import ARRAY, Date, ForeignKey, Integer, String, Time, UniqueConstraint, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .models import Base, VenueVersion, _Row


class Event(_Row, Base):
    __tablename__ = "event"

    owner_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    venue_version_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue_version.id"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    event_type: Mapped[str] = mapped_column(String(50))
    event_date: Mapped[date] = mapped_column(Date)
    starts_at: Mapped[time] = mapped_column(Time)
    ends_at: Mapped[time] = mapped_column(Time)
    expected_participants: Mapped[int] = mapped_column(Integer)
    staff_count: Mapped[int] = mapped_column(Integer, default=0)
    flow_mode: Mapped[str] = mapped_column(String(20), default="free")
    used_space_ids: Mapped[list[str]] = mapped_column(ARRAY(String(50)), default=list)

    venue_version: Mapped[VenueVersion] = relationship()
    layouts: Mapped[list[Layout]] = relationship(back_populates="event", order_by="Layout.created_at")


class Layout(_Row, Base):
    __tablename__ = "layout"

    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("event.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    head_number: Mapped[int] = mapped_column(Integer, default=0)

    event: Mapped[Event] = relationship(back_populates="layouts")
    revisions: Mapped[list[LayoutRevision]] = relationship(back_populates="layout", cascade="all, delete-orphan")


class LayoutRevision(_Row, Base):
    __tablename__ = "layout_revision"
    __table_args__ = (UniqueConstraint("layout_id", "number"),)

    layout_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("layout.id", ondelete="CASCADE"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    doc: Mapped[dict] = mapped_column(JSONB)
    commands: Mapped[list] = mapped_column(JSONB, default=list)
    actor: Mapped[dict] = mapped_column(JSONB, default=dict)

    layout: Mapped[Layout] = relationship(back_populates="revisions")
