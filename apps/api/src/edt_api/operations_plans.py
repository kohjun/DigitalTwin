"""Confirm an operating option from a completed study and pin its handoff sheet."""

import uuid
from datetime import UTC, date, datetime
from typing import Annotated

from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import operations_study, simulations
from .event_models import Event, OperationsPlanRevision
from .operations_sheet import OperationsSheet, build_operations_sheet
from .operations_study import OptionKey
from .sim_models import SimulationBatch


class ConfirmOperationsPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    baseline_id: uuid.UUID
    option_key: OptionKey
    fingerprint: str = Field(pattern=r"^[0-9a-f]{64}$")
    expected_version: int = Field(ge=0, strict=True)
    memo: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500, pattern=r"^[^\x00]*$")] = ""


class ConfirmedOperationsPlan(BaseModel):
    event_id: uuid.UUID
    event_name: str
    event_date: date
    layout_name: str
    layout_revision: int
    version: int
    confirmed_at: datetime
    baseline_id: uuid.UUID
    option_key: OptionKey
    option_title: str
    selected_batch_id: uuid.UUID
    fingerprint: str
    memo: str
    paired_seeds: int
    sheet: OperationsSheet


def _latest(db: Session, event_id: uuid.UUID) -> ConfirmedOperationsPlan | None:
    snapshot = db.scalar(
        select(OperationsPlanRevision.snapshot)
        .where(OperationsPlanRevision.event_id == event_id)
        .order_by(OperationsPlanRevision.version.desc())
        .limit(1)
    )
    return ConfirmedOperationsPlan.model_validate(snapshot) if snapshot is not None else None


def _same_selection(plan: ConfirmedOperationsPlan, request: ConfirmOperationsPlan) -> bool:
    return (
        plan.baseline_id == request.baseline_id
        and plan.fingerprint == request.fingerprint
        and plan.option_key == request.option_key
        and plan.memo == request.memo
    )


def _issue(db: Session, storage, event: Event, request: ConfirmOperationsPlan) -> ConfirmedOperationsPlan:
    parent = db.scalar(select(SimulationBatch).where(SimulationBatch.id == request.baseline_id).with_for_update())
    if parent is None or parent.revision.layout.event_id != event.id:
        raise HTTPException(404, "이 행사에서 해당 기준 실행을 찾을 수 없습니다.")
    record = (parent.trust or {}).get("operations_study")
    if not record:
        raise HTTPException(422, "운영안 비교를 완료한 뒤 확정하세요.")
    study = operations_study._saved(db, record)
    if study.baseline_id != parent.id or study.fingerprint != request.fingerprint:
        raise HTTPException(409, "기준 비교가 변경됐습니다. 운영안을 다시 확인하세요.")
    if study.status != "complete" or study.paired_seeds != operations_study.REPEATS:
        raise HTTPException(422, "공통 회차가 정상적으로 완료된 운영 비교만 확정할 수 있습니다.")

    def completed_option(key: OptionKey):
        option = next((o for o in study.options if o.key == key), None)
        if option is None or option.status != "succeeded" or option.completed != study.paired_seeds:
            raise HTTPException(422, "완료된 운영안을 선택하세요.")
        batch = db.get(SimulationBatch, option.batch_id)
        if batch is None or batch.layout_id != parent.layout_id or (
            batch.id != parent.id and (batch.trust or {}).get("operations_variant") != str(parent.id)
        ):
            raise HTTPException(409, "기준 실행과 연결된 운영안 기록을 확인할 수 없습니다.")
        return option, simulations.archived_input(batch, storage)

    base_option, baseline = completed_option("baseline")
    option, selected = (base_option, baseline) if request.option_key == "baseline" else completed_option(request.option_key)
    return ConfirmedOperationsPlan(
        event_id=event.id,
        event_name=event.name,
        event_date=event.event_date,
        layout_name=parent.revision.layout.name,
        layout_revision=parent.revision.number,
        version=request.expected_version + 1,
        confirmed_at=datetime.now(UTC),
        baseline_id=parent.id,
        option_key=option.key,
        option_title=option.title,
        selected_batch_id=option.batch_id,
        fingerprint=study.fingerprint,
        memo=request.memo,
        paired_seeds=study.paired_seeds,
        sheet=build_operations_sheet(baseline, selected, study=study, option=option),
    )


def register(app: FastAPI, db_dependency, get_or_404, storage) -> None:
    path = "/v1/events/{event_id}/operations-plan"

    @app.get(path)
    def read_operations_plan(
        event_id: uuid.UUID, db: db_dependency, version: Annotated[int | None, Query(ge=1)] = None
    ) -> ConfirmedOperationsPlan | None:
        get_or_404(db, Event, event_id)
        if version is None:
            return _latest(db, event_id)
        row = db.get(OperationsPlanRevision, (event_id, version))
        if row is None:
            raise HTTPException(404, "해당 버전의 확정 운영표를 찾을 수 없습니다.")
        return ConfirmedOperationsPlan.model_validate(row.snapshot)

    @app.put(path)
    def confirm_operations_plan(
        event_id: uuid.UUID, body: ConfirmOperationsPlan, db: db_dependency
    ) -> ConfirmedOperationsPlan:
        # Lock the event even for the first confirmation, when there is no plan row to lock.
        event = db.scalar(select(Event).where(Event.id == event_id).with_for_update())
        if event is None:
            raise HTTPException(404, "행사를 찾을 수 없습니다.")
        latest = _latest(db, event_id)
        version = latest.version if latest else 0
        if latest and body.expected_version in (version - 1, version) and _same_selection(latest, body):
            return latest
        if body.expected_version != version:
            raise HTTPException(409, "다른 운영표가 먼저 확정됐습니다. 최신 버전을 확인하세요.")
        issued = _issue(db, storage, event, body)
        db.add(OperationsPlanRevision(event_id=event_id, version=issued.version, snapshot=issued.model_dump(mode="json")))
        db.commit()
        return issued
