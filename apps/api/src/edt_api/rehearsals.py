"""Pair saved layout revisions under one repeatable admission or full-event exercise."""

import hashlib
import json
import math
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from edt_agent.rehearsal import audit_summary, execution_input, plan_rehearsal
from edt_domain.compiler import compile_space
from edt_domain.geometry import SERVICE_SPOT_SPACING_M, door_frame, footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.schema import (
    Bin,
    DemandPlan,
    FixedDist,
    Itinerary,
    LayoutDoc,
    LayoutObject,
    QueueSpec,
    RectFootprint,
    ServersService,
    TimeWindow,
    VenueGeometry,
)
from edt_domain.simulation_input import default_demand
from edt_domain.space_project import EventSetup, SpaceProject, environment_of
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, Field, model_validator
from shapely.geometry import Polygon
from shapely.ops import unary_union
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from . import simulation_usage, simulations
from .event_models import Layout, LayoutRevision
from .layout_scope import LayoutPin
from .models import VenueVersion
from .place_actions import _spot
from .place_event_models import EventBrief
from .place_event_plans import assess
from .rehearsal_drafts import FloorDesign, MapPlan, map_plan
from .rehearsal_metrics import CHECK_IN, RehearsalMetrics, RehearsalRanking, recommend, summarize
from .sim_models import SimulationBatch
from .storage import LocalStorage

SEEDS = [simulations.FIRST_SEED + i for i in range(3)]
KEY = simulations.PAIRED_REHEARSAL
Fingerprint = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
Status = Literal["preview", "queued", "running", "succeeded", "failed", "degraded"]


class RehearsalSpec(BaseModel, extra="forbid"):
    layouts: list[LayoutPin] = Field(min_length=2, max_length=4)
    participants: int = Field(ge=1, le=1000, strict=True)
    arrival_minutes: int = Field(default=10, ge=1, le=60, strict=True)
    event_minutes: int = Field(default_factory=int, ge=0, le=120, strict=True, exclude_if=lambda v: v == 0)
    service_seconds: int = Field(default=20, ge=1, le=120, strict=True)
    servers: int = Field(default=2, ge=1, le=4, strict=True)
    seat_target: int = Field(default=0, ge=0, le=1000, strict=True)
    min_aisle_m: float = Field(default=0, ge=0, le=20, allow_inf_nan=False)
    room_id: str | None = Field(default=None, min_length=1, max_length=150)
    route_to: Literal["counter", "front", "stage"] | None = None
    priority: Literal["balanced", "flow", "capacity", "cost"] = "balanced"
    budget_krw: int | None = Field(default=None, ge=0, le=10**12, strict=True)

    @model_validator(mode="after")
    def distinct(self):
        if len({p.layout_id for p in self.layouts}) != len(self.layouts):
            raise ValueError("서로 다른 배치안을 선택하세요.")
        return self


class RehearsalRequest(BaseModel, extra="forbid"):
    spec: RehearsalSpec
    fingerprint: Fingerprint


class RehearsalOption(LayoutPin):
    title: str
    seats: int
    accessible: int
    cost: int
    aisle_m: float | None
    issues: list[str]
    plan: MapPlan
    status: Status = "preview"
    completed: int = 0
    batch_id: UUID | None = None
    error: str | None = None
    metrics: RehearsalMetrics | None = None


class RehearsalStudy(BaseModel):
    spec: RehearsalSpec
    fingerprint: Fingerprint
    check_in: tuple[float, float]
    assumptions: list[str]
    estimated_runs: int
    repeats: int = len(SEEDS)
    seeds: list[int] = SEEDS
    stale: bool = False
    status: Status = "preview"
    options: list[RehearsalOption]
    ranking: RehearsalRanking | None = None


def _load(db: Session, spec: RehearsalSpec, lock: bool):
    # Same lock order as replace_geometry and place conversation saves.
    ids = [pin.layout_id for pin in spec.layouts]
    version_id = db.scalar(select(Layout.venue_version_id).where(Layout.id == ids[0]))
    version = db.get(VenueVersion, version_id, with_for_update=lock) if version_id else None
    query = select(Layout).where(Layout.id.in_(ids), Layout.venue_version_id == version_id).order_by(Layout.id)
    layouts = {layout.id: layout for layout in db.scalars(query.with_for_update() if lock else query)}
    if version is None or len(layouts) != len(ids):
        raise HTTPException(404, "같은 공간 버전에 저장한 배치안을 선택하세요.")
    if version.status != "approved" or version.fidelity_tier != "standard":
        raise HTTPException(422, "수치 비교는 실측과 출입구를 검수한 Standard 승인 공간에서만 가능합니다. 초안은 동선을 점검하세요.")
    if any(layouts[pin.layout_id].head_number != pin.revision for pin in spec.layouts):
        raise HTTPException(409, "저장된 배치안이 바뀌었습니다. 다시 열어 비교 조건을 확인하세요.")
    revisions = [simulations.head_revision(db, layouts[key]) for key in ids]
    docs = [LayoutDoc.model_validate(row.doc) for row in revisions]
    geometry = VenueGeometry.model_validate(version.geometry)
    if len({doc.floor_id or geometry.floors[0].id for doc in docs}) != 1:
        raise HTTPException(422, "같은 층의 배치안을 선택하세요.")
    return version, geometry.on_floor(docs[0].floor_id), revisions, docs


def _common_area(geometry: VenueGeometry, docs: list[LayoutDoc], room_id: str | None):
    """Use only the entry-connected body clearance shared by all options, away from doors."""
    floor = geometry.floors[0]
    rooms = {s.id: s.boundary for s in floor.spaces}
    if room_id and room_id not in rooms:
        raise ValueError("선택한 방이 없습니다. 행사 조건을 확인하세요.")
    common = Polygon(rooms[room_id]) if room_id else unary_union([Polygon(ring) for ring in rooms.values()])
    for door in floor.openings:
        if door.kind == "door" and (frame := door_frame(rooms[door.space_id], door)):
            common = common.difference(frame.strip(-1.05, 1.05))
    gates = None
    for doc in docs:
        space = compile_space(geometry, doc)
        if space.errors:
            raise ValueError(space.errors[0].message)
        portals = [(p.opening_id, p.is_entry, p.is_exit) for p in space.portals if p.is_entry or p.is_exit]
        if gates is not None and portals != gates:
            raise ValueError("모든 배치안의 입구와 출구를 똑같이 지정하세요.")
        gates = portals
        entry = next(p for p in space.portals if p.is_entry)
        parts = getattr(space.clear, "geoms", [space.clear])
        reachable = next((p for p in parts if p.covers(entry.apron.representative_point())), None)
        if reachable is None or any(not reachable.covers(p.apron.representative_point()) for p in space.portals
                                    if p.is_entry or p.is_exit):
            raise ValueError("모든 출입구가 연결되도록 보행 공간을 확보하세요.")
        decor = [footprint_polygon(o.footprint) for o in doc.objects
                 if not o.blocks_walking and o.model_preset != "woven_rug" and o.mount_offset_m == 0]
        common = common.intersection(reachable).difference(unary_union(decor))
    return common


def _check_in(area, spec: RehearsalSpec, end: str) -> LayoutObject:
    """Search a bounded grid for one clear rectangular queue and its row of servers."""
    width = (spec.servers - 1) * SERVICE_SPOT_SPACING_M + .24
    center = area.centroid
    for slots in range(6, 1, -1):
        length = .6 * slots + .02
        for dx, dy in ((1, 0), (0, 1)):
            size = (length + .5, width) if dx else (width, length + .5)
            pos = _spot(area, size, lambda p: math.dist(p, center.coords[0]), margin=.06)
            if not pos:
                continue
            x, y = pos

            def along(offset, x=x, y=y, dx=dx, dy=dy, length=length):
                return x + dx * (offset + length / 2 - .15), y + dy * (offset + length / 2 - .15)

            return LayoutObject(
                id=CHECK_IN, type="reception", label="공통 가상 접수처", blocks_walking=False, height_m=.01,
                footprint=RectFootprint(shape="rect", center=along(.25), size=(.1, .1)),
                service=ServersService(
                    mode="servers", units=spec.servers, service_time_s=FixedDist(dist="fixed", value=spec.service_seconds),
                    hours=[TimeWindow(start="09:00", end=end)], access_point=along(0), source="estimated",
                    queue=QueueSpec(path=[along(-.6), along(-length)], on_full="wait_outside"),
                ),
            )
    raise ValueError("모든 배치에서 함께 쓸 접수·대기 공간이 없습니다. 창구 수를 줄이거나 공통 통로를 확보하세요.")


def _clock(minutes: int) -> str:
    return f"{9 + minutes // 60:02d}:{minutes % 60:02d}"


def _demand(spec: RehearsalSpec) -> DemandPlan:
    count = spec.participants
    # Allow for the slowest queue draining after the last arrival, including walking between slots.
    finish = spec.arrival_minutes + math.ceil((spec.service_seconds + 4) * count / (60 * spec.servers)) + 5
    if finish > 180:
        raise ValueError("예상 접수 시간이 3시간을 넘습니다. 창구를 늘리거나 입장을 회차로 나눠 주세요.")
    start, end = _clock(spec.arrival_minutes), _clock(finish)
    demand = default_demand(start, end, count)
    return DemandPlan(
        schema_version="1.0", total_participants=count,
        arrival=demand.arrival.model_copy(update={
            "gate_open": "09:00", "bins": [Bin(start="09:00", end=start, count=count)], "group_size": {"1": 1.0},
        }),
        departure=demand.departure.model_copy(update={"bins": [Bin(start=_clock(finish - 1), end=end, count=count)]}),
        profiles=[demand.profiles[0].model_copy(update={"visit_probability": {CHECK_IN: 1}})],
        itinerary=Itinerary(prefix=[CHECK_IN], free_visit=False, event_minutes=spec.event_minutes,
                            event_room_id=spec.room_id if spec.event_minutes else None),
    )


def _exercise_doc(doc: LayoutDoc, station: LayoutObject) -> LayoutDoc:
    # The template otherwise adds visits for every booth, stage, food outlet, etc. Keep all
    # obstacles exactly as drawn, isolating the same registration task on a disposable copy.
    objects = [o.model_copy(update={"type": "prop", "service": None}) if o.service or
               o.type in {"booth", "stage", "food", "photo_zone", "reception", "rest_area"} else o
               for o in doc.objects]
    return doc.model_copy(update={"objects": [*objects, station], "staff": []})


def _option(source: FloorDesign, design: FloorDesign, row: LayoutRevision, spec: RehearsalSpec) -> RehearsalOption:
    brief = EventBrief(attendees=spec.participants, seats=spec.seat_target,
                       aisle_m=max(.4, spec.min_aisle_m or design.doc.min_aisle_m),
                       room_id=spec.room_id, route_to=spec.route_to)
    report = validate_layout(design.geometry, design.doc)
    result = assess(source, design, brief, report)
    issues = []
    if result.standing > result.standing_area_m2:
        issues.append("입석 공간 부족")
    width = result.route.width_m
    if spec.min_aisle_m or spec.route_to:
        if width is None:
            issues.append(result.route.note or "통로 확인 필요")
        elif not width or width + 1e-6 < spec.min_aisle_m:
            issues.append("통로 폭 부족" if width else "점검 경로 차단")
    if result.accessible < spec.seat_target:
        issues.append(f"접근 가능한 좌석 {spec.seat_target - result.accessible}석 부족")
    if spec.budget_krw is not None and result.extra_cost_krw > spec.budget_krw:
        issues.append("추가 대여 예산 초과")
    return RehearsalOption(layout_id=row.layout_id, revision=row.number, title=row.layout.name,
                           seats=result.seats, accessible=result.accessible, cost=result.extra_cost_krw,
                           aisle_m=width, issues=issues, plan=map_plan(design.geometry, design.doc))


def _prepare(db: Session, spec: RehearsalSpec, compiler: str, *, lock: bool):
    version, geometry, rows, docs = _load(db, spec, lock)
    demand = _demand(spec)
    station = _check_in(_common_area(geometry, docs, spec.room_id), spec, demand.departure.bins[-1].end)
    assumptions = [
        "각자 균등하게 입장해 공통 가상 접수처를 거쳐 퇴장합니다. 대기열이 가득 차면 입장 전에 기다립니다.",
        "평균 대기는 입장 전 대기와 접수 줄 대기의 합입니다. 접수 대기 P90과 최대 대기열은 접수처 기준입니다.",
        "좌석 접근과 통로 폭은 평면에서 확인합니다. 착석·개별 시설 방문·기존 직원 배치는 이동 모형에서 제외합니다.",
        "추가 대여비는 첫 배치안 대비 의자·테이블 증가분으로 추산합니다.",
        "현장 보정 전의 비교용 추정치입니다. 대피나 법정 수용 인원 판단에 사용할 수 없습니다.",
    ]
    if spec.event_minutes:
        assumptions[0] = "균등 입장 후 공통 가상 접수처를 거쳐 각자 자리로 이동합니다. 대기열이 가득 차면 입장 전에 기다립니다."
        assumptions[2:3] = [
            "접근 가능한 좌석을 한 명씩 배정하고 남는 인원은 입석으로 참여합니다. 개별 시설 이용과 기존 직원 배치는 제외합니다.",
            f"본행사 {spec.event_minutes}분에는 중간 이동과 복귀가 포함됩니다. 종료 후 마지막 사람이 나갈 때까지 퇴장 시간을 잽니다.",
            "자리 접근이 지연되면 입석으로 전환합니다. 보행 밀도는 착석 중인 사람을 제외하고 계산합니다.",
            "참가자마다 이동·복귀·퇴장 시점이 다릅니다. 자리에 남거나 가까운 사람들과 대화하고, 혼자 걸을 수도 있습니다.",
            "대화는 참여 인원과 관계없이 한 모임을 1회로 셉니다. 3명 이상이 앉아서 나눈 대화는 착석 대화와 그룹 대화에 모두 포함됩니다.",
        ]
    options, prepared = [], []
    source = FloorDesign(geometry=geometry, doc=docs[0])
    for row, doc in zip(rows, docs, strict=True):
        project = SpaceProject(
            project_id=str(row.layout_id), name=row.layout.name, revision=row.number,
            environment=environment_of(geometry), venue=geometry, layout=_exercise_doc(doc, station),
            event=EventSetup(name="배치안 비교", demand=demand, seeds=SEEDS),
        )
        report = plan_rehearsal(project, compiler_version=compiler)
        frozen = execution_input(report)
        if frozen.demand != demand:
            raise ValueError("공통 입장 조건을 적용할 수 없습니다. 시설 설정을 확인하세요.")
        options.append(_option(source, FloorDesign(geometry=geometry, doc=doc), row, spec))
        trust = {
            "venue_fidelity": version.fidelity_tier,
            "geometry_hash": hashlib.sha256(geometry.model_dump_json().encode()).hexdigest(),
            "demand_hash": hashlib.sha256(demand.model_dump_json().encode()).hexdigest(),
            "staff_count": spec.servers, "assumptions": assumptions,
            "rehearsal": audit_summary(report), "behavior_model_validated": False,
            "excluded_analyses": simulations.EXCLUDED_ANALYSES,
        }
        prepared.append((row, frozen, trust))

    payload = [str(version.id), spec.model_dump(mode="json"), simulations.BEHAVIOR_MODEL_VERSION,
               [o.model_dump(mode="json") for o in options], assumptions,
               [f.model_dump(mode="json") for _, f, _ in prepared]]
    fingerprint = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    study = RehearsalStudy(spec=spec, fingerprint=fingerprint, options=options,
                           check_in=station.service.access_point, assumptions=assumptions,
                           estimated_runs=len(prepared) * len(SEEDS))
    return study, prepared


def _scenario(fingerprint: str) -> str:
    # enqueue_batch deduplicates on the full input. Never associate a reused single-layout
    # batch with another set of candidates, constraint set or release of the study protocol.
    return f"배치안 비교 · {fingerprint}"


def _progress(option: RehearsalOption, batch: SimulationBatch, storage: LocalStorage, study: RehearsalStudy) -> None:
    option.batch_id = batch.id
    option.completed = sum(r.status in simulations.OK_STATUSES for r in batch.runs)
    option.status = batch.status
    if batch.status == "failed":
        option.error = "회차 실행에 실패했습니다. 출입구와 접수 동선을 확인하세요."
    elif batch.status == "succeeded":
        if [r.seed for r in batch.runs] == study.seeds:
            option.metrics = summarize(batch, storage, full_event=bool(study.spec.event_minutes))
        if not option.metrics:
            option.status = "degraded"
            option.error = "보행 미완료 또는 공통 회차 누락으로 비교에서 제외했습니다."


def read_study(db: Session, storage: LocalStorage, layout_id: UUID, fingerprint: str | None = None) -> RehearsalStudy | None:
    """Recover a frozen comparison from any selected layout, including after a device change."""
    key = SimulationBatch.trust[KEY]["fingerprint"].as_string()
    if fingerprint is None:
        fingerprint = db.scalar(select(key).where(SimulationBatch.layout_id == layout_id, key.is_not(None),
                                                  SimulationBatch.scenario_name.like("배치안 비교 · %"))
                                .order_by(SimulationBatch.created_at.desc()).limit(1))
        if not fingerprint:
            return None
    query = (select(SimulationBatch)
             .where(SimulationBatch.scenario_name == _scenario(fingerprint), key == fingerprint)
             .options(selectinload(SimulationBatch.runs)))
    batches = {batch.layout_id: batch for batch in db.scalars(query)}
    if layout_id not in batches:
        return None
    record = batches[layout_id].trust[KEY]
    spec = RehearsalSpec.model_validate(record["spec"])
    if set(batches) != {p.layout_id for p in spec.layouts}:
        raise HTTPException(409, "일부 배치안의 실행 기록이 없습니다. 비교할 배치안을 다시 선택하세요.")
    study = RehearsalStudy.model_validate({**record, "options": [
        batches[pin.layout_id].trust[KEY]["option"] for pin in spec.layouts
    ]})
    candidates = []
    for option in study.options:
        batch = batches[option.layout_id]
        layout = batch.revision.layout
        version = layout.venue_version
        if (layout.head_number != option.revision or batch.revision.number != option.revision
                or layout.name != option.title or version.status != "approved" or version.fidelity_tier != "standard"
                or str(version.id) != record["version_id"]):
            study.stale = True
        _progress(option, batch, storage, study)
        candidates.append({"id": str(layout.id), "title": option.title, "seats": option.accessible,
                           "cost": option.cost, "batch": batch, "issues": option.issues})
    statuses = {o.status for o in study.options}
    if "running" in statuses or ("queued" in statuses and len(statuses) > 1):
        study.status = "running"
    elif "queued" in statuses:
        study.status = "queued"
    elif "failed" in statuses:
        study.status = "failed"
    elif "degraded" in statuses:
        study.status = "degraded"
    else:
        study.status = "succeeded"
        if not study.stale:
            study.ranking = recommend(candidates, participants=spec.participants, seat_target=spec.seat_target,
                                      priority=spec.priority, budget=spec.budget_krw)
    return study


def _prepare_checked(db, spec, compiler, *, lock):
    try:
        return _prepare(db, spec, compiler, lock=lock)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


def register(app: FastAPI, editor_db, read_db, storage: LocalStorage, compiler: str) -> None:
    path = "/v1/studio/rehearsals"

    @app.post(path + "/preview")
    def preview_rehearsal(spec: RehearsalSpec, db: editor_db, response: Response) -> RehearsalStudy:
        response.headers["Cache-Control"] = "private, no-store"
        study, _ = _prepare_checked(db, spec, compiler, lock=False)
        return study

    @app.post(path)
    def start_rehearsal(body: RehearsalRequest, db: editor_db, response: Response) -> RehearsalStudy:
        response.headers["Cache-Control"] = "private, no-store"
        study, prepared = _prepare_checked(db, body.spec, compiler, lock=True)
        if body.fingerprint != study.fingerprint:
            raise HTTPException(409, "조건이 바뀌었습니다. 새 비교와 예상 사용량을 확인하세요.")
        first = study.spec.layouts[0].layout_id
        limit = simulation_usage.team_limit(db, lock=True)
        previous = read_study(db, storage, first, study.fingerprint)
        if previous is not None:
            return previous
        simulation_usage.check_capacity(db, limit, datetime.now(UTC), study.estimated_runs)
        record = study.model_dump(mode="json", exclude={"options"})
        for option, (row, frozen, trust) in zip(study.options, prepared, strict=True):
            trust[KEY] = {**record, "version_id": str(row.layout.venue_version_id),
                          "option": option.model_dump(mode="json")}
            frozen = frozen.model_copy(update={"scenario_name": _scenario(study.fingerprint)})
            batch = simulations.enqueue_batch(db, storage, row.layout, row, frozen,
                                              simulations.BEHAVIOR_MODEL_VERSION, [], trust, commit=False)
            option.batch_id = batch.id
            option.status = batch.status
        db.commit()
        study.status = "queued"
        return study

    @app.get(path)
    def latest_rehearsal(layout_id: UUID, db: read_db, response: Response,
                         fingerprint: Fingerprint | None = None) -> RehearsalStudy | None:
        response.headers["Cache-Control"] = "private, no-store"
        return read_study(db, storage, layout_id, fingerprint)
