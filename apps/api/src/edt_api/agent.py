"""AI 에이전트 API (docs/02-architecture.md 10절).

모델은 명령 초안을 검증만 하고, 적용은 사용자가 승인할 때 이 모듈이 리비전으로 남깁니다(actor.kind = agent).
"""

import uuid
from datetime import UTC, datetime
from typing import Any

from edt_agent.loop import run_turn
from edt_agent.models.anthropic_model import ClaudeModel, credentials_available
from edt_agent.models.base import Model, ModelError, user_entry
from edt_agent.results_view import summarize_batch, summarize_comparison
from edt_agent.spatial import dry_run
from edt_agent.tools import ProposalOption, ToolFailure, WorkspaceContext
from edt_agent.workspace import demand_summary
from edt_domain.commands import CommandError
from edt_domain.layout_report import validate_layout
from edt_domain.schema import LayoutDoc, VenueGeometry
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from .agent_models import AgentProposal, AgentSession
from .event_models import Layout, LayoutRevision
from .events import LayoutOut
from .furniture_stock import count_stock
from .settings import Settings
from .sim_models import SimulationBatch
from .simulations import (
    PAIRED_REHEARSAL,
    batch_out,
    compare_batches,
    demand_of,
    event_batch_filter,
    head_revision,
    precheck_layout,
    simulation_blocker,
    start_batch,
)
from .storage import LocalStorage

MAX_MESSAGE_CHARS = 2000
RECENT_BATCHES = 10


class AgentStatus(BaseModel):
    available: bool
    model: str
    reason: str | None


class TurnRecord(BaseModel):
    turn: int
    text: str
    reply: str
    grounded: bool
    unsupported: list[str]
    proposal_id: uuid.UUID | None
    tools: list[str]
    stop: str
    created_at: datetime


class ProposalOptionOut(BaseModel):
    label: str
    ok: bool
    commands: list[dict]
    summary: dict


class ProposalOut(BaseModel):
    id: uuid.UUID
    turn: int
    status: str
    summary: str
    base_revision: int
    options: list[ProposalOptionOut]
    simulate: dict | None
    chosen_option: int | None
    applied_revision: int | None
    batch_id: uuid.UUID | None


class SessionOut(BaseModel):
    id: uuid.UUID
    layout_id: uuid.UUID
    model: str
    turns: list[TurnRecord]
    proposals: list[ProposalOut]
    usage: dict


class MessageIn(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_MESSAGE_CHARS)


class ApproveIn(BaseModel):
    base_revision: int
    option: int | None = Field(default=None, ge=0)


class ApproveOut(BaseModel):
    proposal: ProposalOut
    layout: LayoutOut | None
    batch_id: uuid.UUID | None
    simulation_error: str | None


def proposal_out(row: AgentProposal) -> ProposalOut:
    return ProposalOut(
        id=row.id,
        turn=row.turn,
        status=row.status,
        summary=row.summary,
        base_revision=row.base_revision,
        options=[ProposalOptionOut(**o) for o in row.options],
        simulate=row.simulate,
        chosen_option=row.chosen_option,
        applied_revision=row.applied_revision,
        batch_id=row.batch_id,
    )


def session_out(row: AgentSession) -> SessionOut:
    return SessionOut(
        id=row.id,
        layout_id=row.layout_id,
        model=row.model,
        turns=[TurnRecord(**t) for t in row.turns],
        proposals=[proposal_out(p) for p in row.proposals],
        usage=row.usage,
    )


class DbWorkspace:
    """도구가 보는 배치안의 현재 상태. 승인 전 제안은 반영하지 않습니다."""

    def __init__(self, db: Session, layout: Layout, storage: LocalStorage):
        self.db = db
        self.layout = layout
        self.storage = storage

    def context(self) -> WorkspaceContext:
        event = self.layout.event
        demand, is_default = demand_of(self.db, event)
        info = {
            "name": event.name,
            "event_type": event.event_type,
            "date": event.event_date.isoformat(),
            "starts_at": event.starts_at.strftime("%H:%M"),
            "ends_at": event.ends_at.strftime("%H:%M"),
            "expected_participants": event.expected_participants,
            "staff_count": event.staff_count,
            "layout_name": self.layout.name,
            "venue_tier": event.venue_version.fidelity_tier,
        }
        doc = LayoutDoc.model_validate(head_revision(self.db, self.layout).doc)
        return WorkspaceContext(
            venue=VenueGeometry.model_validate(event.venue_version.geometry).on_floor(doc.floor_id),
            layout=doc,
            revision=self.layout.head_number,
            event=info,
            demand_summary=demand_summary(demand, is_default),
        )

    def precheck(self) -> dict:
        return precheck_layout(self.db, self.layout).model_dump(mode="json")

    def _batches(self) -> list[SimulationBatch]:
        return list(
            self.db.scalars(
                select(SimulationBatch)
                .join(Layout, SimulationBatch.layout_id == Layout.id)
                .where(Layout.event_id == self.layout.event_id, event_batch_filter())
                .order_by(SimulationBatch.created_at.desc())
                .limit(RECENT_BATCHES)
            )
        )

    def list_batches(self) -> list[dict]:
        return [
            {
                "id": str(b.id),
                "layout_name": b.revision.layout.name,
                "layout_revision": b.revision.number,
                "status": b.status,
                "scenario_name": b.scenario_name,
                "run_count": b.run_count,
                "created_at": b.created_at.isoformat(timespec="minutes"),
                "this_layout": b.layout_id == self.layout.id,
            }
            for b in self._batches()
        ]

    def _batch(self, batch_id: str) -> SimulationBatch:
        try:
            row = self.db.get(SimulationBatch, uuid.UUID(batch_id))
        except ValueError:
            row = None
        if row is None or row.revision.layout.event_id != self.layout.event_id or (row.trust or {}).get(PAIRED_REHEARSAL):
            raise ToolFailure(f"이 행사의 실행을 찾을 수 없습니다: {batch_id}")
        return row

    def batch_results(self, batch_id: str) -> dict:
        return summarize_batch(batch_out(self._batch(batch_id)).model_dump(mode="json"))

    def compare(self, batch_a: str, batch_b: str) -> dict:
        try:
            result = compare_batches(self._batch(batch_a), self._batch(batch_b), self.storage)
        except HTTPException as error:
            raise ToolFailure(str(error.detail)) from error
        return summarize_comparison(result.model_dump(mode="json"))

    def can_simulate(self) -> str | None:
        return simulation_blocker(self.layout)


def register(
    app: FastAPI,
    db_dependency,
    get_or_404,
    storage: LocalStorage,
    compiler_version: str,
    settings: Settings,
) -> None:
    def default_factory() -> Model:
        return ClaudeModel(name=settings.agent_model, effort=settings.agent_effort)

    # 시험에서는 app.state.agent_model_factory를 바꿔 API 키 없이 돌립니다.
    app.state.agent_model_factory = default_factory
    app.state.agent_available = credentials_available

    def note(session: AgentSession, text: str) -> None:
        """승인·거절 같은 사건을 대화 끝에 덧붙입니다. 앞선 항목은 고치지 않습니다."""
        session.transcript = [*session.transcript, user_entry(text, kind="event")]

    @app.get("/v1/agent/status")
    def agent_status() -> AgentStatus:
        available = bool(app.state.agent_available())
        reason = None if available else "Claude API 자격 증명이 없습니다. ANTHROPIC_API_KEY를 설정하거나 `ant auth login`을 실행한 뒤 API 서버를 다시 시작하세요"
        return AgentStatus(available=available, model=settings.agent_model, reason=reason)

    @app.get("/v1/layouts/{layout_id}/agent/session")
    def latest_session(layout_id: uuid.UUID, db: db_dependency) -> SessionOut | None:
        if get_or_404(db, Layout, layout_id).event_id is None:
            raise HTTPException(422, "행사 운영 프로젝트에서 AI 지시를 사용할 수 있습니다")
        row = db.scalars(select(AgentSession).where(AgentSession.layout_id == layout_id).order_by(AgentSession.created_at.desc())).first()
        return session_out(row) if row else None

    @app.post("/v1/layouts/{layout_id}/agent/sessions", status_code=201)
    def create_session(layout_id: uuid.UUID, db: db_dependency) -> SessionOut:
        if get_or_404(db, Layout, layout_id).event_id is None:
            raise HTTPException(422, "행사 운영 프로젝트에서 AI 지시를 사용할 수 있습니다")
        row = AgentSession(layout_id=layout_id, model=settings.agent_model, transcript=[], usage={}, turns=[])
        db.add(row)
        db.commit()
        return session_out(row)

    @app.get("/v1/agent/sessions/{session_id}")
    def get_session(session_id: uuid.UUID, db: db_dependency) -> SessionOut:
        return session_out(get_or_404(db, AgentSession, session_id))

    @app.post("/v1/agent/sessions/{session_id}/messages")
    def send_message(session_id: uuid.UUID, body: MessageIn, db: db_dependency) -> SessionOut:
        session = get_or_404(db, AgentSession, session_id)
        layout = session.layout
        if not app.state.agent_available():
            raise HTTPException(503, "Claude API 자격 증명이 없어 AI 지시를 쓸 수 없습니다")
        for pending in session.proposals:
            if pending.status == "pending":
                pending.status = "stale"
        prefixed = f"[배치안 '{layout.name}' 리비전 {layout.head_number}]\n{body.text}"
        try:
            result = run_turn(app.state.agent_model_factory(), DbWorkspace(db, layout, storage), list(session.transcript), prefixed)
        except ModelError as error:
            db.rollback()
            raise HTTPException(503, error.message) from error

        turn = len(session.turns)
        proposal = None
        if result.state.has_proposal:
            proposal = AgentProposal(
                session_id=session.id,
                layout_id=layout.id,
                turn=turn,
                base_revision=result.state.base_revision if result.state.base_revision is not None else layout.head_number,
                summary=result.state.summary or "시뮬레이션 실행",
                options=result.state.options,
                simulate=result.state.simulate,
            )
            session.proposals.append(proposal)
            db.flush()
        session.transcript = [*session.transcript, *result.entries]
        usage = dict(session.usage)
        for key, value in result.usage.items():
            usage[key] = usage.get(key, 0) + value
        session.usage = usage
        record = TurnRecord(
            turn=turn,
            text=body.text,
            reply=result.reply,
            grounded=result.grounding.ok,
            unsupported=result.grounding.unsupported,
            proposal_id=proposal.id if proposal else None,
            tools=[t["tool"] for t in result.trace],
            stop=result.stop,
            created_at=datetime.now(UTC),
        )
        session.turns = [*session.turns, record.model_dump(mode="json")]
        db.commit()
        return session_out(session)

    def pending(db: Session, proposal_id: uuid.UUID) -> AgentProposal:
        row = get_or_404(db, AgentProposal, proposal_id)
        if row.status != "pending":
            raise HTTPException(409, "이미 처리했거나 새 지시로 대체된 제안입니다")
        return row

    @app.post("/v1/agent/proposals/{proposal_id}/approve")
    def approve(proposal_id: uuid.UUID, body: ApproveIn, db: db_dependency) -> ApproveOut:
        row = pending(db, proposal_id)
        layout = db.get(Layout, row.layout_id)
        if body.base_revision != layout.head_number or row.base_revision != layout.head_number:
            row.status = "stale"
            db.commit()
            raise HTTPException(409, "제안 이후 배치안이 바뀌었습니다. 다시 지시해 주세요")

        geometry = VenueGeometry.model_validate(layout.venue_version.geometry)
        doc = LayoutDoc.model_validate(head_revision(db, layout).doc)
        geometry = geometry.on_floor(doc.floor_id)
        applied: LayoutOut | None = None
        label = None
        if row.options:
            index = body.option if body.option is not None else 0
            if index >= len(row.options):
                raise HTTPException(422, "없는 선택지입니다")
            option: dict[str, Any] = row.options[index]
            try:
                commands = ProposalOption.model_validate({"label": option["label"], "commands": option["commands"]}).commands
                outcome = dry_run(geometry, doc, commands)
            except (CommandError, ValidationError) as error:
                raise HTTPException(422, f"명령을 적용할 수 없습니다: {error}") from error
            new_errors = [i for i in outcome["summary"]["new_issues"] if i["severity"] == "error"]
            if new_errors:
                raise HTTPException(422, f"이 선택지는 새 배치 오류를 만들어 승인할 수 없습니다: {new_errors[0]['message']}")
            layout.head_number += 1
            layout.revisions.append(
                LayoutRevision(
                    number=layout.head_number,
                    doc=outcome["doc"].model_dump(mode="json"),
                    commands=[c.model_dump(mode="json") for c in commands],
                    actor={"kind": "agent", "id": str(row.session_id), "proposal_id": str(row.id)},
                )
            )
            row.chosen_option = index
            row.applied_revision = layout.head_number
            label = option["label"]
            applied = LayoutOut(
                id=layout.id,
                event_id=layout.event_id,
                name=layout.name,
                revision=layout.head_number,
                doc=outcome["doc"],
                stock=count_stock(db, [outcome["doc"]]),
                report=validate_layout(geometry, outcome["doc"], require_portals=layout.event_id is not None),
            )

        batch_id, simulation_error = None, None
        if row.simulate:
            db.flush()
            try:
                batch_id = start_batch(db, storage, compiler_version, layout, int(row.simulate.get("run_count", 20))).id
            except HTTPException as error:
                simulation_error = str(error.detail)
        row.batch_id = batch_id
        row.status = "approved"
        done = [f"선택지 '{label}'를 리비전 {row.applied_revision}로 적용" if label else None, f"시뮬레이션 실행 {batch_id}" if batch_id else None]
        failed = f" 실행은 실패했습니다: {simulation_error}" if simulation_error else ""
        note(row.session, f"[승인] 제안 '{row.summary}': {', '.join(d for d in done if d) or '적용할 변경 없음'}.{failed}")
        db.commit()
        return ApproveOut(proposal=proposal_out(row), layout=applied, batch_id=batch_id, simulation_error=simulation_error)

    @app.post("/v1/agent/proposals/{proposal_id}/reject")
    def reject(proposal_id: uuid.UUID, db: db_dependency) -> ProposalOut:
        row = pending(db, proposal_id)
        row.status = "rejected"
        note(row.session, f"[거절] 사용자가 제안 '{row.summary}'를 적용하지 않았습니다.")
        db.commit()
        return proposal_out(row)
