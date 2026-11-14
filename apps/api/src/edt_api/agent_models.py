"""AI 에이전트 경계의 DB 테이블: 대화와 승인 대기 제안 (docs/02-architecture.md 10절)."""

from __future__ import annotations

import uuid

from sqlalchemy import ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .event_models import Layout
from .models import Base, _Row


class AgentSession(_Row, Base):
    """배치안 하나에 대한 대화. transcript는 덧붙이기만 합니다."""

    __tablename__ = "agent_session"

    layout_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("layout.id", ondelete="CASCADE"), index=True)
    model: Mapped[str] = mapped_column(String(60))
    transcript: Mapped[list] = mapped_column(JSONB, default=list)
    usage: Mapped[dict] = mapped_column(JSONB, default=dict)
    # 화면에 보일 턴 기록: 지시, 답변, 근거 검사, 제안 ID, 도구 호출 요약
    turns: Mapped[list] = mapped_column(JSONB, default=list)

    layout: Mapped[Layout] = relationship()
    proposals: Mapped[list[AgentProposal]] = relationship(back_populates="session", order_by="AgentProposal.created_at")


class AgentProposal(_Row, Base):
    """사용자 승인을 기다리는 변경·실행 제안. 승인해야 명령이 리비전으로 적용됩니다."""

    __tablename__ = "agent_proposal"

    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("agent_session.id", ondelete="CASCADE"), index=True)
    layout_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("layout.id", ondelete="CASCADE"), index=True)
    turn: Mapped[int] = mapped_column(Integer)
    base_revision: Mapped[int] = mapped_column(Integer)
    summary: Mapped[str] = mapped_column(Text, default="")
    options: Mapped[list] = mapped_column(JSONB, default=list)
    simulate: Mapped[dict | None] = mapped_column(JSONB)
    # pending, approved, rejected, stale
    status: Mapped[str] = mapped_column(String(20), default="pending")
    chosen_option: Mapped[int | None] = mapped_column(Integer)
    applied_revision: Mapped[int | None] = mapped_column(Integer)
    batch_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("simulation_batch.id", ondelete="SET NULL"))

    session: Mapped[AgentSession] = relationship(back_populates="proposals")
