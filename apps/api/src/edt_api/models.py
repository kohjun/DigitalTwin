"""DB 테이블. docs/03-data-model.md 3절의 공간 경계입니다."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import ARRAY, DateTime, Float, ForeignKey, Integer, String, UniqueConstraint, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def _now() -> datetime:
    return datetime.now(UTC)


class Base(DeclarativeBase):
    pass


class _Row:
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Venue(_Row, Base):
    __tablename__ = "venue"

    owner_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    name: Mapped[str] = mapped_column(String(200))
    venue_type: Mapped[str] = mapped_column(String(50))
    address: Mapped[str] = mapped_column(String(300), default="")
    declared_area_m2: Mapped[float | None] = mapped_column(Float)
    floor_count: Mapped[int] = mapped_column(Integer, default=1)
    declared_capacity: Mapped[int | None] = mapped_column(Integer)
    permitted_uses: Mapped[list[str]] = mapped_column(ARRAY(String(50)), default=list)

    versions: Mapped[list[VenueVersion]] = relationship(back_populates="venue", order_by="VenueVersion.number")
    assets: Mapped[list[VenueAsset]] = relationship(back_populates="venue", order_by="VenueAsset.created_at")


class VenueAsset(_Row, Base):
    __tablename__ = "venue_asset"

    venue_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(30))
    uri: Mapped[str] = mapped_column(String(500))
    mime: Mapped[str] = mapped_column(String(100))
    sha256: Mapped[str] = mapped_column(String(64))
    meta: Mapped[dict] = mapped_column(JSONB, default=dict)

    venue: Mapped[Venue] = relationship(back_populates="assets")


class VenueVersion(_Row, Base):
    __tablename__ = "venue_version"
    __table_args__ = (UniqueConstraint("venue_id", "number"),)

    venue_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue.id", ondelete="CASCADE"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20), default="draft")
    parent_version_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("venue_version.id"))
    revision: Mapped[int] = mapped_column(Integer, default=0)
    geometry: Mapped[dict] = mapped_column(JSONB)
    editor: Mapped[dict] = mapped_column(JSONB, default=dict)
    fidelity_tier: Mapped[str | None] = mapped_column(String(20))
    quality_report: Mapped[dict | None] = mapped_column(JSONB)
    approved_by: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    venue: Mapped[Venue] = relationship(back_populates="versions")
    measurements: Mapped[list[Measurement]] = relationship(
        back_populates="version", cascade="all, delete-orphan", order_by="Measurement.created_at"
    )
    artifacts: Mapped[list[DerivedArtifact]] = relationship(back_populates="version", cascade="all, delete-orphan")


class Measurement(_Row, Base):
    __tablename__ = "measurement"
    __table_args__ = (UniqueConstraint("venue_version_id", "target_ref"),)

    venue_version_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue_version.id", ondelete="CASCADE"), index=True)
    target_ref: Mapped[str] = mapped_column(String(200))
    measured_m: Mapped[float] = mapped_column(Float)
    modelled_m: Mapped[float | None] = mapped_column(Float)
    method: Mapped[str] = mapped_column(String(20))

    version: Mapped[VenueVersion] = relationship(back_populates="measurements")


class DerivedArtifact(_Row, Base):
    __tablename__ = "derived_artifact"
    __table_args__ = (UniqueConstraint("venue_version_id", "kind", "input_sha256"),)

    venue_version_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue_version.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(30))
    compiler_version: Mapped[str] = mapped_column(String(20))
    input_sha256: Mapped[str] = mapped_column(String(64))
    uri: Mapped[str] = mapped_column(String(500))

    version: Mapped[VenueVersion] = relationship(back_populates="artifacts")
