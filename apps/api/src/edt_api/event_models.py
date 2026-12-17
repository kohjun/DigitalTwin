"""행사 경계의 DB 테이블. docs/03-data-model.md 3절입니다."""

from __future__ import annotations

import uuid
from datetime import date, datetime, time

from edt_domain.schema import VenueGeometry
from sqlalchemy import ARRAY, BigInteger, Boolean, Date, DateTime, ForeignKey, ForeignKeyConstraint, Index, Integer, String, Time, UniqueConstraint, Uuid, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, Session, mapped_column, relationship

from .models import Base, VenueVersion, _Row


class Event(_Row, Base):
    __tablename__ = "event"
    __table_args__ = (Index("ix_event_booking_window", "event_date", "starts_at"),)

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

    event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("event.id", ondelete="CASCADE"), index=True)
    venue_version_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue_version.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    head_number: Mapped[int] = mapped_column(Integer, default=0)

    event: Mapped[Event | None] = relationship(back_populates="layouts")
    venue_version: Mapped[VenueVersion] = relationship()
    revisions: Mapped[list[LayoutRevision]] = relationship(back_populates="layout", cascade="all, delete-orphan")


class BookingCopyReceipt(Base):
    """A retry of the same approved installation creates one booking in this workspace."""

    __tablename__ = "booking_copy_receipt"
    request_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    payload_digest: Mapped[str] = mapped_column(String(64))
    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("event.id", ondelete="CASCADE"), unique=True)
    event: Mapped[Event] = relationship()


class OperationsPlanRevision(Base):
    """An event team's confirmed operating sheet, frozen at its issue date."""

    __tablename__ = "operations_plan_revision"

    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("event.id", ondelete="CASCADE"), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    snapshot: Mapped[dict] = mapped_column(JSONB)


class LayoutRevision(_Row, Base):
    __tablename__ = "layout_revision"
    __table_args__ = (UniqueConstraint("layout_id", "number"),)

    layout_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("layout.id", ondelete="CASCADE"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    doc: Mapped[dict] = mapped_column(JSONB)
    commands: Mapped[list] = mapped_column(JSONB, default=list)
    actor: Mapped[dict] = mapped_column(JSONB, default=dict)

    layout: Mapped[Layout] = relationship(back_populates="revisions")


class BookingReservation(Base):
    """The last selected installation, including its version after release."""
    __tablename__ = "booking_reservation"
    __table_args__ = (
        ForeignKeyConstraint(["layout_id", "revision"], ["layout_revision.layout_id", "layout_revision.number"],
                             ondelete="CASCADE"),
    )

    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("event.id", ondelete="CASCADE"), primary_key=True)
    layout_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    revision: Mapped[int] = mapped_column(Integer)
    active: Mapped[bool] = mapped_column(Boolean)
    allocation_order: Mapped[int] = mapped_column(BigInteger)
    version: Mapped[int] = mapped_column(Integer)
    quantities: Mapped[dict[str, int]] = mapped_column(JSONB)


class BookingReservationFloor(Base):
    """Extra pinned revisions belonging to the same booking as its primary layout."""
    __tablename__ = "booking_reservation_floor"
    __table_args__ = (
        ForeignKeyConstraint(["layout_id", "revision"], ["layout_revision.layout_id", "layout_revision.number"],
                             deferrable=True, initially="DEFERRED"),
    )

    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("booking_reservation.event_id", ondelete="CASCADE"), primary_key=True)
    layout_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    revision: Mapped[int] = mapped_column(Integer)
    position: Mapped[int] = mapped_column(Integer)


class LayoutGeometryHistory(Base):
    """One archived floor plan per range of layout revisions that used it."""
    __tablename__ = "layout_geometry_history"

    layout_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("layout.id", ondelete="CASCADE"), primary_key=True)
    through_number: Mapped[int] = mapped_column(Integer, primary_key=True)
    geometry: Mapped[dict] = mapped_column(JSONB)


class InstallationCheck(Base):
    __tablename__ = "installation_check"

    revision_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("layout_revision.id", ondelete="CASCADE"), primary_key=True)
    submission_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    reading: Mapped[dict] = mapped_column(JSONB)
    target: Mapped[dict] = mapped_column(JSONB)


def geometry_for_revision(db: Session, layout: Layout, number: int) -> dict:
    archived = select(LayoutGeometryHistory.geometry).where(
        LayoutGeometryHistory.layout_id == layout.id, LayoutGeometryHistory.through_number >= number
    ).order_by(LayoutGeometryHistory.through_number).limit(1).scalar_subquery()
    return db.scalars(select(func.coalesce(archived, VenueVersion.geometry))
                      .where(VenueVersion.id == layout.venue_version_id)).one()


def replace_geometry(db: Session, version: VenueVersion, geometry: dict) -> None:
    """The caller holds the version row lock. Furniture and plan advance atomically."""
    if version.geometry == geometry:
        return
    layouts = db.scalars(select(Layout).where(Layout.venue_version_id == version.id)
                         .order_by(Layout.id).with_for_update()).all()
    previous = VenueGeometry.model_validate(version.geometry)
    updated = VenueGeometry.model_validate(geometry)
    for layout in layouts:
        current = db.scalars(select(LayoutRevision).where(LayoutRevision.layout_id == layout.id,
                                                          LayoutRevision.number == layout.head_number)).one()
        floor_id = current.doc.get("floor_id")
        key = floor_id or previous.floors[0].id
        before = [link for link in previous.vertical_links if key in (link.from_floor, link.to_floor)]
        after = [link for link in updated.vertical_links if key in (link.from_floor, link.to_floor)]
        if previous.on_floor(floor_id) == updated.on_floor(floor_id) and before == after:
            continue
        db.add(LayoutGeometryHistory(layout_id=layout.id, through_number=current.number, geometry=version.geometry))
        layout.head_number += 1
        db.add(LayoutRevision(layout_id=layout.id, number=layout.head_number, doc=current.doc, commands=[],
                              actor={"kind": "user", "change": "venue_geometry"}))
    version.geometry = geometry
