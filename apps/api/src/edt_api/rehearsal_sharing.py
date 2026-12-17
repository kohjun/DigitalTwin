"""Freeze an evaluated comparison without exposing project, layout or simulation identifiers."""

import re
from collections.abc import Sequence
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import rehearsals
from .event_models import Layout
from .layout_scope import LayoutPin, SelectedFloor
from .rehearsal_drafts import DraftReview, DraftReviewRequest, MapPlan, review_drafts
from .rehearsal_metrics import RehearsalMetrics
from .storage import LocalStorage


class RehearsalPin(BaseModel, extra="forbid"):
    fingerprint: rehearsals.Fingerprint


class DraftReviewPin(RehearsalPin):
    spec: DraftReviewRequest


class SharedDraftReview(DraftReview):
    selected_index: int


class SharedRehearsalSpec(BaseModel):
    participants: int
    arrival_minutes: int
    event_minutes: int = Field(default_factory=int, exclude_if=lambda v: v == 0)
    service_seconds: int
    servers: int
    seat_target: int
    min_aisle_m: float
    route_to: Literal["counter", "front", "stage"] | None = None
    priority: Literal["balanced", "flow", "capacity", "cost"]


class SharedRehearsalOption(BaseModel):
    title: str
    revision: int
    seats: int
    accessible: int
    aisle_m: float | None
    plan: MapPlan
    metrics: RehearsalMetrics
    score: float | None
    eligible: bool
    reasons: list[str]
    issues: list[str]


class SharedRehearsal(BaseModel):
    spec: SharedRehearsalSpec
    repeats: int
    check_in: tuple[float, float]
    assumptions: list[str]
    options: list[SharedRehearsalOption]
    selected_index: int
    recommended_index: int | None
    headline: str
    paired_seeds: int


def _pinned_index(db: Session, selected: SelectedFloor, pins: Sequence[LayoutPin]) -> int:
    keys = [(pin.layout_id, pin.revision) for pin in pins]
    target = (selected.layout.id, selected.number)
    if target not in keys:
        raise HTTPException(409, "비교에 사용한 배치안과 리비전을 선택하세요.")
    # Read actual heads rather than previously loaded ORM objects. Hold all pins until the
    # snapshot commits so a concurrent edit cannot invalidate one option during publication.
    heads = db.execute(select(Layout.id, Layout.head_number).where(
        Layout.venue_version_id == selected.layout.venue_version_id,
        Layout.id.in_([pin.layout_id for pin in pins]),
    ).order_by(Layout.id).with_for_update(read=True))
    if set(heads) != set(keys):
        raise HTTPException(409, "배치가 변경됐습니다. 다시 비교한 뒤 공유하세요.")
    return keys.index(target)


def freeze_draft(db: Session, selected: SelectedFloor, pin: DraftReviewPin) -> SharedDraftReview:
    review = review_drafts(db, pin.spec)
    if review.fingerprint != pin.fingerprint:
        raise HTTPException(409, "동선 검토 조건이나 배치가 바뀌었습니다. 다시 비교한 뒤 공유하세요.")
    index = _pinned_index(db, selected, pin.spec.pins)
    return SharedDraftReview(**review.model_dump(), selected_index=index)


_PRIVATE = re.compile(r"https?://|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|[0-9,]+\s*원|₩", re.IGNORECASE)


def public_notes(notes: list[str]) -> list[str]:
    # Ranking reasons sometimes include estimated costs or the budget shortfall in won.
    return ["예산 조건 미충족" if "예산" in note else note for note in notes
            if "예산" in note or not _PRIVATE.search(note)]


def freeze_rehearsal(
    db: Session, storage: LocalStorage, selected: SelectedFloor, pin: RehearsalPin,
) -> SharedRehearsal:
    study = rehearsals.read_study(db, storage, selected.layout.id, pin.fingerprint)
    if (not study or study.fingerprint != pin.fingerprint or study.stale
            or study.status != "succeeded" or not study.ranking):
        raise HTTPException(409, "같은 배치와 행사 조건으로 시뮬레이션 비교를 완료한 뒤 공유하세요.")
    index = _pinned_index(db, selected, study.options)
    ranking = study.ranking
    rows = {row.id: row for row in ranking.rows}
    options = []
    winner = None
    for number, item in enumerate(study.options):
        row = rows.get(str(item.layout_id))
        if row is None or item.status != "succeeded" or not item.metrics:
            raise HTTPException(409, "모든 배치안의 시뮬레이션 결과가 필요합니다.")
        if row.id == ranking.recommended_id:
            winner = number
        options.append(SharedRehearsalOption(
            title=item.title if not _PRIVATE.search(item.title) else f"배치안 {number + 1}",
            revision=item.revision, seats=item.seats, accessible=item.accessible,
            aisle_m=item.aisle_m, plan=item.plan, metrics=item.metrics,
            score=row.score, eligible=row.eligible, reasons=public_notes(row.reasons),
            issues=public_notes(item.issues),
        ))
    return SharedRehearsal(
        spec=SharedRehearsalSpec.model_validate(study.spec, from_attributes=True),
        repeats=study.repeats, check_in=study.check_in, assumptions=public_notes(study.assumptions),
        options=options, selected_index=index, recommended_index=winner,
        headline="배치안 비교 결과" if _PRIVATE.search(ranking.headline) else ranking.headline,
        paired_seeds=ranking.paired_seeds,
    )
