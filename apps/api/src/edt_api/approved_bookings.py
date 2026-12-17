"""Resolve the team's retained approval to the exact floors used for a new booking."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

from edt_domain.schema import LayoutDoc, VenueGeometry
from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import func, select, tuple_
from sqlalchemy.orm import Session, aliased, joinedload

from .event_models import Event, InstallationCheck, Layout, LayoutRevision, geometry_for_revision
from .installation_checks import receipt
from .layout_scope import FloorChoice, LayoutPin, SelectedFloor, building_geometry
from .models import VenueVersion
from .workspace_models import DesignReview

# DesignReview lives in the account registry. All other statements in the
# transaction keep the workspace schema supplied by the request's connection.
REGISTRY_QUERY = {"schema_translate_map": {None: "public"}}


class ApprovedBookingBrief(BaseModel):
    share_id: uuid.UUID
    option: Literal["a", "b"] | None
    layout_name: str
    revision: int
    floor_count: int
    reviewer: str
    submitted_at: datetime


class ApprovedBookingFloor(FloorChoice):
    measured_items: int = 0
    outside_tolerance: int = 0
    below_minimum: int = 0


class ApprovedBookingSource(ApprovedBookingBrief):
    venue_version_id: uuid.UUID
    venue_name: str
    event_id: uuid.UUID | None
    event_name: str | None
    floors: list[ApprovedBookingFloor]


def workspace(db: Session) -> uuid.UUID:
    workspace_id = db.info.get("workspace_id")
    if workspace_id is None:
        raise HTTPException(401, "고객 확정 기록을 보려면 팀 워크스페이스에 로그인하세요")
    return workspace_id


def approved_review(db: Session, share_id: uuid.UUID) -> DesignReview:
    workspace_id = workspace(db)
    review = db.scalar(select(DesignReview).where(
        DesignReview.share_id == share_id, DesignReview.workspace_id == workspace_id), execution_options=REGISTRY_QUERY)
    if review is None:
        raise HTTPException(404, "이 팀의 고객 확정 기록을 찾을 수 없습니다")
    if review.decision != "approved":
        raise HTTPException(422, "고객이 확정한 배치만 다음 예약으로 가져올 수 있습니다")
    return review


def _brief(review: DesignReview, layout_name: str) -> ApprovedBookingBrief:
    return ApprovedBookingBrief(share_id=review.share_id, option=review.option,
        layout_name=review.scope[0]["layout_name"] if review.scope else layout_name,
        revision=review.revision, floor_count=len(review.scope) or 1,
        reviewer=review.reviewer, submitted_at=review.submitted_at)


def event_sources(db: Session, event_id: uuid.UUID) -> list[ApprovedBookingBrief]:
    workspace_id = workspace(db)
    if db.get(Event, event_id) is None:
        raise HTTPException(404, "예약을 찾을 수 없습니다")
    names = dict(db.execute(select(Layout.id, Layout.name).where(Layout.event_id == event_id)).all())
    if not names:
        return []
    reviews = db.scalars(select(DesignReview).where(
        DesignReview.workspace_id == workspace_id, DesignReview.decision == "approved",
        DesignReview.layout_id.in_(names)).order_by(DesignReview.submitted_at.desc(), DesignReview.share_id),
        execution_options=REGISTRY_QUERY)
    return [_brief(review, names[review.layout_id]) for review in reviews]


@dataclass
class ApprovedFloor:
    choice: FloorChoice
    revision: LayoutRevision
    geometry: VenueGeometry

    def selection(self, geometry: VenueGeometry) -> SelectedFloor:
        doc = LayoutDoc.model_validate(self.revision.doc)
        return SelectedFloor(self.revision.layout, self.revision.number, doc, geometry, geometry.on_floor(doc.floor_id).floors[0])


def approved_floors(db: Session, review: DesignReview) -> list[ApprovedFloor]:
    frozen = [FloorChoice.model_validate(row) for row in review.scope]
    primary = LayoutPin(layout_id=review.layout_id, revision=review.revision)
    pins = frozen or [primary]
    keys = [(pin.layout_id, pin.revision) for pin in pins]
    revisions = {(row.layout_id, row.number): row for row in db.scalars(select(LayoutRevision)
        .options(joinedload(LayoutRevision.layout))
        .where(tuple_(LayoutRevision.layout_id, LayoutRevision.number).in_(keys)))}
    if keys[0] != (review.layout_id, review.revision) or len(revisions) != len(keys):
        raise HTTPException(409, "확정한 층별 배치 버전을 모두 찾을 수 없습니다")
    base = revisions[keys[0]].layout
    floors = []
    seen = set()
    for index, key in enumerate(keys):
        revision = revisions[key]
        layout = revision.layout
        if layout.venue_version_id != base.venue_version_id or layout.event_id not in (None, base.event_id):
            raise HTTPException(409, "확정한 층이 다른 공간 또는 예약에 속합니다")
        geometry = VenueGeometry.model_validate(geometry_for_revision(db, layout, revision.number))
        try:
            floor = geometry.on_floor(revision.doc.get("floor_id")).floors[0]
        except ValueError as error:
            raise HTTPException(409, "확정한 배치에서 층 도면을 찾을 수 없습니다") from error
        choice = frozen[index] if frozen else FloorChoice(**primary.model_dump(), layout_name=layout.name,
                                                         floor_id=floor.id, floor_name=floor.name)
        if choice.floor_id != floor.id or floor.id in seen:
            raise HTTPException(409, "확정 기록의 층과 저장된 배치의 층이 일치하지 않습니다")
        seen.add(floor.id)
        floors.append(ApprovedFloor(choice, revision, geometry))
    return floors


def check_current_plan(floors: list[ApprovedFloor], version: VenueVersion) -> None:
    if floors[0].revision.layout.venue_version_id != version.id:
        raise HTTPException(422, "확정안과 같은 공간 버전으로 예약을 만드세요")
    current = VenueGeometry.model_validate(version.geometry)
    for floor in floors:
        key = floor.revision.doc.get("floor_id")
        try:
            matches = floor.geometry.on_floor(key) == current.on_floor(key)
        except ValueError:
            matches = False
        if not matches:
            raise HTTPException(409, f"{floor.choice.floor_name}의 확정 도면이 현재 승인 도면과 다릅니다")
    if len(floors) > 1:
        try:
            previous = building_geometry([floor.selection(floor.geometry) for floor in floors])
            upcoming = building_geometry([floor.selection(current) for floor in floors])
        except HTTPException as error:
            raise HTTPException(409, "확정한 층 사이의 연결 통로를 현재 도면에서 확인할 수 없습니다") from error
        if previous.vertical_links != upcoming.vertical_links:
            raise HTTPException(409, "확정한 층 사이의 연결 통로가 현재 승인 도면과 다릅니다")


def new_layouts(db: Session, share_id: uuid.UUID, version: VenueVersion) -> list[Layout]:
    floors = approved_floors(db, approved_review(db, share_id))
    check_current_plan(floors, version)
    layouts = []
    placed_at = datetime.now(UTC)
    for position, floor in enumerate(floors):
        # Event.layouts orders by creation time. Keep the primary floor first after reload.
        layout = Layout(name=floor.choice.layout_name, venue_version_id=version.id,
                        created_at=placed_at + timedelta(microseconds=position))
        actor = {"kind": "user", "source_layout_id": str(floor.choice.layout_id),
                 "source_revision": floor.choice.revision, "approved_review_id": str(share_id),
                 "approved_copy_source": floor.choice.model_dump(mode="json")}
        layout.revisions.append(LayoutRevision(number=0, doc=floor.revision.doc, commands=[], actor=actor))
        layouts.append(layout)
    return layouts


def source_detail(db: Session, review: DesignReview) -> ApprovedBookingSource:
    floors = approved_floors(db, review)
    primary = floors[0].revision.layout
    summaries = {floor.revision.id: ApprovedBookingFloor(**floor.choice.model_dump()) for floor in floors}
    rank = func.row_number().over(
        partition_by=(InstallationCheck.revision_id, InstallationCheck.target["kind"].as_string(),
                      InstallationCheck.target["key"].as_string()),
        order_by=(InstallationCheck.recorded_at.desc(), InstallationCheck.submission_id))
    ranked = select(InstallationCheck, rank.label("rank")).where(InstallationCheck.revision_id.in_(summaries)).subquery()
    records = db.scalars(select(aliased(InstallationCheck, ranked)).where(ranked.c.rank == 1))
    for row in records:
        result = receipt(row)
        summary = summaries[row.revision_id]
        summary.measured_items += 1
        summary.outside_tolerance += int(not result.within_tolerance)
        summary.below_minimum += int(result.meets_minimum is False)
    return ApprovedBookingSource(**_brief(review, primary.name).model_dump(),
        venue_version_id=primary.venue_version_id, venue_name=primary.venue_version.venue.name,
        event_id=primary.event_id, event_name=primary.event.name if primary.event else None,
        floors=list(summaries.values()))
