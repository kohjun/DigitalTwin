"""현장 검증 API: 측정값 입력, 예측 고정, 비교 리포트, 실측 입력 재실행, 행동 모델 보정.

판정 절차는 docs/01-project-plan.md 6절을 따릅니다.
"""

import uuid
from datetime import UTC, datetime, time, timedelta, timezone

from edt_domain.behavior import BehaviorParams, calibrate
from edt_domain.capacity import mean_seconds
from edt_domain.commands import CommandError
from edt_domain.observations import Observation, ObservationSet
from edt_domain.scenario import ScenarioOp, apply_scenario
from edt_domain.simulation_input import SimulationInput
from edt_domain.validation import ValidationReport, evaluate, rerun_ops
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field, TypeAdapter
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from . import reception_validation
from .event_models import Event
from .field_models import ActualObservation, BehaviorModel, Prediction, ReceptionSample
from .sim_models import SimulationBatch
from .simulations import (
    OK_STATUSES,
    BatchBrief,
    BatchOut,
    _brief,
    archived_input,
    enqueue_batch,
    require_event_batch,
)
from .storage import LocalStorage

RERUN_SCENARIO = "실측 입력 재실행"
_OPS = TypeAdapter(list[ScenarioOp])


class ActualsOut(BaseModel):
    observations: list[Observation]
    synthetic: bool
    updated_at: datetime | None


class PredictionCreate(BaseModel):
    batch_id: uuid.UUID
    note: str = Field(default="", max_length=500)


class PredictionOut(BaseModel):
    id: uuid.UUID
    event_id: uuid.UUID
    batch: BatchBrief
    frozen_at: datetime
    blind: bool
    note: str
    input_sha256: str
    rerun_batch: BatchBrief | None


class ErrorSplit(BaseModel):
    key: str
    label: str
    fixed: float | None
    rerun: float | None
    input_part: float | None


class PredictionReportOut(BaseModel):
    prediction: PredictionOut
    fixed: ValidationReport | None
    rerun: ValidationReport | None
    split: list[ErrorSplit]
    observation_count: int


class BehaviorModelOut(BaseModel):
    id: uuid.UUID
    version: str
    event_type: str
    params: BehaviorParams
    notes: list[str]
    synthetic: bool
    calibrated_from_event_id: uuid.UUID | None
    calibrated_from_event_name: str | None
    created_at: datetime


def _clock(value: time | None) -> str | None:
    return value.strftime("%H:%M") if value else None


def _time(clock: str | None) -> time | None:
    return time.fromisoformat(clock) if clock else None


def _observations(db: Session, event_id: uuid.UUID) -> ObservationSet:
    rows = db.scalars(select(ActualObservation).where(ActualObservation.event_id == event_id).order_by(ActualObservation.position)).all()
    return ObservationSet(
        observations=[
            Observation(kind=r.kind, target_ref=r.target_ref, t_start=_clock(r.t_start), t_end=_clock(r.t_end), value=r.value, method=r.method)
            for r in rows
        ]
    )


def _prediction_out(prediction: Prediction) -> PredictionOut:
    return PredictionOut(
        id=prediction.id,
        event_id=prediction.event_id,
        batch=_brief(prediction.batch),
        frozen_at=prediction.created_at,
        blind=prediction.blind,
        note=prediction.note,
        input_sha256=prediction.input_sha256,
        rerun_batch=_brief(prediction.rerun_batch) if prediction.rerun_batch else None,
    )


def _model_out(model: BehaviorModel) -> BehaviorModelOut:
    return BehaviorModelOut(
        id=model.id,
        version=model.version,
        event_type=model.event_type,
        params=BehaviorParams.model_validate(model.params),
        notes=model.notes,
        synthetic=model.synthetic,
        calibrated_from_event_id=model.calibrated_from_event_id,
        calibrated_from_event_name=model.calibrated_from.name if model.calibrated_from else None,
        created_at=model.created_at,
    )


def _service_means(frozen: SimulationInput) -> dict[str, float]:
    means = {}
    for item in frozen.layout.objects:
        if item.service is not None:
            distribution = item.service.dwell_time_s if item.service.mode == "open" else item.service.service_time_s
            means[item.id] = mean_seconds(distribution)
    return means


def register(app: FastAPI, db_dependency, get_or_404, storage: LocalStorage, utc_offset_min: int) -> None:
    local = timezone(timedelta(minutes=utc_offset_min))
    reception_validation.register(app, db_dependency, get_or_404, storage, local)

    def report_of(batch: SimulationBatch | None, observations: ObservationSet) -> ValidationReport | None:
        if batch is None or batch.status not in OK_STATUSES or not batch.aggregate or not observations.observations:
            return None
        return evaluate(batch.aggregate, observations, _service_means(archived_input(batch, storage)))

    @app.get("/v1/events/{event_id}/actuals")
    def get_actuals(event_id: uuid.UUID, db: db_dependency) -> ActualsOut:
        get_or_404(db, Event, event_id)
        observations = _observations(db, event_id)
        updated = db.scalar(select(func.max(ActualObservation.created_at)).where(ActualObservation.event_id == event_id))
        return ActualsOut(observations=observations.observations, synthetic=observations.synthetic, updated_at=updated)

    @app.put("/v1/events/{event_id}/actuals")
    def put_actuals(event_id: uuid.UUID, body: ObservationSet, db: db_dependency) -> ActualsOut:
        """측정값 전체를 바꿉니다. 시설을 지정한 값은 행사 배치안에 있는 시설이어야 합니다."""
        event = db.get(Event, event_id, with_for_update=True)
        if event is None:
            raise HTTPException(404, "행사를 찾을 수 없습니다")
        db.execute(delete(ActualObservation).where(ActualObservation.event_id == event.id))
        now = datetime.now(UTC)
        for position, o in enumerate(body.observations):
            db.add(
                ActualObservation(
                    event_id=event.id,
                    position=position,
                    kind=o.kind,
                    target_ref=o.target_ref,
                    t_start=_time(o.t_start),
                    t_end=_time(o.t_end),
                    value=o.value,
                    method=o.method,
                    created_at=now,
                )
            )
        db.commit()
        return ActualsOut(observations=body.observations, synthetic=body.synthetic, updated_at=now if body.observations else None)

    @app.post("/v1/events/{event_id}/predictions", status_code=201)
    def freeze_prediction(event_id: uuid.UUID, body: PredictionCreate, db: db_dependency) -> PredictionOut:
        """완료된 묶음을 예측으로 고정합니다. 행사 시작 전이고 측정값이 없을 때 고정해야 블라인드 예측입니다."""
        event = db.get(Event, event_id, with_for_update=True)
        if event is None:
            raise HTTPException(404, "행사를 찾을 수 없습니다")
        batch = get_or_404(db, SimulationBatch, body.batch_id)
        if batch.revision.layout.event_id != event.id:
            raise HTTPException(422, "이 행사의 실행 결과만 고정할 수 있습니다")
        require_event_batch(batch)
        if batch.status not in OK_STATUSES or not batch.aggregate:
            raise HTTPException(422, "완료된 실행만 예측으로 고정할 수 있습니다")
        if batch.scenario_name in {RERUN_SCENARIO, *reception_validation.SCENARIO.values()} or (batch.trust or {}).get("reception_calibration"):
            raise HTTPException(422, "실측 입력 재실행은 예측으로 고정할 수 없습니다")
        existing = db.scalars(select(Prediction).where(Prediction.event_id == event.id, Prediction.batch_id == batch.id)).first()
        if existing is not None:
            return _prediction_out(existing)
        arrival = archived_input(batch, storage).demand.arrival
        first_clock = min(event.starts_at, time.fromisoformat(arrival.gate_open), *(time.fromisoformat(b.start) for b in arrival.bins))
        starts = datetime.combine(event.event_date, first_clock, tzinfo=local)
        has_actuals = db.scalar(select(func.count()).select_from(ActualObservation).where(ActualObservation.event_id == event.id)) > 0
        has_reception = db.scalar(select(ReceptionSample.number).where(
            ReceptionSample.event_id == event.id, ReceptionSample.mode == "field"
        ).limit(1)) is not None
        frozen_at = datetime.now(UTC)
        prediction = Prediction(
            event_id=event.id,
            batch_id=batch.id,
            input_sha256=batch.input_sha256,
            created_at=frozen_at,
            blind=frozen_at < starts and not has_actuals and not has_reception,
            note=body.note,
        )
        db.add(prediction)
        db.commit()
        return _prediction_out(prediction)

    @app.get("/v1/events/{event_id}/predictions")
    def list_predictions(event_id: uuid.UUID, db: db_dependency) -> list[PredictionOut]:
        get_or_404(db, Event, event_id)
        rows = db.scalars(select(Prediction).where(Prediction.event_id == event_id).order_by(Prediction.created_at.desc()))
        return [_prediction_out(p) for p in rows]

    @app.get("/v1/predictions/{prediction_id}/report")
    def prediction_report(prediction_id: uuid.UUID, db: db_dependency) -> PredictionReportOut:
        prediction = get_or_404(db, Prediction, prediction_id)
        observations = _observations(db, prediction.event_id)
        fixed = report_of(prediction.batch, observations)
        rerun = report_of(prediction.rerun_batch, observations)
        split = []
        if fixed is not None:
            rerun_values = {c.key: c.value for c in rerun.criteria} if rerun else {}
            for criterion in fixed.criteria:
                if criterion.key == "top_zones":
                    continue
                again = rerun_values.get(criterion.key)
                part = None
                if criterion.key != "coverage" and criterion.value is not None and again is not None:
                    part = round(criterion.value - again, 3)
                split.append(ErrorSplit(key=criterion.key, label=criterion.label, fixed=criterion.value, rerun=again, input_part=part))
        return PredictionReportOut(prediction=_prediction_out(prediction), fixed=fixed, rerun=rerun, split=split, observation_count=len(observations.observations))

    @app.post("/v1/predictions/{prediction_id}/rerun", status_code=201)
    def rerun_with_actuals(prediction_id: uuid.UUID, db: db_dependency) -> BatchOut:
        """고정한 입력에 실측 입장 곡선과 서비스 시간만 바꿔 같은 시드로 다시 실행합니다."""
        prediction = get_or_404(db, Prediction, prediction_id)
        observations = _observations(db, prediction.event_id)
        batch = prediction.batch
        frozen = archived_input(batch, storage)
        services = {o.id for o in frozen.layout.objects if o.service is not None}
        ops = rerun_ops(observations, services)
        if not ops:
            raise HTTPException(422, "입장 기록이나 서비스 시간 측정값이 있어야 다시 실행할 수 있습니다")
        try:
            layout_doc, demand = apply_scenario(frozen.layout, frozen.demand, _OPS.validate_python(ops))
        except CommandError as error:
            raise HTTPException(422, str(error)) from error
        rerun = frozen.model_copy(update={"layout": layout_doc, "demand": demand, "scenario_name": RERUN_SCENARIO})
        # The measured replay has its own inputs and is not an optimization or study candidate.
        trust = {k: v for k, v in (batch.trust or {}).items()
                 if k not in {"operations_study", "operations_variant", "optimization"}}
        notes = [n for n in trust.get("assumptions", []) if not n.startswith("시나리오 적용")]
        trust["assumptions"] = [*notes, "실측 입장 곡선과 서비스 시간을 넣어 다시 실행했습니다"]
        out = enqueue_batch(db, storage, batch.revision.layout, batch.revision, rerun, batch.behavior_model_version, ops, trust)
        prediction.rerun_batch_id = out.id
        db.commit()
        return out

    @app.post("/v1/predictions/{prediction_id}/calibration", status_code=201)
    def calibrate_behavior(prediction_id: uuid.UUID, db: db_dependency) -> BehaviorModelOut:
        """측정값으로 이 행사 유형의 행동 모델을 보정해 등록합니다. 이후 같은 유형 행사의 기본값이 됩니다."""
        prediction = get_or_404(db, Prediction, prediction_id)
        event = prediction.event
        observations = _observations(db, event.id)
        params, notes = calibrate(observations, archived_input(prediction.batch, storage).layout)
        if not params.types:
            raise HTTPException(422, notes[-1])
        count = db.scalar(select(func.count()).select_from(BehaviorModel).where(BehaviorModel.event_type == event.event_type))
        model = BehaviorModel(
            version=f"{event.event_type}-cal-{count + 1}",
            event_type=event.event_type,
            params=params.model_dump(mode="json"),
            notes=notes,
            synthetic=observations.synthetic,
            calibrated_from_event_id=event.id,
            calibrated_from_prediction_id=prediction.id,
        )
        db.add(model)
        db.commit()
        return _model_out(model)

    @app.get("/v1/behavior-models")
    def list_behavior_models(db: db_dependency) -> list[BehaviorModelOut]:
        return [_model_out(m) for m in db.scalars(select(BehaviorModel).order_by(BehaviorModel.created_at.desc()))]

    @app.delete("/v1/behavior-models/{model_id}", status_code=204)
    def delete_behavior_model(model_id: uuid.UUID, db: db_dependency) -> None:
        """잘못 보정한 모델을 지웁니다. 이미 실행한 결과에는 버전 이름이 남습니다."""
        db.delete(get_or_404(db, BehaviorModel, model_id))
        db.commit()

