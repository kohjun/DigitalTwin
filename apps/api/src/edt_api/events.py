"""행사와 배치안 API. 편집은 모두 명령으로 적용되어 리비전으로 남습니다."""

import uuid
from datetime import date, time
from typing import Literal

from edt_domain.commands import Command, CommandError, apply_commands
from edt_domain.event_templates import TEMPLATES, event_template, starter_timeline
from edt_domain.layout_report import LayoutReport, validate_layout
from edt_domain.schema import BreakWindow, LayoutDoc, Program, VenueGeometry
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from .event_models import Event, Layout, LayoutRevision
from .models import DerivedArtifact, Venue, VenueVersion


class EventCreate(BaseModel):
    venue_version_id: uuid.UUID
    name: str = Field(min_length=1, max_length=200)
    event_type: str = Field(min_length=1, max_length=50)
    event_date: date
    starts_at: time
    ends_at: time
    expected_participants: int = Field(gt=0)
    staff_count: int = Field(default=0, ge=0)
    flow_mode: Literal["free", "routed", "team"] = "free"


class ProfileBrief(BaseModel):
    id: str
    label: str
    share: float


class EventTypeOut(BaseModel):
    """행사를 만들 때 고르는 종류와 그 참가자 유형 템플릿 요약."""

    id: str
    label: str
    summary: str
    start_means: str
    profiles: list[ProfileBrief]
    has_starter: bool


class StarterTimelineOut(BaseModel):
    programs: list[Program]
    breaks: list[BreakWindow]


class LayoutBrief(BaseModel):
    id: uuid.UUID
    name: str
    revision: int
    object_count: int


class EventOut(BaseModel):
    id: uuid.UUID
    venue_version_id: uuid.UUID
    venue_name: str
    venue_tier: str | None
    name: str
    event_type: str
    event_date: date
    starts_at: time
    ends_at: time
    expected_participants: int
    staff_count: int
    flow_mode: str
    layouts: list[LayoutBrief]


class LayoutCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    copy_from_layout_id: uuid.UUID | None = None


class Actor(BaseModel):
    kind: Literal["user", "agent"] = "user"
    id: str | None = None


class CommandBatch(BaseModel):
    base_revision: int
    dry_run: bool = False
    actor: Actor = Actor()
    commands: list[Command] = Field(min_length=1)


class LayoutOut(BaseModel):
    id: uuid.UUID
    event_id: uuid.UUID
    name: str
    revision: int
    doc: LayoutDoc
    report: LayoutReport


class LayoutContext(BaseModel):
    layout: LayoutOut
    event: EventOut
    venue_geometry: VenueGeometry
    glb_artifact_id: uuid.UUID | None


def _empty_doc() -> dict:
    return LayoutDoc(schema_version="1.0").model_dump(mode="json")


def register(app: FastAPI, db_dependency, get_or_404) -> None:
    def head(db: Session, layout: Layout) -> LayoutRevision:
        return db.scalars(select(LayoutRevision).where(LayoutRevision.layout_id == layout.id, LayoutRevision.number == layout.head_number)).one()

    def geometry_of(event: Event) -> VenueGeometry:
        return VenueGeometry.model_validate(event.venue_version.geometry)

    def event_out(db: Session, event: Event) -> EventOut:
        version = event.venue_version
        layouts = [
            LayoutBrief(id=x.id, name=x.name, revision=x.head_number, object_count=len(head(db, x).doc.get("objects", [])))
            for x in event.layouts
        ]
        return EventOut(
            id=event.id,
            venue_version_id=event.venue_version_id,
            venue_name=db.get(Venue, version.venue_id).name,
            venue_tier=version.fidelity_tier,
            name=event.name,
            event_type=event.event_type,
            event_date=event.event_date,
            starts_at=event.starts_at,
            ends_at=event.ends_at,
            expected_participants=event.expected_participants,
            staff_count=event.staff_count,
            flow_mode=event.flow_mode,
            layouts=layouts,
        )

    def layout_out(layout: Layout, number: int, doc: LayoutDoc, geometry: VenueGeometry) -> LayoutOut:
        return LayoutOut(id=layout.id, event_id=layout.event_id, name=layout.name, revision=number, doc=doc, report=validate_layout(geometry, doc))

    @app.post("/v1/events", status_code=201)
    def create_event(body: EventCreate, db: db_dependency) -> EventOut:
        version = get_or_404(db, VenueVersion, body.venue_version_id)
        if version.status != "approved":
            raise HTTPException(422, "승인된 공간 버전으로만 행사를 만들 수 있습니다")
        if body.ends_at <= body.starts_at:
            raise HTTPException(422, "종료 시각은 시작 시각보다 뒤여야 합니다")
        event = Event(**body.model_dump())
        layout = Layout(name="배치안 A")
        layout.revisions.append(LayoutRevision(number=0, doc=_empty_doc(), commands=[], actor={"kind": "user"}))
        event.layouts.append(layout)
        db.add(event)
        db.commit()
        return event_out(db, event)

    @app.get("/v1/events")
    def list_events(db: db_dependency) -> list[EventOut]:
        return [event_out(db, e) for e in db.scalars(select(Event).order_by(Event.created_at.desc()))]

    @app.get("/v1/event-types")
    def list_event_types() -> list[EventTypeOut]:
        return [
            EventTypeOut(
                id=t.id,
                label=t.label,
                summary=t.summary,
                start_means=t.start_means,
                profiles=[ProfileBrief(id=p.id, label=p.label or p.id, share=p.share) for p in t.profiles()],
                has_starter=t.starter is not None,
            )
            for t in TEMPLATES.values()
        ]

    @app.get("/v1/events/{event_id}/starter-timeline")
    def get_starter_timeline(event_id: uuid.UUID, stage_id: str, db: db_dependency) -> StarterTimelineOut:
        """행사 종류별 기본 일정(세션·점심/휴식). 저장하지 않고 돌려주기만 하며, 화면에서 확인 후 저장합니다."""
        event = get_or_404(db, Event, event_id)
        if event_template(event.event_type).starter is None:
            raise HTTPException(404, "이 행사 종류에는 기본 일정이 없습니다")
        programs, breaks = starter_timeline(event.event_type, event.starts_at.strftime("%H:%M"), event.ends_at.strftime("%H:%M"), stage_id)
        return StarterTimelineOut(programs=programs, breaks=breaks)

    @app.get("/v1/events/{event_id}")
    def get_event(event_id: uuid.UUID, db: db_dependency) -> EventOut:
        return event_out(db, get_or_404(db, Event, event_id))

    @app.post("/v1/events/{event_id}/layouts", status_code=201)
    def create_layout(event_id: uuid.UUID, body: LayoutCreate, db: db_dependency) -> LayoutBrief:
        event = get_or_404(db, Event, event_id)
        doc = _empty_doc()
        if body.copy_from_layout_id is not None:
            source = get_or_404(db, Layout, body.copy_from_layout_id)
            if source.event_id != event.id:
                raise HTTPException(422, "다른 행사의 배치안은 복제할 수 없습니다")
            doc = head(db, source).doc
        layout = Layout(event_id=event.id, name=body.name)
        layout.revisions.append(LayoutRevision(number=0, doc=doc, commands=[], actor={"kind": "user"}))
        db.add(layout)
        db.commit()
        return LayoutBrief(id=layout.id, name=layout.name, revision=0, object_count=len(doc.get("objects", [])))

    @app.get("/v1/layouts/{layout_id}")
    def get_layout(layout_id: uuid.UUID, db: db_dependency) -> LayoutContext:
        layout = get_or_404(db, Layout, layout_id)
        event = layout.event
        geometry = geometry_of(event)
        artifact = db.scalars(
            select(DerivedArtifact)
            .where(DerivedArtifact.venue_version_id == event.venue_version_id, DerivedArtifact.kind == "visual_glb")
            .order_by(DerivedArtifact.created_at.desc())
        ).first()
        return LayoutContext(
            layout=layout_out(layout, layout.head_number, LayoutDoc.model_validate(head(db, layout).doc), geometry),
            event=event_out(db, event),
            venue_geometry=geometry,
            glb_artifact_id=artifact.id if artifact else None,
        )

    @app.post("/v1/layouts/{layout_id}/commands")
    def apply_layout_commands(layout_id: uuid.UUID, body: CommandBatch, db: db_dependency) -> LayoutOut:
        layout = get_or_404(db, Layout, layout_id)
        if body.base_revision != layout.head_number:
            raise HTTPException(409, "다른 곳에서 먼저 수정되었습니다. 새로고침 후 다시 시도하세요")

        def load_revision(number: int) -> LayoutDoc:
            row = db.scalars(select(LayoutRevision).where(LayoutRevision.layout_id == layout.id, LayoutRevision.number == number)).first()
            if row is None:
                raise CommandError(f"리비전을 찾을 수 없습니다: {number}")
            return LayoutDoc.model_validate(row.doc)

        try:
            doc = apply_commands(LayoutDoc.model_validate(head(db, layout).doc), body.commands, load_revision)
        except (CommandError, ValidationError) as error:
            raise HTTPException(422, str(error)) from error

        geometry = geometry_of(layout.event)
        if body.dry_run:
            return layout_out(layout, layout.head_number, doc, geometry)
        layout.head_number += 1
        layout.revisions.append(
            LayoutRevision(
                number=layout.head_number,
                doc=doc.model_dump(mode="json"),
                commands=[c.model_dump(mode="json") for c in body.commands],
                actor=body.actor.model_dump(mode="json"),
            )
        )
        db.commit()
        return layout_out(layout, layout.head_number, doc, geometry)
