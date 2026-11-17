"""수요 계획, 사전 분석, 시뮬레이션 실행, 배치안 비교 API. 계산은 워커가 수행합니다."""

import hashlib
import re
import uuid
from datetime import datetime

from edt_domain.behavior import BehaviorParams
from edt_domain.capacity import PrecheckReport, precheck
from edt_domain.commands import CommandError
from edt_domain.layout_report import validate_layout
from edt_domain.results import compare_runs, count_sources
from edt_domain.scenario import ScenarioOp, apply_scenario
from edt_domain.schema import DemandPlan, LayoutDoc, VenueGeometry
from edt_domain.simulation_input import (
    ENGINE_VERSION,
    SimulationInput,
    default_demand,
    prepare_for_simulation,
)
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .event_models import Event, Layout, LayoutRevision
from .field_models import BehaviorModel
from .sim_models import DemandPlanRow, SimulationBatch, SimulationRun
from .storage import LocalStorage

BEHAVIOR_MODEL_VERSION = "template-default-0.1"
FIRST_SEED = 1001
DEFAULT_RUNS = 20
MIN_COMPARISON_PAIRS = 2
OK_STATUSES = ("succeeded", "degraded")
ACTIVE_STATUSES = ("queued", "running", "succeeded")
PLAYBACK_FILE = re.compile(r"^(manifest\.json|density\.bin|traj_\d{4}\.bin)$")
EXCLUDED_ANALYSES = ["emergency_evacuation", "legal_capacity"]


class DemandOut(BaseModel):
    doc: DemandPlan
    is_default: bool


class ScenarioIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    ops: list[ScenarioOp] = Field(min_length=1)


class BatchCreate(BaseModel):
    layout_id: uuid.UUID
    run_count: int = Field(default=DEFAULT_RUNS, ge=1, le=50)
    scenario: ScenarioIn | None = None


class RunOut(BaseModel):
    id: uuid.UUID
    seed: int
    status: str
    attempts: int
    progress: float
    error: str | None
    stuck_ratio: float | None
    metrics: dict | None
    finished_at: datetime | None


class BatchOut(BaseModel):
    id: uuid.UUID
    layout_id: uuid.UUID
    layout_name: str
    layout_revision: int
    status: str
    run_count: int
    completed_runs: int = 0
    stopped_early: bool = False
    created_at: datetime
    defaults_used: list[str]
    scenario_name: str | None
    cpu_seconds: float
    aggregate: dict | None
    trust: dict | None
    representative_run_id: uuid.UUID | None
    reused: bool = False
    runs: list[RunOut]


class BatchBrief(BaseModel):
    id: uuid.UUID
    layout_id: uuid.UUID
    layout_name: str
    layout_revision: int
    status: str
    run_count: int
    # 실제로 끝낸 회차 수. 결과가 안정돼 조기 종료하면 run_count(계획)보다 적습니다.
    completed_runs: int = 0
    stopped_early: bool = False
    created_at: datetime
    scenario_name: str | None


class ComparisonCreate(BaseModel):
    batch_a: uuid.UUID
    batch_b: uuid.UUID


class ComparisonOut(BaseModel):
    a: BatchBrief
    b: BatchBrief
    same_scenario: bool
    defaults_used_a: int
    defaults_used_b: int
    paired_seeds: int
    metrics: list[dict]


def _brief(batch: SimulationBatch) -> BatchBrief:
    return BatchBrief(
        id=batch.id,
        layout_id=batch.layout_id,
        layout_name=batch.revision.layout.name,
        layout_revision=batch.revision.number,
        status=batch.status,
        run_count=batch.run_count,
        completed_runs=sum(1 for r in batch.runs if r.status in OK_STATUSES),
        stopped_early=any(r.status == "skipped" for r in batch.runs),
        created_at=batch.created_at,
        scenario_name=batch.scenario_name,
    )


def _batch_out(batch: SimulationBatch, reused: bool = False) -> BatchOut:
    return BatchOut(
        **_brief(batch).model_dump(),
        defaults_used=batch.defaults_used,
        cpu_seconds=batch.cpu_seconds,
        aggregate=batch.aggregate,
        trust=batch.trust,
        representative_run_id=batch.representative_run_id,
        reused=reused,
        runs=[
            RunOut(
                id=r.id,
                seed=r.seed,
                status=r.status,
                attempts=r.attempts,
                progress=r.progress,
                error=r.error,
                stuck_ratio=r.stuck_ratio,
                metrics={k: v for k, v in r.metrics.items() if k != "slots"} if r.metrics else None,
                finished_at=r.finished_at,
            )
            for r in batch.runs
        ],
    )


def latest_behavior(db: Session, event_type: str) -> BehaviorModel | None:
    """같은 유형 행사에서 마지막으로 보정한 행동 모델입니다."""
    return db.scalars(select(BehaviorModel).where(BehaviorModel.event_type == event_type).order_by(BehaviorModel.created_at.desc())).first()


def behavior_params(model: BehaviorModel | None) -> BehaviorParams | None:
    return BehaviorParams.model_validate(model.params) if model else None


def behavior_note(model: BehaviorModel | None) -> str:
    if model is None:
        return "행동 모델은 행사 유형 템플릿이며 현장 보정 전입니다"
    source = model.calibrated_from.name if model.calibrated_from else "삭제된 행사"
    synthetic = " (합성 데이터로 보정)" if model.synthetic else ""
    return f"행동 모델은 '{source}' 행사에서 보정한 {model.version}{synthetic}이며 다른 행사로 검증하기 전입니다"


def behavior_trust(model: BehaviorModel | None) -> dict | None:
    if model is None:
        return None
    return {
        "version": model.version,
        "calibrated_from": model.calibrated_from.name if model.calibrated_from else None,
        "synthetic": model.synthetic,
    }


def _assumptions(defaults: list[str], demand_is_default: bool, scenario: str | None, behavior: BehaviorModel | None = None) -> list[str]:
    notes = [
        behavior_note(behavior),
        "문 유량은 공개 실험 범위에 맞춘 값입니다",
        "멈춰 선 사람을 지나가는 동작은 근사입니다",
    ]
    if defaults:
        notes.append(f"시설 {len(defaults)}곳은 처리 능력을 입력하지 않아 유형별 기본값을 썼습니다")
    if demand_is_default:
        notes.append("입장·퇴장 계획이 추정 기본값입니다")
    if scenario:
        notes.append(f"시나리오 적용: {scenario}")
    return notes


def enqueue_batch(
    db: Session,
    storage: LocalStorage,
    layout: Layout,
    revision: LayoutRevision,
    frozen: SimulationInput,
    behavior_version: str,
    scenario_ops: list[dict],
    trust: dict,
) -> BatchOut:
    """고정한 입력을 저장하고 회차 작업을 등록합니다. 같은 입력이 이미 실행 중이거나 끝났으면 그 묶음을 돌려줍니다."""
    payload = frozen.model_dump_json().encode("utf-8")
    digest = hashlib.sha256(payload).hexdigest()
    existing = db.scalars(
        select(SimulationBatch)
        .where(SimulationBatch.input_sha256 == digest, SimulationBatch.layout_id == layout.id, SimulationBatch.status.in_(ACTIVE_STATUSES))
        .order_by(SimulationBatch.created_at.desc())
    ).first()
    if existing is not None:
        return _batch_out(existing, reused=True)

    key = f"simulations/{digest}/input.json"
    storage.write_bytes(key, payload)
    documents = frozen.model_dump(mode="json", include={"venue", "layout", "demand"})
    batch = SimulationBatch(
        layout_revision_id=revision.id,
        layout_id=layout.id,
        behavior_model_version=behavior_version,
        engine_version=ENGINE_VERSION,
        compiler_version=frozen.compiler_version,
        run_count=len(frozen.seeds),
        input_uri=key,
        input_sha256=digest,
        defaults_used=frozen.defaults_used,
        scenario_name=frozen.scenario_name,
        scenario_ops=scenario_ops,
        trust={**trust, "input_sources": count_sources(documents), "run_count": len(frozen.seeds)},
        runs=[SimulationRun(seed=seed) for seed in frozen.seeds],
    )
    db.add(batch)
    db.commit()
    return _batch_out(batch)


def demand_of(db: Session, event: Event) -> tuple[DemandPlan, bool]:
    row = db.scalars(select(DemandPlanRow).where(DemandPlanRow.event_id == event.id)).first()
    if row is not None:
        return DemandPlan.model_validate(row.doc), False
    return default_demand(event.starts_at.strftime("%H:%M"), event.ends_at.strftime("%H:%M"), event.expected_participants, event.event_type), True


def head_revision(db: Session, layout: Layout) -> LayoutRevision:
    return db.scalars(select(LayoutRevision).where(LayoutRevision.layout_id == layout.id, LayoutRevision.number == layout.head_number)).one()


def precheck_layout(db: Session, layout: Layout) -> PrecheckReport:
    event = layout.event
    demand, _ = demand_of(db, event)
    behavior = behavior_params(latest_behavior(db, event.event_type))
    resolved, resolved_demand, _ = prepare_for_simulation(LayoutDoc.model_validate(head_revision(db, layout).doc), demand, behavior)
    return precheck(VenueGeometry.model_validate(event.venue_version.geometry), resolved, resolved_demand)


def simulation_blocker(layout: Layout) -> str | None:
    if layout.event.venue_version.fidelity_tier != "standard":
        return "Standard 등급 공간에서만 시뮬레이션을 실행할 수 있습니다"
    return None


def start_batch(
    db: Session, storage: LocalStorage, compiler_version: str, layout: Layout, run_count: int, scenario: ScenarioIn | None = None
) -> BatchOut:
    """배치안의 현재 리비전으로 반복 실행을 등록합니다. 입력이 잘못됐으면 HTTPException(422)입니다."""
    event = layout.event
    version = event.venue_version
    blocker = simulation_blocker(layout)
    if blocker:
        raise HTTPException(422, blocker)

    revision = head_revision(db, layout)
    geometry = VenueGeometry.model_validate(version.geometry)
    demand, demand_is_default = demand_of(db, event)
    model = latest_behavior(db, event.event_type)
    resolved, resolved_demand, defaults = prepare_for_simulation(LayoutDoc.model_validate(revision.doc), demand, behavior_params(model))
    scenario_name = scenario.name if scenario else None
    if scenario:
        try:
            resolved, resolved_demand = apply_scenario(resolved, resolved_demand, scenario.ops)
        except CommandError as error:
            raise HTTPException(422, str(error)) from error
    if not any(p.visit_probability for p in resolved_demand.profiles):
        raise HTTPException(422, "부스나 무대처럼 방문할 시설을 먼저 배치하세요")
    report = validate_layout(geometry, resolved)
    if report.blocked:
        first = next(i for i in report.issues if i.severity == "error")
        raise HTTPException(422, f"배치 오류를 먼저 해결하세요: {first.message}")

    frozen = SimulationInput(
        venue=geometry,
        layout=resolved,
        demand=resolved_demand,
        compiler_version=compiler_version,
        defaults_used=defaults,
        scenario_name=scenario_name,
        seeds=[FIRST_SEED + i for i in range(run_count)],
    )
    trust = {
        "venue_fidelity": version.fidelity_tier,
        "max_measurement_residual_m": (version.quality_report or {}).get("max_residual_m"),
        "assumptions": _assumptions(defaults, demand_is_default, scenario_name, model),
        "behavior_model_validated": False,
        "behavior_model": behavior_trust(model),
        "excluded_analyses": EXCLUDED_ANALYSES,
    }
    scenario_ops = [op.model_dump(mode="json") for op in scenario.ops] if scenario else []
    return enqueue_batch(db, storage, layout, revision, frozen, model.version if model else BEHAVIOR_MODEL_VERSION, scenario_ops, trust)


def compare_batches(a: SimulationBatch, b: SimulationBatch) -> ComparisonOut:
    """같은 시드끼리 짝지어 비교합니다. 참가자 도착과 방문 계획이 같아 배치안의 차이만 남습니다."""
    if a.status != "succeeded" or b.status != "succeeded":
        raise HTTPException(422, "완료된 실행끼리만 비교할 수 있습니다")
    by_seed = lambda batch: {r.seed: r.metrics for r in batch.runs if r.status in OK_STATUSES and r.metrics}
    result = compare_runs(by_seed(a), by_seed(b))
    if result["paired_seeds"] < MIN_COMPARISON_PAIRS:
        raise HTTPException(422, "비교하려면 같은 시드의 회차가 2개 이상 있어야 합니다")
    return ComparisonOut(
        a=_brief(a),
        b=_brief(b),
        same_scenario=a.scenario_ops == b.scenario_ops,
        defaults_used_a=len(a.defaults_used),
        defaults_used_b=len(b.defaults_used),
        **result,
    )


def batch_out(batch: SimulationBatch) -> BatchOut:
    return _batch_out(batch)


def register(app: FastAPI, db_dependency, get_or_404, storage: LocalStorage, compiler_version: str) -> None:

    @app.get("/v1/events/{event_id}/demand")
    def get_demand(event_id: uuid.UUID, db: db_dependency) -> DemandOut:
        doc, is_default = demand_of(db, get_or_404(db, Event, event_id))
        return DemandOut(doc=doc, is_default=is_default)

    @app.put("/v1/events/{event_id}/demand")
    def put_demand(event_id: uuid.UUID, body: DemandPlan, db: db_dependency) -> DemandOut:
        event = get_or_404(db, Event, event_id)
        row = db.scalars(select(DemandPlanRow).where(DemandPlanRow.event_id == event.id)).first()
        data = body.model_dump(mode="json")
        if row is None:
            db.add(DemandPlanRow(event_id=event.id, doc=data))
        else:
            row.doc = data
        db.commit()
        return DemandOut(doc=body, is_default=False)

    @app.get("/v1/layouts/{layout_id}/precheck")
    def layout_precheck(layout_id: uuid.UUID, db: db_dependency) -> PrecheckReport:
        return precheck_layout(db, get_or_404(db, Layout, layout_id))

    @app.post("/v1/simulation-batches", status_code=201)
    def create_batch(body: BatchCreate, db: db_dependency) -> BatchOut:
        return start_batch(db, storage, compiler_version, get_or_404(db, Layout, body.layout_id), body.run_count, body.scenario)

    @app.get("/v1/simulation-batches/{batch_id}")
    def get_batch(batch_id: uuid.UUID, db: db_dependency) -> BatchOut:
        return _batch_out(get_or_404(db, SimulationBatch, batch_id))

    @app.get("/v1/layouts/{layout_id}/simulation-batches")
    def list_batches(layout_id: uuid.UUID, db: db_dependency) -> list[BatchOut]:
        get_or_404(db, Layout, layout_id)
        rows = db.scalars(select(SimulationBatch).where(SimulationBatch.layout_id == layout_id).order_by(SimulationBatch.created_at.desc()).limit(10))
        return [_batch_out(b) for b in rows]

    @app.get("/v1/events/{event_id}/simulation-batches")
    def list_event_batches(event_id: uuid.UUID, db: db_dependency) -> list[BatchBrief]:
        get_or_404(db, Event, event_id)
        rows = db.scalars(
            select(SimulationBatch)
            .join(Layout, SimulationBatch.layout_id == Layout.id)
            .where(Layout.event_id == event_id, SimulationBatch.status == "succeeded")
            .order_by(SimulationBatch.created_at.desc())
            .limit(30)
        )
        return [_brief(b) for b in rows]

    @app.post("/v1/comparisons")
    def compare(body: ComparisonCreate, db: db_dependency) -> ComparisonOut:
        """같은 시드끼리 짝지어 비교합니다. 참가자 도착과 방문 계획이 같아 배치안의 차이만 남습니다."""
        return compare_batches(get_or_404(db, SimulationBatch, body.batch_a), get_or_404(db, SimulationBatch, body.batch_b))

    @app.get("/v1/simulation-runs/{run_id}/playback/{name}", response_class=FileResponse)
    def playback_file(run_id: uuid.UUID, name: str, db: db_dependency) -> FileResponse:
        run = get_or_404(db, SimulationRun, run_id)
        if run.trajectory_uri is None or not PLAYBACK_FILE.match(name):
            raise HTTPException(404, "재생 파일이 없습니다")
        path = storage.path(f"{run.trajectory_uri}/{name}")
        if not path.is_file():
            raise HTTPException(404, "재생 파일이 없습니다")
        media = "application/json" if name.endswith(".json") else "application/octet-stream"
        return FileResponse(path, media_type=media)
