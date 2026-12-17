"""시뮬레이션 경계의 DB 테이블. 회차 행 자체가 작업 큐입니다."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .event_models import LayoutRevision
from .models import Base, _Row


class DemandPlanRow(_Row, Base):
    __tablename__ = "demand_plan"
    __table_args__ = (UniqueConstraint("event_id"),)

    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("event.id", ondelete="CASCADE"), index=True)
    doc: Mapped[dict] = mapped_column(JSONB)


class SimulationBatch(_Row, Base):
    __tablename__ = "simulation_batch"
    __table_args__ = (Index("ix_simulation_batch_created_at", "created_at"),)

    layout_revision_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("layout_revision.id"), index=True)
    layout_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("layout.id", ondelete="CASCADE"), index=True)
    behavior_model_version: Mapped[str] = mapped_column(String(50))
    engine_version: Mapped[str] = mapped_column(String(20))
    compiler_version: Mapped[str] = mapped_column(String(20))
    run_count: Mapped[int] = mapped_column(Integer)
    input_uri: Mapped[str] = mapped_column(String(500))
    input_sha256: Mapped[str] = mapped_column(String(64), index=True)
    status: Mapped[str] = mapped_column(String(20), default="queued")
    defaults_used: Mapped[list] = mapped_column(JSONB, default=list)
    scenario_name: Mapped[str | None] = mapped_column(String(100))
    scenario_ops: Mapped[list] = mapped_column(JSONB, default=list)
    representative_run_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    aggregate: Mapped[dict | None] = mapped_column(JSONB)
    trust: Mapped[dict | None] = mapped_column(JSONB)
    cpu_seconds: Mapped[float] = mapped_column(Float, default=0.0)

    revision: Mapped[LayoutRevision] = relationship()
    runs: Mapped[list[SimulationRun]] = relationship(back_populates="batch", order_by="SimulationRun.seed", cascade="all, delete-orphan")


class SimulationRun(_Row, Base):
    __tablename__ = "simulation_run"

    batch_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("simulation_batch.id", ondelete="CASCADE"), index=True)
    seed: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20), default="queued", index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    progress: Mapped[float] = mapped_column(Float, default=0.0)
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    metrics: Mapped[dict | None] = mapped_column(JSONB)
    trajectory_uri: Mapped[str | None] = mapped_column(String(500))
    stuck_ratio: Mapped[float | None] = mapped_column(Float)
    error: Mapped[str | None] = mapped_column(Text)

    batch: Mapped[SimulationBatch] = relationship(back_populates="runs")
