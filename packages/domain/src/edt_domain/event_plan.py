"""행사 조건으로 설계 원본을 유지한 채 한 번의 리허설 배치와 수요를 만든다."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from pydantic import Field, model_validator
from shapely.geometry import Polygon

from .geometry import footprint_polygon
from .schema import (
    Arrival,
    Clock,
    DemandPlan,
    Departure,
    Doc,
    Itinerary,
    LayoutDoc,
    LayoutObject,
    NormalDist,
    OpenService,
    Point,
    Profile,
    Program,
    SessionKind,
    Shift,
    StaffAssignment,
    TimeWindow,
    TriangularDist,
    clock_to_s,
)
from .simulation_input import _TYPE_DEFAULTS, _bins, _clock

EventKind = Literal["party", "wedding", "exhibition", "sports", "festival"]


class EventPlan(Doc):
    kind: EventKind
    participants: int = Field(strict=True, ge=1, le=1000)
    start: Clock
    end: Clock
    staff_count: int = Field(strict=True, ge=0, le=100)
    program_start: Clock | None = None
    program_end: Clock | None = None
    program_target_id: str | None = None

    @model_validator(mode="after")
    def validate_schedule(self) -> EventPlan:
        if clock_to_s(self.end) - clock_to_s(self.start) < 600:
            raise ValueError("같은 날에 입장부터 종료까지 10분 이상을 지정하세요")
        if (self.program_start is None) != (self.program_end is None):
            raise ValueError("프로그램의 시작과 종료 시각을 함께 지정하세요")
        if self.program_start is not None and not (
            self.start <= self.program_start < self.program_end <= self.end
        ):
            raise ValueError("프로그램의 시작과 종료를 행사 시간 안에 순서대로 지정하세요")
        if self.program_target_id is not None and not self.program_target_id.strip():
            raise ValueError("프로그램을 진행할 시설을 선택하세요")
        return self


@dataclass(frozen=True)
class _Template:
    label: str
    arrival: tuple[float, float, float]
    departure: tuple[float, float]
    visits: dict[str, float]
    groups: dict[str, float]
    title: str
    session: SessionKind
    attendance: float
    after_food: float


# 현장 계측 전 가정이다. 입장 초·중·후반, 퇴장 전·후반의 비율은 각각 1이 된다.
_TEMPLATES: dict[EventKind, _Template] = {
    "party": _Template(
        "파티 참석자",
        (0.25, 0.45, 0.30),
        (0.35, 0.65),
        {"booth": 0.45, "food": 0.85, "photo_zone": 0.75, "stage": 0.3, "rest_area": 0.25},
        {"1": 0.25, "2": 0.45, "3": 0.30},
        "단체 이벤트",
        "draw",
        0.7,
        0.45,
    ),
    "wedding": _Template(
        "하객",
        (0.55, 0.35, 0.10),
        (0.2, 0.8),
        {"booth": 0.15, "food": 0.65, "photo_zone": 0.60, "stage": 0.1, "rest_area": 0.15},
        {"1": 0.30, "2": 0.50, "4": 0.20},
        "본식",
        "ceremony",
        0.95,
        0.85,
    ),
    "exhibition": _Template(
        "관람객",
        (0.35, 0.35, 0.30),
        (0.55, 0.45),
        {"booth": 0.85, "food": 0.30, "photo_zone": 0.25, "stage": 0.2, "rest_area": 0.30},
        {"1": 0.65, "2": 0.25, "3": 0.10},
        "주제 발표",
        "keynote",
        0.45,
        0.20,
    ),
    "sports": _Template(
        "체육대회 참가자",
        (0.65, 0.25, 0.10),
        (0.10, 0.90),
        {"booth": 0.55, "food": 0.55, "photo_zone": 0.20, "stage": 0.15, "rest_area": 0.65},
        {"1": 0.20, "2": 0.25, "4": 0.55},
        "단체 경기",
        "other",
        0.85,
        0.6,
    ),
    "festival": _Template(
        "축제 방문객",
        (0.20, 0.35, 0.45),
        (0.40, 0.60),
        {"booth": 0.55, "food": 0.80, "photo_zone": 0.55, "stage": 0.4, "rest_area": 0.45},
        {"1": 0.15, "2": 0.50, "4": 0.35},
        "대표 공연",
        "performance",
        0.75,
        0.55,
    ),
}


# 참가자 수 기준의 (프로그램 중심, 자유 체험) 비율. 나머지는 일반 참가자다.
# 실측 전 가정이며, 현장에서 관찰한 참여율로 오해하지 않도록 출처는 default로 둔다.
_AUDIENCE: dict[EventKind, tuple[float, float]] = {
    "party": (0.25, 0.25),
    "wedding": (0.45, 0.15),
    "exhibition": (0.20, 0.40),
    "sports": (0.40, 0.20),
    "festival": (0.25, 0.35),
}


def _profiles(kind: EventKind, destinations: list[LayoutObject], programs: list[Program]) -> list[Profile]:
    """한 성향에서 다른 성향으로 확률을 나눠 기존 행사별 기대 방문율을 보존한다."""
    template = _TEMPLATES[kind]
    focused, exploring = _AUDIENCE[kind]
    common = min(focused, exploring)
    targets = {p.object_id for p in programs}
    items = [o for o in destinations if o.type != "reception"]
    if not items:
        raise ValueError("접수대 외에 부스나 무대처럼 방문할 시설을 먼저 배치하세요")

    def rates(base: float, direction: int) -> tuple[float, float, float]:
        # 양쪽을 모두 [0, 1] 안에 두면 확률을 잘라서 전체 참석률이 달라지지 않는다.
        delta = direction * min(0.20, 0.8 * min(base, 1 - base)) * common
        return base, base + delta / focused, base - delta / exploring

    visits = {
        o.id: rates(template.visits.get(o.type, 0.5), 1 if o.id in targets or o.type == "stage" else -1)
        for o in items
    }
    attendance = rates(template.attendance, 1)
    # 자유 체험형은 시설에서 오래 머물며 재방문한다. 프로그램 중심형은 동선 중 대기에 덜 관대하다.
    styles = [
        ("general", template.label, 1 - focused - exploring, 1.0, 0.65, 0.05, 0.10, (300, 900, 1800)),
        (
            "program",
            "프로그램 중심" if programs else "목적형",
            focused,
            1 - 0.25 * common / focused,
            0.82,
            0.02,
            0.04,
            (90, 240, 600),
        ),
        (
            "explorer",
            "자유 체험",
            exploring,
            1 + 0.25 * common / exploring,
            0.55,
            0.20,
            0.22,
            (240, 600, 1200),
        ),
    ]
    profiles = []
    for i, (key, label, share, dwell, browse, revisit, rest, patience) in enumerate(styles):
        low, mode, high = patience
        profiles.append(
            Profile(
                id=key,
                label=label,
                share=share,
                dwell_factor=dwell,
                browse_speed_factor=browse,
                visit_probability={sid: values[i] for sid, values in visits.items()},
                session_interest={template.session: attendance[i] / template.attendance} if programs else {},
                revisit_probability=revisit,
                rest_probability=rest,
                speed_mps=NormalDist(dist="normal", mean=1.2, sd=0.2, min=0.6, max=1.8),
                patience_s=TriangularDist(dist="triangular", min=low, mode=mode, max=high),
                source="default",
            )
        )
    return profiles


def _programs(plan: EventPlan, objects: list[LayoutObject], template: _Template) -> list[Program]:
    targets = [
        o
        for o in objects
        if o.type != "reception" and (o.service is None or isinstance(o.service, OpenService))
    ]
    target = next(
        (
            o
            for o in targets
            if (o.id == plan.program_target_id if plan.program_target_id else o.type == "stage")
        ),
        None,
    )
    if target is None:
        if plan.program_target_id or plan.program_start:
            raise ValueError("프로그램을 진행할 무대 또는 개방형 시설을 선택하세요")
        return []
    start, end = clock_to_s(plan.start) // 60, clock_to_s(plan.end) // 60
    duration = end - start
    begins = plan.program_start or _clock(start + duration * 2 // 5)
    finishes = plan.program_end or _clock(start + duration * 7 // 10)
    return [
        Program(
            object_id=target.id,
            title=template.title,
            kind=template.session,
            start=begins,
            end=finishes,
            attendance=template.attendance,
            gather_min=min(10, (clock_to_s(begins) // 60 - start) // 3),
            after_food=template.after_food,
            source="estimated" if plan.program_start else "default",
        )
    ]


def staff_position(obj: LayoutObject, index: int, *, extra_counter: bool = False) -> Point:
    """설계도에 벽 정보가 없으므로 시설을 기준으로 한 표시용 추정 위치다."""
    footprint = footprint_polygon(obj.footprint)
    service = obj.service
    if isinstance(service, OpenService):
        area = Polygon(service.area).difference(footprint) if obj.blocks_walking else Polygon(service.area)
        if not area.is_empty and index == 0:
            return area.representative_point().coords[0]
    elif service is not None and (index < service.staff_required or extra_counter):
        # 창구 앞 대기열과 운영자 위치가 겹치지 않도록 반대 면에서 시작한다.
        x, y = service.access_point
        cx, cy = footprint.centroid.coords[0]
        dx, dy = cx - x, cy - y
        distance = (dx * dx + dy * dy) ** 0.5
        if distance:
            offset = (index - (service.staff_required - 1) / 2) * 0.65
            return (cx + dx - dy * offset / distance, cy + dy + dx * offset / distance)
    perimeter = footprint.buffer(0.45).exterior
    if perimeter.is_empty or perimeter.length <= 0:
        raise ValueError(f"{obj.label}의 시설 크기와 위치를 확인하세요")
    return perimeter.interpolate((0.5 + index * 0.7) % perimeter.length).coords[0]


def _staff(plan: EventPlan, objects: list[LayoutObject]) -> list[StaffAssignment]:
    # 창구는 필요 인원만큼 배정해야 전부 열린다. 잉여 인력은 창구 수를 늘리지 않는다.
    ordered = sorted(
        objects, key=lambda o: (o.type != "reception", o.service is None or o.service.mode == "open")
    )
    shift = Shift(start=plan.start, end=plan.end)
    staff = []
    for obj in ordered:
        svc = obj.service
        if svc is None or svc.staff_required <= 0 or len(staff) == plan.staff_count:
            continue
        for i in range(min(svc.staff_required, plan.staff_count - len(staff))):
            staff.append(
                StaffAssignment(
                    id=f"event-{len(staff) + 1}",
                    role=obj.type,
                    assigned_object=obj.id,
                    position=staff_position(obj, i),
                    shift=shift,
                )
            )
    for i in range(plan.staff_count - len(staff)):
        row, col = divmod(i, len(ordered))
        obj = ordered[col]
        offset = max(0, obj.service.staff_required) if obj.service else 0
        staff.append(
            StaffAssignment(
                id=f"event-{len(staff) + 1}",
                role="guide",
                position=staff_position(obj, row + offset),
                shift=shift,
            )
        )
    return staff


def compile_event_plan(plan: EventPlan, layout: LayoutDoc) -> tuple[LayoutDoc, DemandPlan]:
    """행사 운영 시간을 전체 시설에 적용한다. 0명은 기존 인력 설정을 유지한다."""
    template = _TEMPLATES[plan.kind]
    start, end = clock_to_s(plan.start) // 60, clock_to_s(plan.end) // 60
    duration = end - start
    hours = [TimeWindow(start=plan.start, end=plan.end)]
    objects = [
        o.model_copy(update={"service": o.service.model_copy(update={"hours": hours})}) if o.service else o
        for o in layout.objects
    ]
    destinations = [o for o in objects if o.service or o.type in _TYPE_DEFAULTS]
    programs = _programs(plan, destinations, template)
    reception = next((o.id for o in destinations if o.type == "reception"), None)
    demand = DemandPlan(
        schema_version="1.0",
        total_participants=plan.participants,
        arrival=Arrival(
            gate_open=plan.start,
            official_start=plan.start,
            group_size=template.groups,
            bins=_bins(start, start + duration // 3, plan.participants, template.arrival),
            source="default",
        ),
        departure=Departure(
            mode="bins",
            bins=_bins(end - duration // 3, end, plan.participants, template.departure),
            source="default",
        ),
        profiles=_profiles(plan.kind, destinations, programs),
        itinerary=Itinerary(prefix=[reception] if reception else []),
        programs=programs,
    )
    staff = _staff(plan, destinations) if plan.staff_count else layout.staff
    return layout.model_copy(update={"objects": objects, "staff": staff}, deep=True), demand
