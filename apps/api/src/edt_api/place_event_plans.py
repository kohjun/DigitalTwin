"""Preview-only event planning. A plan becomes a layout only through the existing explicit save."""

import math
from collections import Counter

from edt_domain.geometry import door_frame, footprint_polygon
from edt_domain.layout_report import LayoutReport, validate_layout
from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict
from shapely.geometry import LineString, Polygon
from shapely.ops import unary_union

from .place_actions import _floor_area, object_kind
from .place_event_layouts import generate_layouts
from .place_event_models import EventAssessment, EventBrief
from .place_event_routes import measure_aisle, with_event_route
from .place_reconstruction import Snapshot
from .places import PlacePreview, PlaceSketch


class EventPlanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sketch: PlaceSketch
    brief: EventBrief


class EventProposal(BaseModel):
    title: str
    preview: PlacePreview
    assessment: EventAssessment


class EventComparison(BaseModel):
    baseline: EventAssessment
    proposals: list[EventProposal]
    guidance: list[str]


def normalize(source: Snapshot, request: EventBrief) -> EventBrief:
    rooms = source.geometry.floors[0].spaces
    room = request.room_id
    if room:
        matches = [s for s in rooms if room in (s.id, s.name) or room == "?"]
        if len(matches) == 1:
            room = matches[0].id
    scope = next((Polygon(s.boundary) for s in rooms if s.id == room), None)
    seats = request.seats
    if seats is None:
        if request.attendees:
            seats = math.ceil(request.attendees / 4) if request.purpose == "networking" else request.attendees
        else:
            seats = sum((o.seat_count or 0) for o in source.doc.objects if _inside(o, scope)) or 12
    return request.model_copy(update={
        "purpose": request.purpose or "general", "room_id": room, "seats": seats,
        "attendees": request.attendees or seats or None, "aisle_m": request.aisle_m or source.doc.min_aisle_m,
    })


def _inside(item, room):
    return room is None or room.covers(footprint_polygon(item.footprint).representative_point())


def _kind(item):
    if "counter" in (item.model_preset or "") or item.label.endswith("카운터"):
        return "counter"
    if item.type == "stage" or item.label.endswith("무대"):
        return "stage"
    return object_kind(item) or item.type


def _inventory(items):
    return Counter(_kind(o) for o in items if o.blocks_walking)


def _standing_area(snapshot, room, width):
    # A design allowance, not a capacity rating. Keep seated approaches and the aisle clear.
    doc = snapshot.doc.model_copy(update={"min_aisle_m": max(width, snapshot.doc.min_aisle_m)})
    area = _floor_area(snapshot.model_copy(update={"doc": doc}))
    if room is not None:
        area = area.intersection(room)
    occupied = [footprint_polygon(o.footprint).buffer(.35) for o in doc.objects if o.blocks_walking]
    # LayoutDoc.zones are observation regions, not physical barriers.
    return math.floor(area.difference(unary_union(occupied)).area * 10) / 10


def _window_seats(floor, items):
    spaces = {s.id: s.boundary for s in floor.spaces}
    windows = []
    for opening in floor.openings:
        if opening.kind == "window" and opening.source in ("observed", "measured", "drawing"):
            frame = door_frame(spaces[opening.space_id], opening)
            if frame:
                windows.append(LineString([frame.start, frame.end]))
    if not windows:
        return None
    return sum((item.seat_count or 0) for item in items if item.seat_count and any(
        footprint_polygon(item.footprint).centroid.distance(segment) <= 1.5 for segment in windows))


def assess(source: Snapshot, candidate: Snapshot, brief: EventBrief, report: LayoutReport) -> EventAssessment:
    floor = candidate.geometry.floors[0]
    room = next((Polygon(s.boundary) for s in floor.spaces if s.id == brief.room_id), None)
    items = [o for o in candidate.doc.objects if _inside(o, room)]
    furniture = _inventory(items)
    added = furniture - _inventory(o for o in source.doc.objects if _inside(o, room))
    # Same indicative per-unit rental prices as LayoutOptimizer. Reuse equivalent existing items.
    cost = 3000 * added["chair"] + 10000 * added["table"]
    seats = sum((item.seat_count or 0) for item in items)
    ids = {o.id for o in items}
    rows = report.seat_access.rows if report.seat_access else []
    accessible = sum((r.reachable or 0) for r in rows if r.object_id in ids)
    standing = max(0, (brief.attendees or 0) - accessible)
    area = _standing_area(with_event_route(candidate, brief), room, brief.aisle_m)
    route = measure_aisle(candidate, brief, report)
    problems, unknown = [], []
    if brief.room_id and room is None:
        unknown.append("비교할 방을 다시 선택하세요.")
    if report.blocked:
        problems.append(next(i.message for i in report.issues if i.severity == "error"))
    if accessible < brief.seats:
        problems.append(f"접근 가능한 좌석 {brief.seats - accessible}석 부족")
    if standing > area:
        problems.append(f"입석 {standing}명에 필요한 여유 공간 {standing - area:.1f}㎡ 부족")
    if route.width_m is None:
        unknown.append(route.note or "통로 폭을 확인할 수 없어요.")
    elif route.width_m + 1e-6 < brief.aisle_m:
        problems.append(f"최소 폭 {route.width_m:g}m가 요청한 {brief.aisle_m:g}m보다 좁아요.")
    if brief.budget_krw is not None and cost > brief.budget_krw:
        problems.append(f"추가 대여비가 예산을 {cost - brief.budget_krw:,}원 초과해요.")
    old = {o.id: o for o in source.doc.objects}
    new = {o.id: o for o in candidate.doc.objects}
    pinned = set(brief.fixed_ids) | {o.id for o in old.values() if _kind(o) in brief.keep_kinds}
    if any(key not in old or new.get(key) != old[key] for key in pinned):
        problems.append("고정한 물체를 같은 위치에 유지할 수 없어요.")
    return EventAssessment(brief=brief, seats=seats, accessible=accessible, standing=standing, standing_area_m2=area,
                           furniture=sum(furniture.values()), tables=furniture["table"], extra_cost_krw=cost,
                           route=route, window_seats=_window_seats(floor, items), problems=problems, unverified=unknown)


def compare(source: Snapshot, request: EventBrief, preview) -> EventComparison:
    brief = normalize(source, request)
    rooms = source.geometry.floors[0].spaces
    if brief.room_id and not any(s.id == brief.room_id for s in rooms):
        raise HTTPException(422, "어느 방에서 비교할까요? 행사 조건에서 방을 선택하세요. " +
                            ", ".join(s.name for s in rooms[:6]))
    if set(brief.fixed_ids) - {o.id for o in source.doc.objects}:
        raise HTTPException(422, "고정할 가구를 해당 배치안에서 먼저 선택해 주세요.")
    baseline = assess(source, source, brief, validate_layout(source.geometry, source.doc))
    guidance = []
    if request.seats is None:
        guidance.append(f"좌석 수는 {brief.seats}석으로 제안했어요. 행사 조건에서 변경할 수 있어요.")
    if brief.prefer_window and baseline.window_seats is None:
        guidance.append("창문 위치가 확인되지 않아 창가 선호는 평가하지 않았어요.")
    if brief.seats > 96:
        guidance.append("자동 생성은 목표 좌석 96석까지 지원해요. 구역이나 회차를 나눠 주세요.")
        return EventComparison(baseline=baseline, proposals=[], guidance=guidance)
    options, rejected = [], []
    for index, (title, candidate) in enumerate(generate_layouts(with_event_route(source, brief), brief)):
        if candidate.doc.objects == source.doc.objects:
            continue
        report = validate_layout(candidate.geometry, candidate.doc)
        result = assess(source, candidate, brief, report)
        if result.problems:
            rejected.append(result.problems)
            continue
        rank = (bool(result.unverified), -(result.window_seats or 0) if brief.prefer_window else 0, index)
        options.append((rank, title, candidate, result))
    proposals = [EventProposal(title=title, preview=preview(candidate), assessment=result)
                 for _, title, candidate, result in sorted(options, key=lambda row: row[0])[:3]]
    if baseline.unverified:
        guidance.extend(baseline.unverified)
    if not proposals:
        if rejected:
            guidance.extend(min(rejected, key=len))
        else:
            guidance.append(f"{brief.seats}석과 통로 {brief.aisle_m:g}m를 함께 확보하는 새 배치를 찾지 못했어요.")
        guidance.append("인원·좌석을 조정하거나 더 넓은 공간에서 다시 비교해 보세요. 요청 조건과 기존 배치는 유지했어요.")
    return EventComparison(baseline=baseline, proposals=proposals, guidance=guidance)


def register_event_plans(app: FastAPI, current, preview, scope):
    @app.post("/v1/places/event-plans")
    def compare_event(body: EventPlanRequest, request: Request, response: Response) -> EventComparison:
        response.headers["Cache-Control"] = "private, no-store"
        workspace_id = scope(body.sketch, request)
        source = current(body.sketch, workspace_id)
        return compare(source, body.brief, lambda option: preview(option, workspace_id))
