"""Anonymous reception timing, recorded at the back of the queue, counter and exit."""

import uuid
from datetime import UTC, date, datetime, timedelta, timezone
from typing import Literal

from fastapi import FastAPI, HTTPException, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from .event_models import Event, Layout, LayoutRevision
from .field_models import Prediction, ReceptionSample

CaptureMode = Literal["field", "practice"]


class CaptureStation(BaseModel):
    layout_id: uuid.UUID
    layout_name: str
    layout_revision: int
    station_id: str
    label: str


class ReceptionSampleWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: CaptureMode
    expected_version: int = Field(strict=True, ge=0)
    layout_id: uuid.UUID
    expected_layout_revision: int | None = Field(default=None, strict=True, ge=0)
    station_id: str = Field(min_length=1)
    arrived_at: AwareDatetime
    started_at: AwareDatetime | None = None
    finished_at: AwareDatetime | None = None
    voided: bool = False

    @model_validator(mode="after")
    def chronological(self):
        if self.started_at is not None and self.started_at < self.arrived_at:
            raise ValueError("접수 시작 시각은 도착 시각 이후여야 합니다.")
        if self.finished_at is not None and (self.started_at is None or self.finished_at < self.started_at):
            raise ValueError("접수 종료 시각은 접수 시작 시각 이후여야 합니다.")
        return self


class ReceptionSampleOut(BaseModel):
    id: uuid.UUID
    number: int
    version: int
    mode: CaptureMode
    layout_id: uuid.UUID
    layout_revision: int
    station_id: str
    station_label: str
    arrived_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    voided: bool


class ReceptionCaptureOut(BaseModel):
    event_date: date
    utc_offset_minutes: int
    mode: CaptureMode
    stations: list[CaptureStation]
    samples: list[ReceptionSampleOut]


def _stations(db: Session, event_id: uuid.UUID, layout_id: uuid.UUID | None = None) -> list[CaptureStation]:
    query = (
        select(Layout.id, Layout.name, Layout.head_number, LayoutRevision.doc["objects"])
        .join(
            LayoutRevision,
            (LayoutRevision.layout_id == Layout.id) & (LayoutRevision.number == Layout.head_number),
        )
        .where(Layout.event_id == event_id)
        .order_by(Layout.created_at, Layout.id)
    )
    if layout_id is not None:
        query = query.where(Layout.id == layout_id)
    return [
        CaptureStation(
            layout_id=key,
            layout_name=name,
            layout_revision=revision,
            station_id=item["id"],
            label=item["label"],
        )
        for key, name, revision, objects in db.execute(query)
        for item in objects
        if item["type"] == "reception"
    ]


def _sample(row: ReceptionSample) -> ReceptionSampleOut:
    return ReceptionSampleOut(
        id=row.id,
        number=row.number,
        version=row.version,
        mode=row.mode,
        layout_id=row.layout_id,
        layout_revision=row.layout_revision,
        station_id=row.station_id,
        station_label=row.station_label,
        arrived_at=row.arrived_at.astimezone(UTC),
        started_at=row.started_at.astimezone(UTC) if row.started_at else None,
        finished_at=row.finished_at.astimezone(UTC) if row.finished_at else None,
        voided=row.voided,
    )


def register(app: FastAPI, db_dependency, get_or_404, utc_offset_min: int):
    path = "/v1/events/{event_id}/reception-samples"
    local = timezone(timedelta(minutes=utc_offset_min))

    @app.get(path)
    def list_reception_samples(
        event_id: uuid.UUID, response: Response, db: db_dependency, mode: CaptureMode = "field"
    ) -> ReceptionCaptureOut:
        response.headers["Cache-Control"] = "private, no-store"
        event = get_or_404(db, Event, event_id)
        rows = db.scalars(
            select(ReceptionSample)
            .where(ReceptionSample.event_id == event_id, ReceptionSample.mode == mode)
            .order_by(ReceptionSample.number)
        )
        return ReceptionCaptureOut(
            event_date=event.event_date,
            utc_offset_minutes=utc_offset_min,
            mode=mode,
            stations=_stations(db, event_id),
            samples=[_sample(row) for row in rows],
        )

    @app.put(path + "/{sample_id}")
    def write_reception_sample(
        event_id: uuid.UUID,
        sample_id: uuid.UUID,
        body: ReceptionSampleWrite,
        response: Response,
        db: db_dependency,
    ) -> ReceptionSampleOut:
        response.headers["Cache-Control"] = "private, no-store"
        # A single parent lock serializes two first arrivals, edits and the prediction freeze.
        event = db.scalar(select(Event).where(Event.id == event_id).with_for_update())
        if event is None:
            raise HTTPException(404, "행사를 찾을 수 없습니다.")
        row = db.get(ReceptionSample, (event_id, sample_id))
        values = {
            "arrived_at": body.arrived_at,
            "started_at": body.started_at,
            "finished_at": body.finished_at,
            "voided": body.voided,
        }
        if row:
            if (row.mode, row.layout_id, row.station_id) != (body.mode, body.layout_id, body.station_id):
                raise HTTPException(409, "이 기록의 접수대·배치·기록 모드는 변경할 수 없습니다.")
            if body.expected_version <= row.version and all(
                getattr(row, key) == value for key, value in values.items()
            ):
                return _sample(row)
        if body.expected_version != (row.version if row else 0):
            raise HTTPException(409, "다른 기기에서 기록을 변경했습니다. 최신 기록을 확인하세요.")
        if body.mode == "field":
            if body.arrived_at.astimezone(local).date() != event.event_date:
                raise HTTPException(422, "도착 시각은 행사 날짜의 현지 시각으로 입력하세요.")
            if (body.finished_at or body.started_at or body.arrived_at) > datetime.now(UTC):
                raise HTTPException(
                    422, "현장 기록에 미래 시각을 입력할 수 없습니다. 기기 시계를 확인하세요."
                )
        if row is None:
            station = next(
                (s for s in _stations(db, event_id, body.layout_id) if s.station_id == body.station_id), None
            )
            if not station:
                raise HTTPException(422, "이 행사 배치에 등록된 접수대를 선택하세요.")
            if (
                body.expected_layout_revision is not None
                and body.expected_layout_revision != station.layout_revision
            ):
                raise HTTPException(409, "접수대 배치가 바뀌었습니다. 새로고침하고 접수대를 다시 확인하세요.")
            number = db.scalar(
                select(func.max(ReceptionSample.number)).where(
                    ReceptionSample.event_id == event_id, ReceptionSample.mode == body.mode
                )
            )
            row = ReceptionSample(
                event_id=event_id,
                id=sample_id,
                number=(number or 0) + 1,
                version=1,
                mode=body.mode,
                layout_id=body.layout_id,
                layout_revision=station.layout_revision,
                station_id=station.station_id,
                station_label=station.label,
                received_at=datetime.now(UTC),
                **values,
            )
            db.add(row)
        else:
            row.version += 1
            for key, value in values.items():
                setattr(row, key, value)
        if row.mode == "field" and not row.voided:
            # A late or corrected entry may reveal that observation had begun when a forecast was frozen.
            db.execute(
                update(Prediction)
                .where(
                    Prediction.event_id == event_id,
                    Prediction.blind.is_(True),
                    Prediction.created_at >= body.arrived_at,
                )
                .values(blind=False)
            )
        db.commit()
        return _sample(row)
