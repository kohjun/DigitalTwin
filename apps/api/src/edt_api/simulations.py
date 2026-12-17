"""수요 계획, 사전 분석, 시뮬레이션 실행, 배치안 비교 API. 계산은 워커가 수행합니다."""

import hashlib
import json
import re
import uuid
from datetime import UTC, datetime

from edt_agent.operations_advisor import advise
from edt_agent.rehearsal import audit_summary, execution_input, plan_rehearsal
from edt_domain.behavior import BehaviorParams
from edt_domain.capacity import PrecheckReport, precheck
from edt_domain.event_plan import EventPlan, compile_event_plan
from edt_domain.results import compare_runs, count_sources
from edt_domain.scenario import ScenarioOp
from edt_domain.schema import DemandPlan, LayoutDoc, VenueGeometry
from edt_domain.simulation_input import (
    ENGINE_VERSION,
    SimulationInput,
    default_demand,
    prepare_for_simulation,
)
from edt_domain.space_project import EventSetup, SpaceProject, environment_of
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import simulation_usage
from .event_models import Event, Layout, LayoutRevision
from .field_models import BehaviorModel
from .sim_models import DemandPlanRow, SimulationBatch, SimulationRun
from .storage import LocalStorage, workspace_key

BEHAVIOR_MODEL_VERSION = "template-default-0.1"
FIRST_SEED = 1001
DEFAULT_RUNS = 20
MIN_COMPARISON_PAIRS = 1
OK_STATUSES = ("succeeded", "degraded")
ACTIVE_STATUSES = ("queued", "running", "succeeded")
PLAYBACK_FILE = re.compile(r"^(manifest\.json|density\.bin|traj_\d{4}\.bin)$")
EXCLUDED_ANALYSES = ["emergency_evacuation", "legal_capacity"]
PAIRED_REHEARSAL = "paired_rehearsal"


def event_batch_filter():
    # A comparison temporarily replaces the actual event's demand, staff and stations.
    return SimulationBatch.trust[PAIRED_REHEARSAL]["fingerprint"].as_string().is_(None)


def require_event_batch(batch: SimulationBatch) -> None:
    if (batch.trust or {}).get(PAIRED_REHEARSAL):
        raise HTTPException(422, "가상 접수 리허설입니다. 행사 운영 설정으로 실행한 결과를 선택하세요.")


class DemandOut(BaseModel):
    doc: DemandPlan
    is_default: bool
    revision: str

    @classmethod
    def from_doc(cls, doc: DemandPlan, is_default: bool):
        # JSONB reorders nested map keys on storage. Equivalent plans need the same token.
        canonical = json.dumps(doc.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
        return cls(doc=doc, is_default=is_default, revision=hashlib.sha256(canonical.encode()).hexdigest())


class ScenarioIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    ops: list[ScenarioOp] = Field(min_length=1)


class BatchCreate(BaseModel):
    layout_id: uuid.UUID
    run_count: int = Field(default=DEFAULT_RUNS, ge=1, le=50)
    scenario: ScenarioIn | None = None
    event_plan: EventPlan | None = None
    preview_hash: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class Alternative(BaseModel):
    title: str
    detail: str
    request: BatchCreate
    participants: int
    staff_count: int


class PlanPreview(BaseModel):
    preview_hash: str
    demand: DemandPlan
    capacity: PrecheckReport
    staff_count: int
    guide_count: int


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
    scenario_ops: list[ScenarioOp] = Field(default_factory=list)
    event_id: uuid.UUID | None = None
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


class Advice(BaseModel):
    verdict: str
    headline: str
    reasons: list[str]
    actions: list[str]
    paired_seeds: int


class ComparisonOut(BaseModel):
    participants_a: int | None
    participants_b: int | None
    staff_a: int | None
    staff_b: int | None
    advice: Advice
    layout_changes: list[str]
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
        event_id=batch.revision.layout.event_id,
        scenario_ops=batch.scenario_ops,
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
    *, commit: bool = True, clean_reuse: bool = False,
) -> BatchOut:
    """고정한 입력을 저장하고 회차 작업을 등록합니다. 같은 입력이 이미 실행 중이거나 끝났으면 그 묶음을 돌려줍니다."""
    payload = frozen.model_dump_json().encode("utf-8")
    digest = hashlib.sha256(payload).hexdigest()
    team_limit = simulation_usage.team_limit(db, lock=True)
    query = select(SimulationBatch).where(
        SimulationBatch.input_sha256 == digest, SimulationBatch.layout_revision_id == revision.id,
        SimulationBatch.layout_id == layout.id, SimulationBatch.behavior_model_version == behavior_version,
        SimulationBatch.engine_version == ENGINE_VERSION,
        SimulationBatch.status.in_(ACTIVE_STATUSES),
    )
    if calibration := trust.get("reception_calibration"):
        # A fit can converge on identical inputs for two different frozen predictions.
        # Keep the provenance attached to its own prediction and measurement mode.
        query = query.where(SimulationBatch.trust["reception_calibration"].contains(calibration))
    if clean_reuse:
        query = query.where(~SimulationBatch.runs.any(SimulationRun.status.in_(("degraded", "failed", "skipped"))))
    existing = db.scalars(query.order_by(SimulationBatch.created_at.desc())).first()
    if existing is not None:
        return _batch_out(existing, reused=True)

    admitted_at = datetime.now(UTC)
    simulation_usage.check_capacity(db, team_limit, admitted_at, len(frozen.seeds))
    key = workspace_key(db, f"simulations/{digest}/input.json")
    storage.write_bytes(key, payload)
    documents = frozen.model_dump(mode="json", include={"venue", "layout", "demand"})
    batch = SimulationBatch(
        created_at=admitted_at,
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
    if commit:
        db.commit()
    else:
        db.flush()
    return _batch_out(batch)


def _initial_demand(event: Event) -> DemandPlan:
    start = event.starts_at.strftime("%H:%M")
    end = event.ends_at.strftime("%H:%M")
    # Older API clients could save an event entirely within the first minute of the day.
    # There is no earlier slot available. Keep that legacy event editable on the minute grid.
    if start == end == "00:00":
        end = "00:01"
    return default_demand(start, end, event.expected_participants, event.event_type)


def demand_of(db: Session, event: Event) -> tuple[DemandPlan, bool]:
    row = db.scalar(select(DemandPlanRow).where(DemandPlanRow.event_id == event.id))
    return (DemandPlan.model_validate(row.doc), False) if row else (_initial_demand(event), True)


def head_revision(db: Session, layout: Layout) -> LayoutRevision:
    return db.scalars(select(LayoutRevision).where(LayoutRevision.layout_id == layout.id, LayoutRevision.number == layout.head_number)).one()


def precheck_layout(db: Session, layout: Layout) -> PrecheckReport:
    event = layout.event
    if event is None:
        raise HTTPException(422, "운영 예측에 사용할 행사를 먼저 만드세요")
    demand, _ = demand_of(db, event)
    behavior = behavior_params(latest_behavior(db, event.event_type))
    resolved, resolved_demand, _ = prepare_for_simulation(LayoutDoc.model_validate(head_revision(db, layout).doc), demand, behavior)
    return precheck(VenueGeometry.model_validate(event.venue_version.geometry).on_floor(resolved.floor_id), resolved, resolved_demand)


def simulation_blocker(layout: Layout) -> str | None:
    if layout.event_id is None:
        return "운영 예측에 사용할 행사를 먼저 만드세요"
    if layout.venue_version.fidelity_tier != "standard":
        return "Standard 등급 공간에서만 시뮬레이션을 실행할 수 있습니다"
    return None


def _prepare_batch(
    db: Session, compiler_version: str, layout: Layout, run_count: int,
    scenario: ScenarioIn | None, event_plan: EventPlan | None,
):
    """미리보기와 실행에서 같은 배치 판본과 행사 조건을 검증한다."""
    event = layout.event
    version = layout.venue_version
    blocker = simulation_blocker(layout)
    if blocker:
        raise HTTPException(422, blocker)

    revision = head_revision(db, layout)
    geometry = VenueGeometry.model_validate(version.geometry)
    scenario_name = scenario.name if scenario else None
    try:
        doc = LayoutDoc.model_validate(revision.doc)
        if event_plan:
            doc, demand = compile_event_plan(event_plan, doc)
            demand_is_default = True
            # 행사 원본의 보정값을 다른 행사 유형에 적용하지 않는다.
            model = None
            names = {"party": "기업 파티", "wedding": "결혼식", "exhibition": "전시회",
                     "sports": "체육대회", "festival": "야외 축제"}
            label = names[event_plan.kind]
            scenario_name = f"{label} · {scenario_name}"[:100] if scenario_name else label
        else:
            demand, demand_is_default = demand_of(db, event)
            model = latest_behavior(db, event.event_type)
        project = SpaceProject(
            project_id=str(layout.id), name=layout.name, revision=revision.number,
            environment=environment_of(geometry), venue=geometry, layout=doc,
            event=EventSetup(name=event.name, demand=demand, seeds=[FIRST_SEED + i for i in range(run_count)]),
        )
        report = plan_rehearsal(
            project, compiler_version=compiler_version, behavior=behavior_params(model),
            scenario_name=scenario_name, ops=scenario.ops if scenario else None,
        )
        if report["status"] == "failed":
            raise HTTPException(500, "행사 준비 작업에 실패했습니다. 실행은 등록되지 않았습니다.")
        frozen = execution_input(report)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    trust = {
        "venue_fidelity": version.fidelity_tier,
        "staff_count": len(frozen.layout.staff),
        "geometry_hash": hashlib.sha256(geometry.model_dump_json().encode()).hexdigest(),
        "demand_hash": hashlib.sha256(demand.model_dump_json().encode()).hexdigest(),
        "max_measurement_residual_m": (version.quality_report or {}).get("max_residual_m"),
        "assumptions": _assumptions(frozen.defaults_used, demand_is_default, scenario_name, model),
        "rehearsal": audit_summary(report),
        "behavior_model_validated": False,
        "behavior_model": behavior_trust(model),
        "excluded_analyses": EXCLUDED_ANALYSES,
    }
    if event_plan:
        trust["event_plan"] = event_plan.model_dump(mode="json")
        trust["assumptions"].append("행사 유형별 방문 성향과 집결 비율은 추정값입니다")
    return revision, frozen, model, trust


def _preview_hash(revision: LayoutRevision, frozen: SimulationInput) -> str:
    return hashlib.sha256(f"{revision.number}:{frozen.model_dump_json()}".encode()).hexdigest()


def start_batch(
    db: Session, storage: LocalStorage, compiler_version: str, layout: Layout, run_count: int,
    scenario: ScenarioIn | None = None, event_plan: EventPlan | None = None, preview_hash: str | None = None,
) -> BatchOut:
    revision, frozen, model, trust = _prepare_batch(db, compiler_version, layout, run_count, scenario, event_plan)
    if preview_hash is not None and preview_hash != _preview_hash(revision, frozen):
        raise HTTPException(409, "배치 또는 행사 조건이 변경됐습니다. 다시 미리보기 하세요.")
    scenario_ops = [op.model_dump(mode="json") for op in scenario.ops] if scenario else []
    return enqueue_batch(db, storage, layout, revision, frozen, model.version if model else BEHAVIOR_MODEL_VERSION, scenario_ops, trust)


def alternatives(db: Session, compiler: str, batch: SimulationBatch) -> list[Alternative]:
    """원래 조건을 재현할 수 있을 때만 검토용 입력을 만든다. 실행은 기존 등록 API에서 처리한다."""
    require_event_batch(batch)
    if batch.status != "succeeded":
        raise HTTPException(422, "완료된 실행에서 대안을 만들 수 있습니다.")
    layout = batch.revision.layout
    stale = "배치 또는 행사 조건이 변경됐습니다. 편집기에서 기준안을 다시 실행하세요."
    if batch.layout_revision_id != head_revision(db, layout).id or batch.compiler_version != compiler:
        raise HTTPException(409, stale)
    raw = (batch.trust or {}).get("event_plan")
    plan = EventPlan.model_validate(raw) if raw else None
    base = ScenarioIn(name="기준안", ops=batch.scenario_ops) if batch.scenario_ops else None
    revision, frozen, _, _ = _prepare_batch(db, compiler, layout, batch.run_count, base, plan)
    original = frozen.model_copy(update={"scenario_name": batch.scenario_name})
    if hashlib.sha256(original.model_dump_json().encode()).hexdigest() != batch.input_sha256:
        raise HTTPException(409, stale)
    options = []

    def preview(title: str, detail: str, op: dict | None, count: int) -> bool:
        scenario = ScenarioIn(name=title[:100], ops=[*batch.scenario_ops, op]) if op else base
        try:
            _, candidate, _, _ = _prepare_batch(db, compiler, layout, count, scenario, plan)
        except HTTPException as exc:
            if exc.status_code == 422 and op:
                return False
            raise
        if op and candidate.demand == frozen.demand and candidate.layout == frozen.layout:
            return False
        options.append(Alternative(
            title=title, detail=detail, participants=candidate.demand.total_participants,
            staff_count=len(candidate.layout.staff),
            request=BatchCreate(layout_id=layout.id, run_count=count, event_plan=plan, scenario=scenario,
                                preview_hash=_preview_hash(revision, candidate)),
        ))
        return True

    count = min(3, batch.run_count)
    if batch.run_count < 3:
        preview("기준안 3회 반복", "추천에 필요한 회차를 확보합니다. 완료 후 새 기준안에서 대안을 선택하세요.", None, 3)
    stats = (batch.aggregate or {}).get("objects", {})

    def wait(item):
        return (stats.get(item.id, {}).get("wait_mean_s") or {}).get("mean", 0)

    for item in sorted(frozen.layout.objects, key=wait, reverse=True):
        if not item.service or item.service.mode != "servers":
            continue
        if preview(f"{item.label} 인력 +1명",
                   (f"기준 평균 대기 {wait(item):.0f}초. " if wait(item) else "")
                   + "기존 창구가 모두 운영 중이면 임시 창구도 1개 추가합니다.",
                   {"op": "add_service_staff", "object_id": item.id}, count):
            break
    for factor, label in [(0.8, "20% 감소"), (1.3, "30% 증가")]:
        preview(f"참가자 {label}", "입장 인원을 바꿔 혼잡과 100명당 이탈을 비교합니다.",
                {"op": "scale_participants", "factor": factor}, count)
    return options


def layout_changes(a: dict, b: dict) -> list[str]:
    before, after = ({o["id"]: o for o in doc.get("objects", [])} for doc in (a, b))
    changes = []
    for key in sorted(before.keys() | after.keys()):
        left, right = before.get(key), after.get(key)
        if not left or not right:
            changes.append(f"{(right or left)['label']} · {'추가' if right else '삭제'}")
        else:
            fields = [label for prop, label in (("type", "종류"), ("footprint", "위치·크기·방향"),
                      ("seat_count", "좌석 수"), ("blocks_walking", "통행"), ("service", "운영 설정"))
                      if left.get(prop) != right.get(prop)]
            if fields:
                changes.append(f"{right['label']} · {', '.join(fields)} 변경")
    return changes


def archived_input(batch: SimulationBatch, storage: LocalStorage) -> SimulationInput:
    try:
        payload = storage.read_verified(batch.input_uri, batch.input_sha256)
    except FileNotFoundError as error:
        raise HTTPException(409, "실행 입력 파일이 없습니다. 기준안을 다시 실행하세요.") from error
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    return SimulationInput.model_validate_json(payload)


def compare_batches(a: SimulationBatch, b: SimulationBatch, storage: LocalStorage) -> ComparisonOut:
    """동일 행사의 공통 시드만 짝짓고 비교를 방해하는 조건을 별도 표시한다."""
    require_event_batch(a)
    require_event_batch(b)
    if a.status != "succeeded" or b.status != "succeeded":
        raise HTTPException(422, "완료된 실행끼리만 비교할 수 있습니다")
    if a.id == b.id or not a.revision.layout.event_id or a.revision.layout.event_id != b.revision.layout.event_id:
        raise HTTPException(422, "같은 행사에서 서로 다른 실행을 선택하세요.")
    left, right = ({r.seed: r.metrics for r in batch.runs if r.status in OK_STATUSES and r.metrics} for batch in (a, b))
    result = compare_runs(left, right)
    if result["paired_seeds"] < MIN_COMPARISON_PAIRS:
        raise HTTPException(422, "두 실행에 공통으로 완료된 유효 회차가 없습니다.")
    ta, tb = a.trust or {}, b.trust or {}
    same = a.scenario_ops == b.scenario_ops and ta.get("event_plan") == tb.get("event_plan")
    layouts = a.revision.doc, b.revision.doc
    if ta.get("operations_variant") or tb.get("operations_variant"):
        # Operations studies move furniture and change admissions in an archived input
        # while retaining the live editor's revision number.
        first, second = archived_input(a, storage), archived_input(b, storage)
        layouts = first.layout.model_dump(), second.layout.model_dump()
        same = (first.demand == second.demand and first.layout.staff == second.layout.staff
                and {o.id: o.service for o in first.layout.objects if o.service}
                == {o.id: o.service for o in second.layout.objects if o.service})
    risks = []
    if (a.engine_version, a.compiler_version, a.behavior_model_version) != (b.engine_version, b.compiler_version, b.behavior_model_version):
        risks.append("계산 엔진이나 행동 모델 버전이 다릅니다.")
    if not ta.get("geometry_hash") or ta.get("geometry_hash") != tb.get("geometry_hash"):
        risks.append("동일한 공간 도면인지 확인할 수 없습니다.")
    if not ta.get("demand_hash") or ta.get("demand_hash") != tb.get("demand_hash"):
        risks.append("기준 수요와 시간표가 같은지 확인할 수 없습니다.")
    if set(a.defaults_used) != set(b.defaults_used):
        risks.append("운영 기본값이 적용된 시설이 다릅니다.")
    if any(r.status in ("degraded", "failed") for batch in (a, b) for r in batch.runs):
        risks.append("실패했거나 보행 문제가 있는 회차가 포함됐습니다.")
    if not same and a.layout_revision_id != b.layout_revision_id:
        risks.append("배치와 운영 조건이 함께 바뀌었습니다.")
    return ComparisonOut(
        a=_brief(a), b=_brief(b), same_scenario=same,
        participants_a=next(iter(left.values())).get("participants"),
        participants_b=next(iter(right.values())).get("participants"),
        staff_a=ta.get("staff_count"), staff_b=tb.get("staff_count"),
        layout_changes=layout_changes(*layouts),
        advice=Advice(**advise(left, right, confounds=risks)),
        defaults_used_a=len(a.defaults_used), defaults_used_b=len(b.defaults_used), **result,
    )


def batch_out(batch: SimulationBatch) -> BatchOut:
    return _batch_out(batch)


def register(app: FastAPI, db_dependency, get_or_404, storage: LocalStorage, compiler_version: str) -> None:

    @app.get("/v1/events/{event_id}/demand")
    def get_demand(event_id: uuid.UUID, db: db_dependency) -> DemandOut:
        doc, is_default = demand_of(db, get_or_404(db, Event, event_id))
        return DemandOut.from_doc(doc, is_default)

    @app.put("/v1/events/{event_id}/demand")
    def put_demand(event_id: uuid.UUID, body: DemandPlan, db: db_dependency,
                   expected_revision: str | None = Query(None, pattern=r"^[0-9a-f]{64}$")) -> DemandOut:
        # Match the Joinus editor's lock for existing documents. The first save
        # locks the parent, then checks again in case another editor inserted it.
        lookup = select(DemandPlanRow).where(DemandPlanRow.event_id == event_id).with_for_update()
        row = db.scalar(lookup)
        if row is None:
            event = db.get(Event, event_id, with_for_update=True)
            if event is None:
                raise HTTPException(404, "찾을 수 없습니다")
            row = db.scalar(lookup)
        doc = DemandPlan.model_validate(row.doc) if row else _initial_demand(event)
        current = DemandOut.from_doc(doc, row is None)
        submitted = DemandOut.from_doc(body, False)
        if row is not None and current.revision == submitted.revision:
            return current
        if expected_revision is not None and current.revision != expected_revision:
            raise HTTPException(409, "다른 담당자가 먼저 참가자 계획을 저장했습니다.")
        data = body.model_dump(mode="json")
        if row is None:
            db.add(DemandPlanRow(event_id=event_id, doc=data))
        else:
            row.doc = data
        db.commit()
        return submitted

    @app.get("/v1/layouts/{layout_id}/precheck")
    def layout_precheck(layout_id: uuid.UUID, db: db_dependency) -> PrecheckReport:
        return precheck_layout(db, get_or_404(db, Layout, layout_id))

    @app.post("/v1/simulation-batches/preview")
    def preview_batch(body: BatchCreate, db: db_dependency) -> PlanPreview:
        revision, frozen, _, trust = _prepare_batch(
            db, compiler_version, get_or_404(db, Layout, body.layout_id),
            body.run_count, body.scenario, body.event_plan,
        )
        return PlanPreview(
            preview_hash=_preview_hash(revision, frozen), demand=frozen.demand,
            capacity=trust["rehearsal"]["capacity"], staff_count=len(frozen.layout.staff),
            guide_count=sum(s.role == "guide" for s in frozen.layout.staff),
        )

    @app.post("/v1/simulation-batches", status_code=201)
    def create_batch(body: BatchCreate, db: db_dependency) -> BatchOut:
        return start_batch(db, storage, compiler_version, get_or_404(db, Layout, body.layout_id), body.run_count, body.scenario, body.event_plan, body.preview_hash)

    @app.get("/v1/simulation-batches/{batch_id}")
    def get_batch(batch_id: uuid.UUID, db: db_dependency) -> BatchOut:
        return _batch_out(get_or_404(db, SimulationBatch, batch_id))

    @app.get("/v1/simulation-batches/{batch_id}/alternatives")
    def preview_alternatives(batch_id: uuid.UUID, db: db_dependency) -> list[Alternative]:
        return alternatives(db, compiler_version, get_or_404(db, SimulationBatch, batch_id))

    @app.get("/v1/layouts/{layout_id}/simulation-batches")
    def list_batches(layout_id: uuid.UUID, db: db_dependency) -> list[BatchOut]:
        get_or_404(db, Layout, layout_id)
        rows = db.scalars(select(SimulationBatch).where(
            SimulationBatch.layout_id == layout_id, event_batch_filter(),
            SimulationBatch.trust["operations_variant"].as_string().is_(None)
        ).order_by(SimulationBatch.created_at.desc()).limit(10))
        return [_batch_out(b) for b in rows]

    @app.get("/v1/events/{event_id}/simulation-batches")
    def list_event_batches(event_id: uuid.UUID, db: db_dependency) -> list[BatchBrief]:
        get_or_404(db, Event, event_id)
        rows = db.scalars(
            select(SimulationBatch)
            .join(Layout, SimulationBatch.layout_id == Layout.id)
            .where(Layout.event_id == event_id, SimulationBatch.status == "succeeded", event_batch_filter(),
                   SimulationBatch.trust["operations_variant"].as_string().is_(None))
            .order_by(SimulationBatch.created_at.desc())
            .limit(30)
        )
        return [_brief(b) for b in rows]

    @app.post("/v1/comparisons")
    def compare(body: ComparisonCreate, db: db_dependency) -> ComparisonOut:
        """같은 행사의 공통 시드를 짝지어 운영 대안을 비교합니다."""
        return compare_batches(get_or_404(db, SimulationBatch, body.batch_a), get_or_404(db, SimulationBatch, body.batch_b), storage)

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
