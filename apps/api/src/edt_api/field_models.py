"""현장 검증 경계의 DB 테이블: 측정값, 고정한 예측, 보정한 행동 모델 (docs/03-data-model.md 3절)."""

from __future__ import annotations

import uuid
from datetime import time

from sqlalchemy import Boolean, Float, ForeignKey, Integer, String, Text, Time, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .event_models import Event
from .models import Base, _Row
from .sim_models import SimulationBatch


class ActualObservation(_Row, Base):
    """현장 측정 한 건입니다. 집계값만 저장하고 개인 정보는 저장하지 않습니다."""

    __tablename__ = "actual_observation"

    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("event.id", ondelete="CASCADE"), index=True)
    position: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(30))
    target_ref: Mapped[str | None] = mapped_column(String(100))
    t_start: Mapped[time | None] = mapped_column(Time)
    t_end: Mapped[time | None] = mapped_column(Time)
    value: Mapped[float] = mapped_column(Float)
    method: Mapped[str] = mapped_column(String(30))


class Prediction(_Row, Base):
    """행사 전에 고정한 예측입니다. 만든 뒤에는 바꾸지 않고, 실측 입력 재실행만 연결합니다."""

    __tablename__ = "prediction"
    __table_args__ = (UniqueConstraint("event_id", "batch_id"),)

    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("event.id", ondelete="CASCADE"), index=True)
    batch_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("simulation_batch.id"), index=True)
    input_sha256: Mapped[str] = mapped_column(String(64))
    blind: Mapped[bool] = mapped_column(Boolean)
    note: Mapped[str] = mapped_column(Text, default="")
    rerun_batch_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("simulation_batch.id"))

    event: Mapped[Event] = relationship()
    batch: Mapped[SimulationBatch] = relationship(foreign_keys=[batch_id])
    rerun_batch: Mapped[SimulationBatch | None] = relationship(foreign_keys=[rerun_batch_id])


class BehaviorModel(_Row, Base):
    __tablename__ = "behavior_model"
    __table_args__ = (UniqueConstraint("version"),)

    version: Mapped[str] = mapped_column(String(50))
    event_type: Mapped[str] = mapped_column(String(50), index=True)
    params: Mapped[dict] = mapped_column(JSONB)
    notes: Mapped[list] = mapped_column(JSONB, default=list)
    synthetic: Mapped[bool] = mapped_column(Boolean, default=False)
    calibrated_from_event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("event.id", ondelete="SET NULL"))
    calibrated_from_prediction_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("prediction.id", ondelete="SET NULL"))

    calibrated_from: Mapped[Event | None] = relationship()
