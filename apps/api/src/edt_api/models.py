"""DB 테이블. docs/03-data-model.md 3절의 공간 경계입니다."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import (
    ARRAY,
    BigInteger,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def _now() -> datetime:
    return datetime.now(UTC)


class Base(DeclarativeBase):
    pass


class FurnitureStock(Base):
    __tablename__ = "furniture_stock"

    model_key: Mapped[str] = mapped_column(String, primary_key=True)
    label: Mapped[str] = mapped_column(String(200))
    quantity: Mapped[int | None] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer)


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
    source_bytes: Mapped[int | None] = mapped_column(BigInteger)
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


class PlaceConversation(Base):
    """Private project state. Layout documents and their exportable actors never contain chat."""

    __tablename__ = "place_conversation"

    venue_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue.id", ondelete="CASCADE"), primary_key=True)
    venue_version_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue_version.id", ondelete="CASCADE"))
    place: Mapped[dict] = mapped_column(JSONB)
    version: Mapped[int] = mapped_column(Integer)
    selected: Mapped[uuid.UUID] = mapped_column(Uuid)
    selected_layout_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    choices: Mapped[list] = mapped_column(JSONB)
    keep_messages: Mapped[bool] = mapped_column(default=True)
    messages: Mapped[list] = mapped_column(JSONB)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class PlaceConversationReceipt(Base):
    __tablename__ = "place_conversation_receipt"

    request_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    venue_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue.id", ondelete="CASCADE"), index=True)
    payload_digest: Mapped[str] = mapped_column(String(64))
    receipt: Mapped[dict] = mapped_column(JSONB)


class DesignEdition(_Row, Base):
    """One immutable, team-private final design including its printable specification."""

    __tablename__ = "design_edition"
    __table_args__ = (
        UniqueConstraint("venue_id", "number"),
        CheckConstraint(
            "(model_data IS NULL AND model_format IS NULL AND model_size IS NULL AND model_sha256 IS NULL) OR "
            "(model_data IS NOT NULL AND model_format IS NOT NULL AND model_size IS NOT NULL AND "
            "model_sha256 IS NOT NULL AND model_format = 'glb-v1' AND model_size = octet_length(model_data) "
            "AND model_size BETWEEN 1 AND 62914560 AND length(model_sha256) = 64)",
            name="ck_design_edition_model",
        ),
    )

    venue_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue.id", ondelete="CASCADE"))
    number: Mapped[int]
    request_id: Mapped[uuid.UUID] = mapped_column(Uuid, unique=True)
    payload_digest: Mapped[str] = mapped_column(String(64))
    choice_key: Mapped[uuid.UUID] = mapped_column(Uuid)
    revision: Mapped[int]
    title: Mapped[str] = mapped_column(String(100))
    scene: Mapped[dict] = mapped_column(JSONB)
    report: Mapped[dict] = mapped_column(JSONB)
    # An unarchived pre-migration edition has all four fields null. Keep the
    # immutable bytes out of normal reads, in particular public review links.
    model_data: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True, deferred_raiseload=True)
    model_format: Mapped[str | None] = mapped_column(String(20))
    model_size: Mapped[int | None] = mapped_column(Integer)
    model_sha256: Mapped[str | None] = mapped_column(String(64))


class EditionFeedback(_Row, Base):
    __tablename__ = "edition_feedback"
    edition_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("design_edition.id", ondelete="CASCADE"), index=True)
    link_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    decision: Mapped[str] = mapped_column(String(12))
    content: Mapped[dict] = mapped_column(JSONB)


class EditionWorksheet(Base):
    """Editable execution notes kept outside the immutable published design."""

    __tablename__ = "edition_worksheet"
    edition_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("design_edition.id", ondelete="CASCADE"), primary_key=True)
    revision: Mapped[int]
    values: Mapped[dict] = mapped_column(JSONB)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


class ProjectTourPath(_Row, Base):
    __tablename__ = "project_tour_path"
    __table_args__ = (UniqueConstraint("venue_id", "anchor", "scene", "member_id"),)

    venue_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("venue.id", ondelete="CASCADE"))
    anchor: Mapped[str] = mapped_column(String(80))
    scene: Mapped[str] = mapped_column(String(96))
    member_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    revision: Mapped[int]
    shared: Mapped[bool]
    path: Mapped[dict] = mapped_column(JSONB)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)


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
