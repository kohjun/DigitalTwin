"""Compare operating changes against one archived event run with paired random seeds."""

import hashlib
import math
import uuid
from datetime import UTC, datetime
from itertools import combinations
from statistics import mean
from typing import Literal

from edt_agent.operations_advisor import advise
from edt_domain.commands import CommandError
from edt_domain.layout_report import validate_layout
from edt_domain.scenario import AddServiceStaff, apply_scenario
from edt_domain.schema import Bin, DemandPlan, clock_to_s
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from . import simulation_usage, simulations
from .sim_models import SimulationBatch

OptionKey = Literal["baseline", "staff", "arrival", "furniture"]
REPEATS = 3


class OperationsOption(BaseModel):
    key: OptionKey
    title: str
    detail: str
    status: Literal["preview", "unavailable", "queued", "running", "succeeded", "failed", "degraded"]
    batch_id: uuid.UUID | None = None
    completed: int = 0
    wait_s: float | None = None
    queue_peak: float | None = None
    density: float | None = None
    participants: int
    staff_count: int


class OperationsStudy(BaseModel):
    baseline_id: uuid.UUID
    fingerprint: str
    status: Literal["preview", "running", "complete", "failed"] = "preview"
    repeats: int = REPEATS
    additional_runs: int = 0
    options: list[OperationsOption]
    recommended_key: OptionKey | None = None
    headline: str = "같은 참가자와 시드로 운영안을 비교합니다."
    reasons: list[str] = Field(default_factory=list)
    paired_seeds: int = 0


class StartOperationsStudy(BaseModel):
    fingerprint: str = Field(pattern=r"^[0-9a-f]{64}$")


def _spread(demand: DemandPlan) -> tuple[DemandPlan | None, str]:
    """Evenly distribute the same arrivals within opening hours, extending at most 15 minutes."""
    bins = [b for b in demand.arrival.bins if b.count]
    if not bins or sum(b.count for b in bins) != demand.total_participants:
        return None, "입장 구간의 합계와 참가 인원이 일치해야 합니다."
    start = clock_to_s(demand.arrival.gate_open)
    last = max(clock_to_s(b.end) for b in bins)
    departure = min(clock_to_s(b.start) for b in demand.departure.bins if b.count)
    end = max(last, min(last + 15 * 60, departure))
    if end <= start or demand.total_participants < 2:
        return None, "입장을 분산할 시간과 두 명 이상의 참가자가 필요합니다."

    def clock(seconds):
        return f"{seconds // 3600:02}:{seconds // 60 % 60:02}"

    # Compare rates on each occupied interval, including overlaps and gaps.
    boundaries = sorted({start, end, *(clock_to_s(v) for b in bins for v in (b.start, b.end))})
    rate = demand.total_participants / (end - start)
    rates = [
        (b.count / (clock_to_s(b.end) - clock_to_s(b.start)), clock_to_s(b.start), clock_to_s(b.end))
        for b in bins
        if clock_to_s(b.end) > clock_to_s(b.start)
    ]
    if all(
        math.isclose(sum(r for r, left, right in rates if left <= t < right), rate if start <= t < end else 0)
        for t in boundaries[:-1]
    ):
        return None, "현재 인원이 이미 가능한 입장 시간에 고르게 분산되어 있습니다."
    window = Bin(start=clock(start), end=clock(end), count=demand.total_participants)
    arrival = demand.arrival.model_copy(update={"bins": [window], "source": "estimated"})
    return demand.model_copy(
        update={"arrival": arrival}
    ), f"{window.start}~{window.end}에 {window.count}명 도착을 균등 배분합니다."


def _reception(frozen, batch):
    stations = (batch.aggregate or {}).get("objects", {})
    counters = sorted(
        (item for item in frozen.layout.objects if item.type == "reception"),
        key=lambda item: (stations.get(item.id, {}).get("wait_mean_s") or {}).get("mean", 0),
        reverse=True,
    )
    reason = "이 배치에 접수대가 없습니다."
    for item in counters:
        try:
            layout, _ = apply_scenario(
                frozen.layout, frozen.demand, [AddServiceStaff(op="add_service_staff", object_id=item.id)]
            )
        except CommandError as exc:
            reason = str(exc)
            continue
        review = validate_layout(frozen.venue.on_floor(layout.floor_id), layout)
        if review.blocked:
            reason = f"{item.label}에 추가 인력을 배치하면 도면의 배치 조건을 충족하지 않습니다."
            continue
        return frozen.model_copy(
            update={"layout": layout}
        ), f"{item.label}의 전담 인력을 1명 늘립니다. 창구가 모두 배정됐다면 임시 창구도 1개 필요합니다."
    return None, reason


def _metrics(batch, seeds):
    return {
        r.seed: r.metrics for r in batch.runs if r.seed in seeds and r.status == "succeeded" and r.metrics
    }


def _measure(option, rows):
    option.completed = len(rows)
    option.wait_s = option.queue_peak = option.density = None
    if len(rows) == REPEATS:
        for field, key in (
            ("wait_s", "wait_mean_s"),
            ("queue_peak", "queue_peak_max"),
            ("density", "peak_density_pm2"),
        ):
            values = [row.get(key) for row in rows.values()]
            if all(isinstance(v, (int, float)) and math.isfinite(v) and v >= 0 for v in values):
                setattr(option, field, mean(values))


def _check_engine(batch, compiler):
    if batch.compiler_version != compiler or batch.engine_version != simulations.ENGINE_VERSION:
        raise HTTPException(409, "실행 엔진이 변경됐습니다. 현재 버전에서 기준안을 다시 실행하세요.")


def _plan(batch, storage, compiler):
    from .operations_furniture import furniture_alternative

    if batch.status != "succeeded" or (batch.trust or {}).get("operations_variant"):
        raise HTTPException(422, "완료한 기준 시뮬레이션에서 운영안을 비교할 수 있습니다.")
    _check_engine(batch, compiler)
    frozen = simulations.archived_input(batch, storage)
    # Select the first planned seeds without cherry-picking successful outcomes.
    seeds = list(dict.fromkeys(frozen.seeds))[:REPEATS]
    if not seeds:
        raise HTTPException(409, "기준 실행의 난수 시드를 확인할 수 없습니다.")
    while len(seeds) < REPEATS:
        seeds.append(max(seeds) + 1)
    original = frozen.model_copy(update={"seeds": seeds})
    staff, staff_detail = _reception(original, batch)
    demand, arrival_detail = _spread(original.demand)
    layout, furniture_detail = furniture_alternative(original.layout, original.venue)
    candidates = [
        ("baseline", "기준 운영", "저장한 기준 실행의 참가자, 배치와 운영 조건을 사용합니다.", original),
        ("staff", "접수 인력 증원", staff_detail, staff),
        (
            "arrival",
            "입장 시간 분산",
            arrival_detail,
            original.model_copy(update={"demand": demand}) if demand else None,
        ),
        (
            "furniture",
            "가구 재배치",
            furniture_detail,
            original.model_copy(update={"layout": layout}) if layout else None,
        ),
    ]
    options, inputs = [], {}
    digest = hashlib.sha256(f"study-v1/{batch.id}/{batch.input_sha256}".encode())
    for key, title, detail, candidate in candidates:
        option = OperationsOption(
            key=key,
            title=title,
            detail=detail,
            status="preview" if candidate else "unavailable",
            participants=original.demand.total_participants,
            staff_count=len((candidate or original).layout.staff),
        )
        if candidate:
            candidate = candidate.model_copy(update={"scenario_name": f"{title} · 기준 {str(batch.id)[:8]}"})
            inputs[key] = candidate
            digest.update(candidate.model_dump_json().encode())
        if key == "baseline":
            rows = _metrics(batch, seeds)
            if len(rows) == REPEATS:
                option.batch_id, option.status = batch.id, "succeeded"
                _measure(option, rows)
        options.append(option)
    study = OperationsStudy(
        baseline_id=batch.id,
        fingerprint=digest.hexdigest(),
        options=options,
        additional_runs=REPEATS * sum(o.status == "preview" for o in options),
    )
    if all(o.status == "unavailable" for o in options[1:]):
        study.additional_runs = 0
        study.headline = "현재 조건에서 시험할 운영 대안이 없습니다."
    return study, inputs, seeds


def _recommend(study, runs):
    """Only recommend a candidate if it wins against every other available candidate."""
    options = [o for o in study.options if o.key in runs]
    study.paired_seeds = len(set.intersection(*(set(runs[o.key]) for o in options)))
    wins = {o.key: [] for o in options}
    baseline_findings = []
    for left, right in combinations(options, 2):
        result = advise(runs[left.key], runs[right.key], confounds=[])
        findings = [
            reason.replace("A안", left.title)
            .replace("B안", right.title)
            .replace("B−A", f"{right.title}−{left.title}")
            for reason in result["reasons"]
        ]
        if left.key == "baseline":
            baseline_findings.append((right.title, findings))
        if result["verdict"] in ("a", "b"):
            winner = left if result["verdict"] == "a" else right
            wins[winner.key].append(findings[0])
    for option in options:
        if len(options) > 1 and len(wins[option.key]) == len(options) - 1:
            study.recommended_key = option.key
            study.headline = (
                f"우선 검토할 운영안은 {option.title}입니다."
                if option.key != "baseline"
                else "기준 운영을 유지하세요."
            )
            study.reasons = wins[option.key]
            return
    study.headline = "모든 대안을 앞선 운영안이 없습니다."
    # Each available alternative keeps its evidence, including competing benefits
    # (shorter queue vs later entry) and specific missing measurements.
    study.reasons = [f"{title} 비교 · {' '.join(findings[:2])}" for title, findings in baseline_findings]


def _saved(db, record):
    study = OperationsStudy.model_validate(record["study"])
    runs = {}
    for option in study.options:
        if option.batch_id is None:
            continue
        batch = db.get(SimulationBatch, option.batch_id)
        if batch is None:
            raise HTTPException(409, "등록된 운영안의 실행 기록을 찾을 수 없습니다.")
        rows = _metrics(batch, record["seeds"])
        _measure(option, rows)
        option.status = batch.status
        if option.status == "succeeded" and len(rows) < REPEATS:
            option.status = "degraded"
        runs[option.key] = rows
    active = any(o.status in {"queued", "running"} for o in study.options)
    retry = [o for o in study.options if o.status in {"failed", "degraded"}]
    study.additional_runs = len(retry) * REPEATS if not active else 0
    if active:
        study.status, study.headline = "running", "같은 시드로 운영안을 실행하고 있습니다."
    elif retry:
        study.status = "failed"
        study.headline = (
            "보행 미완료 회차가 있어 추천을 보류했습니다. 배치와 출입 동선을 점검하세요."
            if any(o.status == "degraded" for o in retry)
            else "실행 실패로 비교를 마치지 못했습니다. 실패한 안을 다시 실행하세요."
        )
    else:
        study.status = "complete"
        _recommend(study, runs)
    return study


def register(app: FastAPI, db_dependency, get_or_404, storage, compiler: str) -> None:
    path = "/v1/simulation-batches/{batch_id}/operations-study"

    @app.get(path)
    def read_operations_study(batch_id: uuid.UUID, db: db_dependency) -> OperationsStudy:
        batch = get_or_404(db, SimulationBatch, batch_id)
        simulations.require_event_batch(batch)
        record = (batch.trust or {}).get("operations_study")
        return _saved(db, record) if record else _plan(batch, storage, compiler)[0]

    @app.post(path)
    def start_operations_study(
        batch_id: uuid.UUID, body: StartOperationsStudy, db: db_dependency
    ) -> OperationsStudy:
        batch = db.scalar(select(SimulationBatch).where(SimulationBatch.id == batch_id).with_for_update())
        if not batch:
            raise HTTPException(404, "기준 실행을 찾을 수 없습니다.")
        simulations.require_event_batch(batch)
        record = (batch.trust or {}).get("operations_study")
        if record:
            study = _saved(db, record)
            if study.fingerprint != body.fingerprint:
                raise HTTPException(409, "등록된 비교와 다른 요청입니다. 운영안을 다시 확인하세요.")
            if study.status != "failed":
                return study
            seeds = record["seeds"]
            pending = [o for o in study.options if o.status in {"failed", "degraded"}]
            inputs = {}
            for option in pending:
                previous = get_or_404(db, SimulationBatch, option.batch_id)
                _check_engine(previous, compiler)
                frozen = simulations.archived_input(previous, storage)
                # A reused baseline can contain more runs than the three compared here.
                inputs[option.key] = frozen.model_copy(update={"seeds": seeds})
        else:
            study, inputs, seeds = _plan(batch, storage, compiler)
            if study.fingerprint != body.fingerprint:
                raise HTTPException(409, "비교 조건이 변경됐습니다. 운영안을 다시 확인하세요.")
            if not any(o.key != "baseline" and o.status == "preview" for o in study.options):
                raise HTTPException(422, study.headline)
            pending = [o for o in study.options if o.status == "preview"]
        limit = simulation_usage.team_limit(db, lock=True)
        simulation_usage.check_capacity(db, limit, datetime.now(UTC), len(pending) * REPEATS)
        for option in pending:
            frozen = inputs[option.key]
            trust = {
                k: v
                for k, v in (batch.trust or {}).items()
                if k not in {"operations_study", "optimization", "joinus", "rehearsal", "event_plan"}
            }
            trust.update(
                operations_variant=str(batch.id),
                staff_count=option.staff_count,
                assumptions=[*trust.get("assumptions", []), option.detail],
            )
            out = simulations.enqueue_batch(
                db,
                storage,
                batch.revision.layout,
                batch.revision,
                frozen,
                batch.behavior_model_version,
                [],
                trust,
                commit=False,
                clean_reuse=True,
            )
            option.batch_id = out.id
        record = {"seeds": seeds, "study": study.model_dump(mode="json")}
        batch.trust = {**(batch.trust or {}), "operations_study": record}
        db.commit()
        return _saved(db, record)
