"""행사별 가구 후보를 만들고, 같은 시드로 실행한 사본만 평가한다."""
import hashlib
import json
import uuid
from datetime import UTC, datetime
from typing import Literal

from edt_domain.commands import AddObject, apply_commands
from edt_domain.event_plan import EventPlan, compile_event_plan
from edt_domain.layout_report import validate_layout
from edt_domain.schema import LayoutDoc, VenueGeometry, clock_to_s
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from . import simulation_usage, simulations
from .event_models import Layout, LayoutRevision
from .field import RERUN_SCENARIO
from .sim_models import SimulationBatch

REPEATS = 3


class OptimizationSpec(BaseModel):
    revision: int = Field(ge=0)
    plan: EventPlan
    priority: Literal["balanced", "flow", "capacity", "cost"]
    seat_target: int = Field(ge=0, le=1000, strict=True)
    budget: int | None = Field(default=None, ge=0, le=10**12, strict=True)
    hourly_wage: int = Field(ge=0, le=10**7, strict=True)
    seat_price: int = Field(ge=0, le=10**7, strict=True)
    table_price: int = Field(ge=0, le=10**7, strict=True)
    fixture_price: int = Field(ge=0, le=10**7, strict=True)


class StartOptimization(BaseModel):
    spec: OptimizationSpec
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")


class DesignOption(BaseModel):
    id: str
    title: str
    detail: str
    layout: LayoutDoc
    seats: int
    cost: int
    labor: int
    added: int
    batch_id: uuid.UUID | None = None
    status: str = "preview"
    completed: int = 0
    error: str | None = None


class ScoreRow(BaseModel):
    id: str
    score: float | None
    eligible: bool
    reasons: list[str]
    wait_s: float | None
    density: float | None
    reneged: float | None


class DesignRanking(BaseModel):
    recommended_id: str | None
    headline: str
    paired_seeds: int
    rows: list[ScoreRow]


class DesignStudy(BaseModel):
    spec: OptimizationSpec
    fingerprint: str
    options: list[DesignOption]
    repeats: int
    ranking: DesignRanking | None = None
    rankings: dict[str, DesignRanking] = Field(default_factory=dict)
    weights: dict[str, list[int]] = Field(default_factory=dict)
    stale: bool = False


def _hash(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _source(db, layout, revision):
    if blocker := simulations.simulation_blocker(layout):
        raise HTTPException(422, blocker)
    if layout.head_number != revision:
        raise HTTPException(409, "원본 배치가 변경됐습니다. 새로고침 후 다시 설계하세요.")
    doc = LayoutDoc.model_validate(simulations.head_revision(db, layout).doc)
    return doc, VenueGeometry.model_validate(layout.venue_version.geometry).on_floor(doc.floor_id)


def _price(spec, layout, added):
    plan = spec.plan
    seconds = clock_to_s(plan.end) - clock_to_s(plan.start)
    staff = plan.staff_count or len(layout.staff)
    labor = round(seconds * staff * spec.hourly_wage / 3600)
    cost = labor
    for item in added:
        if item.type == "chair_row":
            cost += spec.seat_price * (item.seat_count or 1)
        elif item.type == "table":
            cost += spec.table_price
        else:
            cost += spec.fixture_price
    return labor, cost


def preview(db, layout, spec, compiler):
    from edt_agent.layout_planner import plan_layouts

    doc, venue = _source(db, layout, spec.revision)
    plan = spec.plan
    if spec.seat_target > plan.participants:
        raise HTTPException(422, "최소 좌석 수는 참가 인원 이하로 입력하세요.")
    designs = plan_layouts(venue, doc, kind=plan.kind, participants=plan.participants)
    options = []
    for design in designs:
        candidate = design["layout"]
        added = candidate.objects[len(doc.objects):]
        if not added or candidate != doc.model_copy(update={"objects": [*doc.objects, *added]}):
            raise HTTPException(422, "원본을 유지하는 가구 후보만 사용할 수 있습니다.")
        try:
            compile_event_plan(plan, candidate)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        labor, cost = _price(spec, candidate, added)
        options.append(DesignOption(id=str(len(options) + 1), title=design["title"], detail=design["detail"],
                                    layout=candidate, seats=design["seats"], cost=cost, labor=labor, added=len(added)))
    if not options:
        raise HTTPException(422, "추가할 배치가 없습니다. 기존 좌석 수와 통로, 가구를 놓을 여유 공간을 확인하세요.")
    fingerprint = _hash([str(layout.id), compiler, venue.model_dump(mode="json"), spec.model_dump(mode="json"),
                         [o.model_dump(mode="json") for o in options]])
    return DesignStudy(spec=spec, fingerprint=fingerprint, options=options, repeats=REPEATS)


def _query(layout_id):
    return select(SimulationBatch).where(
        SimulationBatch.trust["optimization"]["source"].as_string() == str(layout_id),
        # Older field calibrations copied their parent's design metadata.
        SimulationBatch.scenario_name.is_distinct_from(RERUN_SCENARIO),
    )


def _batches(db, layout_id, fingerprint):
    return list(db.scalars(_query(layout_id).where(
        SimulationBatch.trust["optimization"]["fingerprint"].as_string() == fingerprint
    ).order_by(SimulationBatch.created_at)))


def _study(layout, batches):
    from edt_agent.layout_ranking import WEIGHTS, rank_layouts

    if not batches:
        raise HTTPException(404, "실행한 설계안을 찾을 수 없습니다.")
    meta = batches[0].trust["optimization"]
    spec = OptimizationSpec.model_validate(meta["spec"])
    options, inputs = [], []
    for batch in batches:
        detail = batch.trust["optimization"]["option"]
        valid = {r.seed: r.metrics for r in batch.runs if r.status == "succeeded" and r.metrics}
        error = None
        if batch.status not in simulations.ACTIVE_STATUSES or any(r.status in ("failed", "degraded") for r in batch.runs):
            error = "실패하거나 보행 이상이 있는 회차입니다. 실행 결과를 확인하세요."
        option = DesignOption(**detail, layout=batch.revision.doc, status=batch.status, batch_id=batch.id,
                              completed=len(valid), error=error)
        options.append(option)
        inputs.append({**detail, "runs": valid})
    if len(options) != meta["count"]:
        raise HTTPException(409, "일부 후보가 삭제돼 같은 조건으로 비교할 수 없습니다.")
    stale = layout.head_number != spec.revision or _hash(layout.venue_version.geometry) != meta["geometry"]
    study = DesignStudy(spec=spec, fingerprint=meta["fingerprint"], options=options, repeats=REPEATS, stale=stale)
    if all(o.status == "succeeded" and not o.error for o in options):
        for priority, weights in WEIGHTS.items():
            study.weights[priority] = list(weights)
            study.rankings[priority] = DesignRanking.model_validate(rank_layouts(
                inputs, priority=priority, participants=spec.plan.participants,
                seat_target=spec.seat_target, budget=spec.budget,
            ))
        study.ranking = study.rankings[spec.priority]
    return study


def _locked(db, layout_id):
    row = db.scalar(select(Layout).where(Layout.id == layout_id).with_for_update())
    if not row:
        raise HTTPException(404, "배치를 찾을 수 없습니다.")
    return row


def register(app: FastAPI, db_dependency, get_or_404, storage, compiler: str) -> None:
    @app.post("/v1/layouts/{layout_id}/optimization/preview")
    def generate(layout_id: uuid.UUID, spec: OptimizationSpec, db: db_dependency) -> DesignStudy:
        return preview(db, get_or_404(db, Layout, layout_id), spec, compiler)

    @app.post("/v1/layouts/{layout_id}/optimization")
    def run(layout_id: uuid.UUID, body: StartOptimization, db: db_dependency) -> DesignStudy:
        layout = _locked(db, layout_id)
        study = preview(db, layout, body.spec, compiler)
        if study.fingerprint != body.fingerprint:
            raise HTTPException(409, "미리보기와 실행 조건이 다릅니다. 다시 설계하세요.")
        prior = _batches(db, layout_id, study.fingerprint)
        if prior:
            return _study(layout, prior)
        # 전체 회차를 선확인하고 모든 사본과 실행을 하나의 트랜잭션으로 등록한다.
        limit = simulation_usage.team_limit(db, lock=True)
        simulation_usage.check_capacity(db, limit, datetime.now(UTC), len(study.options) * REPEATS)
        for option in study.options:
            copy = Layout(event_id=layout.event_id, venue_version_id=layout.venue_version_id,
                          name=f"{layout.name[:50]} · {option.title}"[:100])
            copy.revisions.append(LayoutRevision(number=0, doc=option.layout.model_dump(mode="json"),
                                                 commands=[], actor={"kind": "agent"}))
            db.add(copy)
            db.flush()
            revision, frozen, _, trust = simulations._prepare_batch(db, compiler, copy, REPEATS, None, body.spec.plan)
            trust["optimization"] = {
                "source": str(layout_id), "fingerprint": study.fingerprint, "count": len(study.options),
                "geometry": _hash(layout.venue_version.geometry), "spec": body.spec.model_dump(mode="json"),
                "option": option.model_dump(include={"id", "title", "detail", "seats", "cost", "labor", "added"}),
            }
            simulations.enqueue_batch(db, storage, copy, revision, frozen, simulations.BEHAVIOR_MODEL_VERSION,
                                      [], trust, commit=False)
        db.commit()
        return _study(layout, _batches(db, layout_id, study.fingerprint))

    @app.get("/v1/layouts/{layout_id}/optimization")
    def read(layout_id: uuid.UUID, db: db_dependency, fingerprint: str | None = None) -> DesignStudy | None:
        layout = get_or_404(db, Layout, layout_id)
        if not fingerprint:
            latest = db.scalars(_query(layout_id).order_by(SimulationBatch.created_at.desc()).limit(1)).first()
            if not latest:
                return None
            fingerprint = latest.trust["optimization"]["fingerprint"]
        return _study(layout, _batches(db, layout_id, fingerprint))

    @app.post("/v1/layouts/{layout_id}/optimization/{batch_id}/apply")
    def apply(layout_id: uuid.UUID, batch_id: uuid.UUID, db: db_dependency) -> int:
        layout = _locked(db, layout_id)
        batch = get_or_404(db, SimulationBatch, batch_id)
        meta = (batch.trust or {}).get("optimization")
        if not meta or meta["source"] != str(layout_id) or batch.scenario_name == RERUN_SCENARIO:
            raise HTTPException(422, "이 원본에서 만든 후보만 적용할 수 있습니다.")
        study = _study(layout, _batches(db, layout_id, meta["fingerprint"]))
        if study.stale:
            raise HTTPException(409, "원본이나 도면이 변경됐습니다. 다시 설계하세요.")
        if not study.ranking or not any(r.id == meta["option"]["id"] and r.eligible for r in study.ranking.rows):
            raise HTTPException(422, "평가를 마치고 조건을 충족한 후보만 적용할 수 있습니다.")
        doc, venue = _source(db, layout, study.spec.revision)
        target = LayoutDoc.model_validate(batch.revision.doc)
        commands = [AddObject(op="add_object", object=o) for o in target.objects[len(doc.objects):]]
        updated = apply_commands(doc, commands, venue=venue)
        if updated != target or validate_layout(venue, updated).blocked:
            raise HTTPException(409, "배치 검증에 실패했습니다. 후보를 다시 생성하세요.")
        layout.head_number += 1
        layout.revisions.append(LayoutRevision(
            number=layout.head_number, doc=updated.model_dump(mode="json"),
            commands=[c.model_dump(mode="json") for c in commands], actor={"kind": "agent", "id": str(batch_id)},
        ))
        db.commit()
        return layout.head_number
