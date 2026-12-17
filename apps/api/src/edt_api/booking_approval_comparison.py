"""Compare elapsed booking-to-approval time against the installation actually reused."""

import uuid
from datetime import datetime
from typing import Literal

from fastapi import FastAPI, Response
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .approved_bookings import REGISTRY_QUERY, workspace
from .event_models import BookingCopyReceipt, Event, Layout, LayoutRevision
from .workspace_models import DesignReview


class BookingApprovalMetrics(BaseModel):
    event_id: uuid.UUID
    event_name: str
    created_at: datetime
    approved_at: datetime | None
    approved_layout_id: uuid.UUID | None
    approved_layout_name: str | None
    approved_revision: int | None
    approved_option: Literal["a", "b"] | None
    approved_review_id: uuid.UUID | None
    elapsed_seconds: int | None
    saved_edit_batches: int
    change_request_count: int


SourceKind = Literal["previous_booking", "design_project", "unlinked", "unavailable"]


class BookingApprovalComparison(BaseModel):
    as_of: datetime
    source_kind: SourceKind
    current: BookingApprovalMetrics
    previous: BookingApprovalMetrics | None


def metrics(db: Session, workspace_id: uuid.UUID, event: Event, as_of: datetime,
            approval: DesignReview | None = None) -> BookingApprovalMetrics:
    layouts = dict(db.execute(select(Layout.id, Layout.name).where(Layout.event_id == event.id)).all())
    review_scope = (DesignReview.workspace_id == workspace_id, DesignReview.layout_id.in_(layouts),
                    DesignReview.submitted_at >= event.created_at)
    if approval is None:
        approval = db.scalar(select(DesignReview).where(*review_scope, DesignReview.decision == "approved",
            DesignReview.submitted_at <= as_of).order_by(DesignReview.submitted_at, DesignReview.share_id).limit(1),
            execution_options=REGISTRY_QUERY)
    cutoff = approval.submitted_at if approval else as_of
    changes = db.scalar(select(func.count()).select_from(DesignReview).where(
        *review_scope, DesignReview.decision == "changes_requested", DesignReview.submitted_at <= cutoff),
        execution_options=REGISTRY_QUERY)
    edits = db.scalar(select(func.count()).select_from(LayoutRevision).where(
        LayoutRevision.layout_id.in_(layouts), LayoutRevision.number > 0,
        func.jsonb_array_length(LayoutRevision.commands) > 0,
        LayoutRevision.created_at.between(event.created_at, cutoff)))
    name = None
    if approval:
        name = approval.scope[0]["layout_name"] if approval.scope else layouts[approval.layout_id]
    return BookingApprovalMetrics(event_id=event.id, event_name=event.name, created_at=event.created_at,
        approved_at=approval.submitted_at if approval else None,
        approved_layout_id=approval.layout_id if approval else None, approved_layout_name=name,
        approved_revision=approval.revision if approval else None, approved_option=approval.option if approval else None,
        approved_review_id=approval.share_id if approval else None,
        elapsed_seconds=int((cutoff - event.created_at).total_seconds()) if approval else None,
        saved_edit_batches=edits, change_request_count=changes)


def previous_booking(db: Session, workspace_id: uuid.UUID, event: Event, as_of: datetime
                     ) -> tuple[SourceKind, BookingApprovalMetrics | None]:
    # The same source approval is stored on each copied floor. Later alternatives
    # can have an ordinary r0 with no provenance and must not change this link.
    provenance = LayoutRevision.actor["approved_review_id"].as_string()
    sources = db.scalars(select(provenance).join(Layout, Layout.id == LayoutRevision.layout_id)
                    .where(Layout.event_id == event.id, LayoutRevision.number == 0, provenance.is_not(None))
                    .distinct()).all()
    if not sources:
        copied = db.scalar(select(BookingCopyReceipt.request_id).where(BookingCopyReceipt.event_id == event.id))
        return ("unavailable" if copied else "unlinked"), None
    if len(sources) != 1:
        return "unavailable", None
    try:
        source_id = uuid.UUID(sources[0])
    except ValueError:
        return "unavailable", None
    chosen = db.scalar(select(DesignReview).where(DesignReview.workspace_id == workspace_id,
        DesignReview.share_id == source_id, DesignReview.decision == "approved"), execution_options=REGISTRY_QUERY)
    if chosen is None or chosen.submitted_at > min(as_of, event.created_at):
        return "unavailable", None
    source = db.get(Layout, chosen.layout_id)
    if source is None:
        return "unavailable", None
    if source.event_id is None:
        return "design_project", None
    parent = source.event
    if parent.id == event.id or chosen.submitted_at < parent.created_at:
        return "unavailable", None
    return "previous_booking", metrics(db, workspace_id, parent, as_of, approval=chosen)


def register(app: FastAPI, analysis_db, get_or_404) -> None:
    @app.get("/v1/events/{event_id}/approval-comparison")
    def comparison(event_id: uuid.UUID, response: Response, db: analysis_db) -> BookingApprovalComparison:
        workspace_id = workspace(db)
        event = get_or_404(db, Event, event_id)
        response.headers["Cache-Control"] = "private, no-store"
        as_of = db.scalar(select(func.now()))
        source_kind, previous = previous_booking(db, workspace_id, event, as_of)
        return BookingApprovalComparison(as_of=as_of, source_kind=source_kind,
            current=metrics(db, workspace_id, event, as_of), previous=previous)
