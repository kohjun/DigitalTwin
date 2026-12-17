"""Read-only, geometry-only comparisons. Never estimate traffic from unreviewed plans."""

import hashlib
import json
import math
from typing import Literal

from edt_domain.building_routes import FloorPaths
from edt_domain.compiler import CompileError
from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.schema import LayoutDoc, Point, VenueGeometry
from edt_domain.walkthrough import build_walkthrough
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .event_models import Layout
from .layout_scope import LayoutPin, read_floor
from .place_event_models import EventBrief
from .place_event_plans import assess
from .place_event_routes import _entrance


class MapPlan(BaseModel):
    rooms: list[list[Point]]
    obstacles: list[list[Point]]
    furniture: list[list[Point]]


def map_plan(geometry: VenueGeometry, doc: LayoutDoc) -> MapPlan:
    floor = geometry.on_floor(doc.floor_id).floors[0]

    def outline(item):
        return list(footprint_polygon(item.footprint).exterior.coords)[:-1]

    return MapPlan(
        rooms=[s.boundary for s in floor.spaces],
        obstacles=[outline(o) for o in [*floor.fixed_objects, *floor.columns]]
                  + [zone.boundary for zone in floor.floor_zones if not zone.walkable]
                  + [zone.boundary for zone in floor.no_go_zones],
        furniture=[outline(o) for o in doc.objects if o.blocks_walking],
    )


class DraftReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    pins: list[LayoutPin] = Field(min_length=2, max_length=4)
    participants: int = Field(ge=1, le=1000)
    seat_target: int = Field(ge=0, le=1000)
    aisle_m: float = Field(ge=.4, le=20)
    route_to: Literal["counter", "front", "stage"] | None = None
    budget_krw: int | None = Field(default=None, ge=0, le=10**12)
    room_id: str | None = Field(default=None, min_length=1, max_length=150)


class DraftRow(BaseModel):
    revision: int
    seats: int
    accessible: int
    aisle_m: float | None
    narrowest: Point | None
    aisle: list[Point]
    paths: list[list[Point]]
    plan: MapPlan
    issues: list[str]


class DraftReview(BaseModel):
    fingerprint: str
    participants: int
    seat_target: int
    aisle_m: float
    route: str
    rows: list[DraftRow]
    recommended_index: int | None
    headline: str


class FloorDesign(BaseModel):
    geometry: VenueGeometry
    doc: LayoutDoc


def _paths(design, report, brief):
    """A few seat approaches, never a straight line through an obstacle or an inferred arrival time."""
    entrance = _entrance(design, brief.room_id)
    if not entrance or not report.seat_access:
        return []
    start, _, room = entrance
    objects = {o.id: o for o in design.doc.objects}
    targets = []
    for row in report.seat_access.rows:
        if not row.reachable_ranges:
            continue
        if brief.room_id and not room.covers(footprint_polygon(objects[row.object_id].footprint).representative_point()):
            continue
        lo, hi = row.reachable_ranges[0]
        slot = (lo + hi) // 2
        if row.approach_line:
            a, b = row.approach_line
            t = (slot - .5) / row.seats
            targets.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
        elif circle := row.approach_circle:
            angle = math.radians(circle.first_deg) + math.tau * (slot - 1) / row.seats
            targets.append((circle.center[0] + circle.radius_m * math.cos(angle),
                            circle.center[1] + circle.radius_m * math.sin(angle)))
    if not targets:
        return []
    try:
        graph = FloorPaths(build_walkthrough(design.geometry, design.doc).polygons, [])
    except CompileError:
        return []
    count = min(len(targets), brief.attendees, 8)
    sample = [targets[round(i * (len(targets) - 1) / max(count - 1, 1))] for i in range(count)]
    return [path for end in sample if len(path := graph.path((start.x, start.y), end)) > 1]


def review_drafts(db: Session, request: DraftReviewRequest) -> DraftReview:
    keys = [p.layout_id for p in request.pins]
    if len(set(keys)) != len(keys):
        raise HTTPException(422, "서로 다른 배치안을 선택하세요.")
    layouts = {row.id: row for row in db.scalars(select(Layout).where(Layout.id.in_(keys))
                                                 .order_by(Layout.id).with_for_update(read=True))}
    if len(layouts) != len(keys):
        raise HTTPException(404, "이 팀의 배치안을 찾을 수 없습니다.")
    if len({row.venue_version_id for row in layouts.values()}) != 1:
        raise HTTPException(422, "같은 도면 버전의 배치안을 선택하세요.")
    if any(layouts[p.layout_id].head_number != p.revision for p in request.pins):
        raise HTTPException(409, "배치가 변경됐어요. 새로고침 후 다시 비교하세요.")
    selected = [read_floor(db, layouts[p.layout_id], p.revision) for p in request.pins]
    if len({item.floor.id for item in selected}) != 1:
        raise HTTPException(422, "같은 층의 배치안을 선택하세요.")
    designs = [FloorDesign(geometry=item.geometry.on_floor(item.floor.id), doc=item.doc) for item in selected]
    if request.room_id and not any(s.id == request.room_id for s in selected[0].floor.spaces):
        raise HTTPException(422, "도면의 방이 변경됐어요. 행사 조건에서 방을 다시 선택하세요.")
    brief = EventBrief(attendees=request.participants, seats=request.seat_target, aisle_m=request.aisle_m,
                       budget_krw=request.budget_krw, room_id=request.room_id, route_to=request.route_to)
    rows, candidates = [], []
    for i, design in enumerate(designs):
        report = validate_layout(design.geometry, design.doc)
        assessment = assess(designs[0], design, brief, report)
        route = assessment.route
        # No raw validation messages, object labels, workspace ids or financial details in public reports.
        issues = []
        if report.blocked:
            issues.append("배치 오류를 편집기에서 확인하세요.")
        if assessment.accessible < request.seat_target:
            issues.append(f"접근 가능한 좌석 {request.seat_target - assessment.accessible}석 부족")
        if assessment.standing > assessment.standing_area_m2:
            issues.append("입석 공간 부족")
        if route.width_m is None:
            issues.append(route.note or "통로 확인 필요")
        elif route.width_m + 1e-6 < request.aisle_m:
            issues.append("통로 폭 부족" if route.width_m else "점검 경로 차단")
        if brief.budget_krw is not None and assessment.extra_cost_krw > brief.budget_krw:
            issues.append("추가 대여 예산 초과")
        if not issues and not assessment.problems and not assessment.unverified:
            candidates.append(((route.width_m, min(request.participants, assessment.accessible),
                                -assessment.extra_cost_krw), i))
        rows.append(DraftRow(revision=selected[i].number, seats=assessment.seats, accessible=assessment.accessible,
                             aisle_m=route.width_m, narrowest=route.bottleneck, aisle=route.path,
                             paths=_paths(design, report, brief), plan=map_plan(design.geometry, design.doc), issues=issues))
    top = max((criteria for criteria, _ in candidates), default=None)
    winners = [index for criteria, index in candidates if criteria == top]
    best = winners[0] if len(winners) == 1 else None
    if best is not None:
        headline = (f"{best + 1}안은 통로 최소 폭 {rows[best].aisle_m:g}m, 접근 가능한 좌석 {rows[best].accessible}석입니다. "
                    "조건을 충족한 안 중 통로 폭, 참석자가 이용할 수 있는 좌석 수, 추가 대여비 순으로 비교했습니다.")
    elif winners:
        headline = " · ".join(f"{i + 1}안" for i in winners) + "의 통로 폭, 이용 가능한 좌석과 추가 대여비가 같습니다."
    else:
        headline = "조건을 모두 만족하는 안이 없습니다. 좌석과 통로를 확인하세요."
    payload = [request.model_dump(mode="json"), [d.model_dump(mode="json") for d in designs],
               [row.model_dump(mode="json") for row in rows], best]
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    route_label = {"counter": "카운터", "stage": "무대", "front": "앞쪽"}.get(brief.route_to, "주 통로")
    return DraftReview(fingerprint=digest, participants=request.participants, seat_target=request.seat_target,
                       aisle_m=request.aisle_m, route=("방 입구" if brief.room_id else "입구") + " → " + route_label,
                       rows=rows, recommended_index=best, headline=headline)


def register_drafts(app: FastAPI, db_dependency):
    @app.post("/v1/studio/rehearsals/access")
    def access(body: DraftReviewRequest, db: db_dependency, response: Response) -> DraftReview:
        response.headers["Cache-Control"] = "private, no-store"
        return review_drafts(db, body)
