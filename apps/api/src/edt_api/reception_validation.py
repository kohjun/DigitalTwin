"""Compare anonymous queue visits with the same desk in an archived simulation."""

import hashlib
import json
import uuid
from collections import defaultdict
from datetime import timezone
from statistics import fmean

from edt_domain.capacity import mean_seconds
from edt_domain.commands import CommandError
from edt_domain.observations import fit_duration
from edt_domain.scenario import SetServiceTime, apply_scenario
from edt_domain.schema import clock_to_s
from edt_domain.simulation_input import ENGINE_VERSION, WALKABLE_COMPILER_VERSION
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from .event_models import Event
from .field_capture import CaptureMode
from .field_models import Prediction, ReceptionAdjustment, ReceptionSample
from .sim_models import SimulationBatch
from .simulations import BatchBrief, BatchOut, _batch_out, _brief, archived_input, enqueue_batch
from .storage import LocalStorage

SCENARIO = {"field": "현장 접수 보정", "practice": "연습 접수 보정"}


class ReceptionMetric(BaseModel):
    samples: int
    observed: float | None
    predicted: float | None
    error: float | None
    adjusted: float | None
    adjusted_error: float | None


class ReceptionStationReport(BaseModel):
    station_id: str
    label: str
    arrival: ReceptionMetric
    wait: ReceptionMetric
    service: ReceptionMetric


class ReceptionReport(BaseModel):
    stations: list[ReceptionStationReport]
    blind: bool
    reception_rerun: BatchBrief | None
    can_rerun: bool
    stale: bool
    synthetic: bool
    run_count: int
    excluded_samples: int
    reason: str | None


def _metric(values, predicted, adjusted, *, comparable=True):
    observed = fmean(values) if values and comparable else None

    def rounded(value):
        return round(value, 1) if value is not None else None

    return ReceptionMetric(
        samples=len(values), observed=rounded(observed), predicted=rounded(predicted), adjusted=rounded(adjusted),
        error=rounded(observed - predicted) if observed is not None and predicted is not None else None,
        adjusted_error=rounded(observed - adjusted) if observed is not None and adjusted is not None else None,
    )


def _station_values(item, batch, gate_s):
    if item is None or item.service is None or item.service.mode == "open" or batch is None:
        return None, None, None
    stats = (batch.aggregate or {}).get("objects", {}).get(item.id, {})
    # Previous result formats never recorded queue arrival. Gate arrivals are a different population.
    join = stats.get("queue_join_mean_s", {}).get("mean")
    service = mean_seconds(item.service.service_time_s) if item.service.mode == "servers" else None
    return gate_s + join if join is not None else None, stats.get("wait_mean_s", {}).get("mean"), service


def _completed_seeds(batch):
    return sorted(r.seed for r in batch.runs if r.status == "succeeded" and r.metrics)


def _station_report(item, samples, predicted, adjusted, local):
    arrivals = [s.arrived_at.astimezone(local) for s in samples]
    clocks = [t.hour * 3600 + t.minute * 60 + t.second + t.microsecond / 1e6 for t in arrivals]
    # Practice can span several dates. Averaging seconds-of-day across midnight makes a noon artifact.
    same_day = len({t.date() for t in arrivals}) <= 1
    waits = [(s.started_at - s.arrived_at).total_seconds() for s in samples if s.started_at]
    services = [(s.finished_at - s.started_at).total_seconds() for s in samples if s.finished_at]
    return ReceptionStationReport(
        station_id=item.id, label=item.label,
        arrival=_metric(clocks, predicted[0], adjusted[0], comparable=same_day),
        wait=_metric(waits, predicted[1], adjusted[1]), service=_metric(services, predicted[2], adjusted[2]),
    )


def _comparison(db: Session, prediction, mode, storage, local):
    base = prediction.batch
    frozen = archived_input(base, storage)
    desks = {item.id: item for item in frozen.layout.objects if item.type == "reception"}
    scope = (
        ReceptionSample.event_id == prediction.event_id, ReceptionSample.mode == mode, ReceptionSample.voided.is_(False),
    )
    matches = and_(
        ReceptionSample.layout_id == base.layout_id, ReceptionSample.layout_revision == base.revision.number,
        ReceptionSample.station_id.in_(desks),
    )
    excluded = db.scalar(select(func.count()).select_from(ReceptionSample).where(*scope, ~matches))
    rows = db.scalars(select(ReceptionSample).where(*scope, matches).order_by(ReceptionSample.number)).all()
    groups = defaultdict(list)
    service_samples = defaultdict(list)
    # Only the individual service observations actually used for fitting invalidate a fitted batch.
    fingerprint = []
    for row in rows:
        groups[row.station_id].append(row)
        service = desks[row.station_id].service
        if row.finished_at is not None and service and service.mode == "servers":
            duration = (row.finished_at - row.started_at).total_seconds()
            service_samples[row.station_id].append(duration)
            fingerprint.append((row.station_id, str(row.id), duration))
    digest = hashlib.sha256(json.dumps(fingerprint, separators=(",", ":")).encode()).hexdigest()
    receipt = db.get(ReceptionAdjustment, (prediction.id, mode))
    rerun = db.get(SimulationBatch, receipt.batch_id) if receipt else None
    stale = bool(receipt and receipt.sample_hash != digest)
    seeds = _completed_seeds(base)
    comparable = bool(rerun and not stale and rerun.status == "succeeded" and _completed_seeds(rerun) == seeds)
    adjusted_desks = {}
    if comparable:
        adjusted_desks = {obj.id: obj for obj in archived_input(rerun, storage).layout.objects if obj.type == "reception"}
    gate = clock_to_s(frozen.demand.arrival.gate_open)
    stations = [
        _station_report(item, groups[sid], _station_values(item, base, gate),
                        _station_values(adjusted_desks.get(sid), rerun, gate), local)
        for sid, item in desks.items()
    ]
    reason = None
    if not desks:
        reason = "고정한 배치에 접수대가 없습니다."
    elif not any(d.service and d.service.mode == "servers" for d in desks.values()):
        reason = "접수대의 처리 방식을 개별 창구로 설정한 예측이 필요합니다."
    elif not service_samples:
        reason = "고정한 배치 버전의 개별 창구에서 종료까지 기록한 표본이 필요합니다."
    elif base.engine_version != ENGINE_VERSION or base.compiler_version != WALKABLE_COMPILER_VERSION:
        reason = "엔진 버전이 달라 같은 조건으로 보정할 수 없습니다."
    elif not seeds or any(r.status not in ("succeeded", "skipped") for r in base.runs):
        reason = "오류 없이 완료한 예측에서 같은 회차끼리 비교할 수 있습니다."
    elif rerun and rerun.status in ("queued", "running"):
        reason = "보정 실행을 처리하고 있습니다."
    elif comparable:
        reason = "현재 표본으로 보정한 결과입니다."
    report = ReceptionReport(
        stations=stations, blind=prediction.blind, reception_rerun=_brief(rerun) if rerun else None, can_rerun=reason is None,
        stale=stale, synthetic=mode == "practice", run_count=(base.aggregate or {}).get("run_count_effective", 0),
        excluded_samples=excluded, reason=reason,
    )
    return report, frozen, service_samples, digest, rerun


def register(app: FastAPI, db_dependency, get_or_404, storage: LocalStorage, local: timezone):
    path = "/v1/predictions/{prediction_id}/reception-"

    @app.get(path + "report")
    def reception_report(prediction_id: uuid.UUID, db: db_dependency, mode: CaptureMode = "field") -> ReceptionReport:
        prediction = get_or_404(db, Prediction, prediction_id)
        return _comparison(db, prediction, mode, storage, local)[0]

    @app.post(path + "rerun", status_code=201)
    def reception_rerun(prediction_id: uuid.UUID, db: db_dependency, mode: CaptureMode = "field") -> BatchOut:
        prediction = get_or_404(db, Prediction, prediction_id)
        # Serialize submission with edits to the observed sample and simultaneous retry clicks.
        db.get(Event, prediction.event_id, with_for_update=True)
        report, frozen, samples, digest, previous = _comparison(db, prediction, mode, storage, local)
        if not report.can_rerun:
            if previous and not report.stale and previous.status in ("queued", "running", "succeeded") and samples:
                return _batch_out(previous, reused=True)
            raise HTTPException(422, report.reason)
        ops = [
            SetServiceTime(op="set_service_time", object_id=sid, distribution=fit_duration(values))
            for sid, values in sorted(samples.items())
        ]
        try:
            layout, demand = apply_scenario(frozen.layout, frozen.demand, ops)
        except CommandError as error:
            raise HTTPException(422, str(error)) from error
        base = prediction.batch
        replay = frozen.model_copy(update={
            "layout": layout, "demand": demand, "scenario_name": SCENARIO[mode], "seeds": _completed_seeds(base),
            "metrics_version": max(3, frozen.metrics_version),
        })
        trust = {k: v for k, v in (base.trust or {}).items() if k not in {"operations_study", "operations_variant", "optimization"}}
        trust["reception_calibration"] = {
            "mode": mode, "prediction_id": str(prediction.id), "sample_hash": digest,
            "completed_by_station": {sid: len(values) for sid, values in samples.items()},
        }
        trust["assumptions"] = [*trust.get("assumptions", []), "접수 시간 표본으로 창구별 처리 분포를 맞춰 원 예측과 같은 회차를 실행했습니다."]
        result = enqueue_batch(
            db, storage, base.revision.layout, base.revision, replay, base.behavior_model_version,
            [op.model_dump(mode="json") for op in ops], trust, commit=False, clean_reuse=True,
        )
        db.merge(ReceptionAdjustment(prediction_id=prediction.id, mode=mode, batch_id=result.id, sample_hash=digest))
        db.commit()
        return result
