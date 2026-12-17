"""행사와 배치안 API. 편집은 모두 명령으로 적용되어 리비전으로 남습니다."""

import uuid
from collections import Counter
from datetime import date, time
from typing import Literal

from edt_domain.commands import Command, CommandError, apply_commands
from edt_domain.event_templates import TEMPLATES, event_template, starter_timeline
from edt_domain.layout_report import LayoutReport, validate_layout
from edt_domain.schema import BreakWindow, LayoutDoc, Program, VenueGeometry
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, Field, ValidationError, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import approved_bookings, dto
from .approved_booking_retry import record_booking_copy, replayed_booking
from .approved_bookings import ApprovedBookingBrief, ApprovedBookingSource
from .event_models import Event, Layout, LayoutRevision, geometry_for_revision
from .floor_plans import FloorBrief, floor_geometry
from .furniture_stock import StockLine, SupplyLine, count_stock, supply_for_stock
from .layout_scope import FloorChoice
from .models import DerivedArtifact, Venue, VenueAsset, VenueVersion
from .place_reconstruction import Evidence
from .team_props import installation_props, pin_model_commands
from .walkthrough import _build, check_tour_stops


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
    design_layout_id: uuid.UUID | None = None
    design_revision: int | None = Field(default=None, ge=0)
    approved_review_id: uuid.UUID | None = None
    copy_request_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def validate_source(self):
        if (self.approved_review_id is None) != (self.copy_request_id is None):
            raise ValueError("고객 확정 기록과 예약 복제 요청 번호를 함께 지정하세요")
        if self.approved_review_id and (self.design_layout_id is not None or self.design_revision is not None):
            raise ValueError("고객 확정안 또는 직접 선택한 배치안 중 하나를 선택하세요")
        if (self.design_layout_id is None) != (self.design_revision is None):
            raise ValueError("가져올 공간 배치안과 리비전을 함께 지정하세요")
        return self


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
    floor_id: str | None = None


class EventOut(BaseModel):
    id: uuid.UUID
    venue_id: uuid.UUID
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


class StudioOut(BaseModel):
    event_id: uuid.UUID | None
    layout_id: uuid.UUID
    created: bool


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
    event_id: uuid.UUID | None
    name: str
    revision: int
    doc: LayoutDoc
    report: LayoutReport
    stock: list[StockLine] = Field(default_factory=list, exclude_if=lambda value: not value)
    booking_supply: list[SupplyLine] | None = Field(default=None, exclude_if=lambda value: value is None)
    prop_specs: dict[str, dto.InstallationProp] = Field(default_factory=dict, exclude_if=lambda value: not value)


class LayoutContext(BaseModel):
    place_evidence: Evidence | None = Field(default=None, exclude_if=lambda v: v is None)
    approved_copy_source: FloorChoice | None = Field(default=None, exclude_if=lambda value: value is None)
    has_building_tour: bool = False
    layout: LayoutOut
    event: EventOut | None
    venue_id: uuid.UUID
    venue_version_id: uuid.UUID
    venue_name: str
    venue_tier: str | None
    layouts: list[LayoutBrief]
    venue_geometry: VenueGeometry
    floors: list[FloorBrief]
    glb_artifact_id: uuid.UUID | None
    prop_assets: list[dto.AssetOut] = []
    team_catalog_enabled: bool = False


class LayoutRevisionOut(LayoutOut):
    venue_geometry: VenueGeometry


def _empty_doc(floor_id: str | None = None) -> dict:
    return LayoutDoc(schema_version="1.0", floor_id=floor_id).model_dump(mode="json")


def head(db: Session, layout: Layout) -> LayoutRevision:
    return db.scalars(select(LayoutRevision).where(LayoutRevision.layout_id == layout.id, LayoutRevision.number == layout.head_number)).one()


def layout_out(db: Session, layout: Layout, number: int, doc: LayoutDoc, geometry: VenueGeometry, *, for_sheet: bool = False) -> LayoutOut:
    stock = count_stock(db, [doc])
    booking_supply = (supply_for_stock(db, stock, event=layout.event)
                      if for_sheet and layout.event_id and db.info.get("workspace_id") else None)
    return LayoutOut(id=layout.id, event_id=layout.event_id, name=layout.name, revision=number, doc=doc,
                     prop_specs=installation_props(db, doc, layout.venue_version.venue_id),
                     report=validate_layout(geometry, doc, require_portals=layout.event_id is not None), stock=stock,
                     booking_supply=booking_supply)


def apply_layout_batch(
    db: Session, layout: Layout, body: CommandBatch, *, current: LayoutDoc | None = None, require_clear: bool = False,
) -> LayoutOut:
    """Use the same command and diagnostic path for editor actions and approved proposals.

    The caller locks the layout before saving and commits the enclosing transaction.
    """
    if body.base_revision != layout.head_number:
        raise HTTPException(409, "다른 곳에서 먼저 수정되었습니다. 새로고침 후 다시 시도하세요")

    def load_revision(number: int) -> LayoutDoc:
        row = db.scalars(select(LayoutRevision).where(LayoutRevision.layout_id == layout.id, LayoutRevision.number == number)).first()
        if row is None:
            raise CommandError(f"리비전을 찾을 수 없습니다: {number}")
        return LayoutDoc.model_validate(row.doc)

    if current is None:
        current = LayoutDoc.model_validate(head(db, layout).doc)
    geometry = VenueGeometry.model_validate(layout.venue_version.geometry).on_floor(current.floor_id)
    commands = pin_model_commands(db, layout.venue_version.venue_id, body.commands)
    try:
        doc = apply_commands(current, commands, load_revision, venue=geometry)
    except (CommandError, ValidationError) as error:
        raise HTTPException(422, str(error)) from error

    if doc.tour and any(command.op == "set_tour" for command in body.commands):
        check_tour_stops(_build(geometry, doc), doc)
    if body.dry_run:
        return layout_out(db, layout, layout.head_number, doc, geometry)
    result = layout_out(db, layout, layout.head_number + 1, doc, geometry)
    if require_clear and result.report.blocked:
        raise HTTPException(422, "배치 검증 오류를 해결한 뒤 다시 제안하세요")
    if result.report.blocked and any(c.op == "repeat_objects" for c in body.commands):
        baseline = validate_layout(geometry, current, require_portals=layout.event_id is not None)
        existing = Counter((i.code, i.ref, i.message) for i in baseline.issues if i.severity == "error")
        for issue in result.report.issues:
            if issue.severity == "error":
                key = (issue.code, issue.ref, issue.message)
                if existing[key] == 0:
                    raise HTTPException(422, issue.message)
                existing[key] -= 1
    layout.head_number += 1
    layout.revisions.append(
        LayoutRevision(
            number=layout.head_number,
            doc=doc.model_dump(mode="json"),
            commands=[c.model_dump(mode="json") for c in commands],
            actor=body.actor.model_dump(mode="json"),
        )
    )
    return result


def register(app: FastAPI, db_dependency, get_or_404, input_hash) -> None:
    def brief(db: Session, layout: Layout) -> LayoutBrief:
        doc = head(db, layout).doc
        return LayoutBrief(id=layout.id, name=layout.name, revision=layout.head_number, floor_id=doc.get("floor_id"),
                           object_count=len(doc.get("objects", [])))

    def event_out(db: Session, event: Event) -> EventOut:
        version = event.venue_version
        layouts = [brief(db, layout) for layout in event.layouts]
        return EventOut(
            id=event.id,
            venue_id=version.venue_id,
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

    def first_layout(db: Session, body: EventCreate, version: VenueVersion) -> Layout:
        doc = _empty_doc()
        actor = {"kind": "user"}
        if body.design_layout_id is not None:
            source = get_or_404(db, Layout, body.design_layout_id)
            if source.venue_version_id != version.id:
                raise HTTPException(422, "같은 공간 버전에서 저장한 배치안을 선택하세요")
            revision = db.scalar(select(LayoutRevision).where(LayoutRevision.layout_id == source.id, LayoutRevision.number == body.design_revision))
            if revision is None:
                raise HTTPException(422, "가져올 설계 리비전을 찾을 수 없습니다")
            floor_id = revision.doc.get("floor_id")
            archived = floor_geometry(VenueGeometry.model_validate(geometry_for_revision(db, source, revision.number)), floor_id)
            current = floor_geometry(VenueGeometry.model_validate(version.geometry), floor_id)
            if archived != current:
                raise HTTPException(409, "선택한 배치의 도면이 승인된 공간 도면과 다릅니다. 같은 도면의 리비전을 선택하세요")
            doc = revision.doc
            actor.update(source_layout_id=str(source.id), source_revision=revision.number)
        layout = Layout(name="배치안 A", venue_version_id=version.id)
        layout.revisions.append(LayoutRevision(number=0, doc=doc, commands=[], actor=actor))
        return layout

    @app.post("/v1/events", status_code=201)
    def create_event(body: EventCreate, db: db_dependency) -> EventOut:
        if body.approved_review_id is not None:
            existing = replayed_booking(db, body.copy_request_id, body)
            if existing is not None:
                return event_out(db, existing)
        # A plan update and the new booking must agree on the geometry at revision zero.
        version = db.get(VenueVersion, body.venue_version_id, with_for_update=True)
        if version is None:
            raise HTTPException(404, "공간 버전을 찾을 수 없습니다")
        if version.status != "approved":
            raise HTTPException(422, "승인된 공간 버전으로만 행사를 만들 수 있습니다")
        if body.ends_at.strftime("%H:%M") <= body.starts_at.strftime("%H:%M"):
            raise HTTPException(422, "종료 시각은 시작 시각보다 늦은 분으로 지정하세요.")

        event = Event(**body.model_dump(exclude={"design_layout_id", "design_revision", "approved_review_id", "copy_request_id"}))
        if body.approved_review_id is None:
            event.layouts.append(first_layout(db, body, version))
        else:
            event.layouts.extend(approved_bookings.new_layouts(db, body.approved_review_id, version))
            record_booking_copy(db, body.copy_request_id, body, event)
        db.add(event)
        db.commit()
        return event_out(db, event)

    @app.get("/v1/design-reviews/{share_id}/booking-source")
    def approved_source(share_id: uuid.UUID, response: Response, db: db_dependency) -> ApprovedBookingSource:
        response.headers["Cache-Control"] = "private, no-store"
        return approved_bookings.source_detail(db, approved_bookings.approved_review(db, share_id))

    @app.get("/v1/events/{event_id}/approved-booking-sources")
    def approved_sources(event_id: uuid.UUID, response: Response, db: db_dependency) -> list[ApprovedBookingBrief]:
        response.headers["Cache-Control"] = "private, no-store"
        return approved_bookings.event_sources(db, event_id)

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
        if body.copy_from_layout_id is not None:
            source = get_or_404(db, Layout, body.copy_from_layout_id)
            if source.event_id != event.id:
                raise HTTPException(422, "다른 행사의 배치안은 복제할 수 없습니다")
            doc = head(db, source).doc
        else:
            floor_id = db.scalar(select(LayoutRevision.doc["floor_id"].as_string()).join(Layout)
                                 .where(Layout.event_id == event.id, LayoutRevision.number == 0)
                                 .order_by(Layout.created_at).limit(1))
            doc = _empty_doc(floor_id)
        layout = Layout(event_id=event.id, venue_version_id=event.venue_version_id, name=body.name)
        layout.revisions.append(LayoutRevision(number=0, doc=doc, commands=[], actor={"kind": "user"}))
        db.add(layout)
        db.commit()
        return brief(db, layout)

    def design_layouts(version_id: uuid.UUID):
        return select(Layout).where(Layout.venue_version_id == version_id, Layout.event_id.is_(None)).order_by(Layout.created_at)

    @app.get("/v1/venue-versions/{version_id}/design-layouts")
    def list_design_layouts(version_id: uuid.UUID, db: db_dependency) -> list[LayoutBrief]:
        get_or_404(db, VenueVersion, version_id)
        return [brief(db, layout) for layout in db.scalars(design_layouts(version_id))]

    def save_design(db: Session, version: VenueVersion, name: str, doc: dict) -> Layout:
        layout = Layout(venue_version_id=version.id, name=name)
        layout.revisions.append(LayoutRevision(number=0, doc=doc, commands=[], actor={"kind": "user"}))
        db.add(layout)
        db.commit()
        return layout

    @app.post("/v1/venue-versions/{version_id}/design-layouts", status_code=201)
    def create_design_layout(version_id: uuid.UUID, body: LayoutCreate, db: db_dependency) -> LayoutBrief:
        version = db.get(VenueVersion, version_id, with_for_update=True)
        if version is None:
            raise HTTPException(404, "공간 버전을 찾을 수 없습니다")
        doc = _empty_doc()
        if body.copy_from_layout_id:
            source = get_or_404(db, Layout, body.copy_from_layout_id)
            if source.venue_version_id != version.id or source.event_id is not None:
                raise HTTPException(422, "같은 공간 프로젝트의 배치만 복제할 수 있습니다")
            doc = head(db, source).doc
        return brief(db, save_design(db, version, body.name, doc))

    @app.post("/v1/venue-versions/{version_id}/studio")
    def open_or_create_studio(version_id: uuid.UUID, db: db_dependency, floor_id: str | None = None) -> StudioOut:
        version = db.scalar(select(VenueVersion).where(VenueVersion.id == version_id).with_for_update())
        if version is None:
            raise HTTPException(404, "공간 버전을 찾을 수 없습니다")
        geometry = VenueGeometry.model_validate(version.geometry)
        floor = floor_geometry(geometry, floor_id).floors[0]
        scope = floor.id if floor.id != geometry.floors[0].id else None
        matching = design_layouts(version_id).join(LayoutRevision).where(LayoutRevision.number == Layout.head_number)
        layout = db.scalars(matching.where(LayoutRevision.doc["floor_id"].as_string().is_(None) if scope is None
                                           else LayoutRevision.doc["floor_id"].as_string() == scope)).first()
        if layout is None and scope is None:
            # 기존 프로젝트에서 사용하던 첫 배치의 링크를 유지한다.
            layout = db.scalars(select(Layout).join(Event).join(LayoutRevision, LayoutRevision.layout_id == Layout.id)
                                .where(Event.venue_version_id == version_id, LayoutRevision.number == Layout.head_number,
                                       LayoutRevision.doc["floor_id"].as_string().is_(None))
                                .order_by(Event.created_at.desc(), Layout.created_at)).first()
        if layout is not None:
            return StudioOut(event_id=layout.event_id, layout_id=layout.id, created=False)
        doc = _empty_doc(scope)
        layout = save_design(db, version, f"{floor.name} 배치안 A" if scope else "배치안 A", doc)
        return StudioOut(event_id=None, layout_id=layout.id, created=True)

    @app.get("/v1/layouts/{layout_id}")
    def get_layout(layout_id: uuid.UUID, db: db_dependency) -> LayoutContext:
        layout = get_or_404(db, Layout, layout_id)
        event = layout.event
        version = layout.venue_version
        geometry = VenueGeometry.model_validate(version.geometry)
        current = head(db, layout)
        doc = LayoutDoc.model_validate(current.doc)
        approved_copy_source = None
        if event and db.info.get("workspace_id"):
            if current.number == 0:
                approved_copy_source = current.actor.get("approved_copy_source")
            else:
                approved_copy_source = db.scalar(select(LayoutRevision.actor["approved_copy_source"]).where(
                    LayoutRevision.layout_id == layout.id, LayoutRevision.number == 0))
        scoped = geometry.on_floor(doc.floor_id)
        artifact = db.scalars(
            select(DerivedArtifact)
            .where(DerivedArtifact.venue_version_id == version.id, DerivedArtifact.kind == "visual_glb",
                   DerivedArtifact.input_sha256 == input_hash(version, doc.floor_id))
            .order_by(DerivedArtifact.created_at.desc())
        ).first()
        prop_rows = list(
            db.scalars(select(VenueAsset).where(VenueAsset.kind == "prop_glb", VenueAsset.venue_id == version.venue_id).order_by(VenueAsset.created_at.desc()))
        )
        return LayoutContext(
            place_evidence=current.actor.get("place_evidence") if current.number == 0 else
                db.scalar(select(LayoutRevision.actor["place_evidence"]).where(
                    LayoutRevision.layout_id == layout.id, LayoutRevision.number == 0)),
            approved_copy_source=approved_copy_source,
            has_building_tour=any(link.from_pos is not None and scoped.floors[0].id in (link.from_floor, link.to_floor)
                                  for link in geometry.vertical_links),
            layout=layout_out(db, layout, layout.head_number, doc, scoped, for_sheet=True),
            event=event_out(db, event) if event else None,
            venue_id=version.venue_id, venue_version_id=version.id, venue_name=version.venue.name, venue_tier=version.fidelity_tier,
            layouts=[brief(db, item) for item in (event.layouts if event else db.scalars(design_layouts(version.id)))],
            venue_geometry=scoped, floors=[FloorBrief.model_validate(f, from_attributes=True) for f in geometry.floors],
            glb_artifact_id=artifact.id if artifact else None,
            prop_assets=[dto.AssetOut.from_asset(a) for a in prop_rows],
            team_catalog_enabled=db.info.get("workspace_id") is not None,
        )

    @app.get("/v1/layouts/{layout_id}/revisions/{number}")
    def layout_revision(layout_id: uuid.UUID, number: int, db: db_dependency) -> LayoutRevisionOut:
        layout = get_or_404(db, Layout, layout_id)
        revision = db.scalar(select(LayoutRevision).where(LayoutRevision.layout_id == layout.id, LayoutRevision.number == number))
        if revision is None:
            raise HTTPException(404, "배치 리비전을 찾을 수 없습니다")
        geometry = VenueGeometry.model_validate(geometry_for_revision(db, layout, number))
        doc = LayoutDoc.model_validate(revision.doc)
        geometry = geometry.on_floor(doc.floor_id)
        result = layout_out(db, layout, number, doc, geometry, for_sheet=True)
        return LayoutRevisionOut(**result.model_dump(), venue_geometry=geometry)

    @app.post("/v1/layouts/{layout_id}/commands")
    def apply_layout_commands(layout_id: uuid.UUID, body: CommandBatch, db: db_dependency) -> LayoutOut:
        layout = db.scalar(select(Layout).where(Layout.id == layout_id).with_for_update())
        if layout is None:
            raise HTTPException(404, "배치를 찾을 수 없습니다")
        result = apply_layout_batch(db, layout, body)
        if not body.dry_run:
            db.commit()
        return result
