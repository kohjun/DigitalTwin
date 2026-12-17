"""시나리오는 수요와 배치를 복사하지 않고 변경 연산만 저장합니다 (docs/03-data-model.md 5.3절)."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field

from .commands import CommandError
from .event_plan import staff_position
from .schema import (
    Bin,
    DemandPlan,
    Distribution,
    Doc,
    DoorState,
    ExponentialDist,
    FixedDist,
    LayoutDoc,
    NormalDist,
    ServersService,
    Shift,
    StaffAssignment,
    TriangularDist,
    clock_to_s,
)


class ScaleParticipants(Doc):
    op: Literal["scale_participants"]
    factor: float = Field(gt=0, allow_inf_nan=False)


class AddServiceStaff(Doc):
    """기존 창구의 결원을 채우거나 임시 창구와 전담 인력을 함께 추가한다."""

    op: Literal["add_service_staff"]
    object_id: str = Field(min_length=1)


class ReshapeArrival(Doc):
    op: Literal["reshape_arrival"]
    share: float = Field(gt=0, le=1)
    within_minutes: int = Field(gt=0)
    anchor: str | None = None


class ConcentrateDeparture(Doc):
    op: Literal["concentrate_departure"]
    share: float = Field(gt=0, le=1)
    within_minutes: int = Field(gt=0)
    anchor: str | None = None


class SetVisitProbability(Doc):
    op: Literal["set_visit_probability"]
    object_id: str
    value: float = Field(ge=0, le=1)


class ScaleServiceTime(Doc):
    op: Literal["scale_service_time"]
    object_type: str | None = None
    object_id: str | None = None
    factor: float = Field(gt=0)


class CloseOpening(Doc):
    op: Literal["close_opening"]
    opening_id: str


class SetArrivalBins(Doc):
    """실측 입장 곡선으로 바꿉니다. 참가자 수와 퇴장 인원도 그 합계에 맞춥니다."""

    op: Literal["set_arrival_bins"]
    bins: list[Bin] = Field(min_length=1)


class SetServiceTime(Doc):
    """실측 서비스 시간으로 바꿉니다. 개방형 시설은 체류 시간을 바꿉니다."""

    op: Literal["set_service_time"]
    object_id: str
    distribution: Distribution


ScenarioOp = Annotated[
    ScaleParticipants
    | AddServiceStaff
    | ReshapeArrival
    | ConcentrateDeparture
    | SetVisitProbability
    | ScaleServiceTime
    | CloseOpening
    | SetArrivalBins
    | SetServiceTime,
    Field(discriminator="op"),
]


def _clock(seconds: int) -> str:
    minutes = max(0, min(24 * 60 - 1, seconds // 60))
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _allocate(total: int, weights: list[int]) -> list[int]:
    """합계가 정확히 total이 되도록 비례 배분합니다."""
    whole = sum(weights) or 1
    exact = [total * w / whole for w in weights]
    counts = [int(v) for v in exact]
    order = sorted(range(len(weights)), key=lambda i: (counts[i] - exact[i], i))
    for i in order[: total - sum(counts)]:
        counts[i] += 1
    return counts


def _rescale(bins: list[Bin], total: int) -> list[Bin]:
    counts = _allocate(total, [b.count for b in bins])
    return [b.model_copy(update={"count": c}) for b, c in zip(bins, counts, strict=True)]


def _concentrate(bins: list[Bin], total: int, share: float, start_s: int, minutes: int) -> list[Bin]:
    focused = round(total * share)
    rest = _rescale(bins, total - focused)
    peak = Bin(start=_clock(start_s), end=_clock(start_s + minutes * 60), count=focused)
    return [b for b in rest if b.count > 0] + [peak]


def _scale_distribution(distribution: Distribution, factor: float) -> Distribution:
    match distribution:
        case FixedDist(value=value):
            return distribution.model_copy(update={"value": value * factor})
        case TriangularDist(min=low, mode=mode, max=high):
            return distribution.model_copy(update={"min": low * factor, "mode": mode * factor, "max": high * factor})
        case NormalDist(mean=mean, sd=sd, min=low, max=high):
            return distribution.model_copy(
                update={"mean": mean * factor, "sd": sd * factor, "min": None if low is None else low * factor, "max": None if high is None else high * factor}
            )
        case ExponentialDist(mean=mean):
            return distribution.model_copy(update={"mean": mean * factor})
    raise TypeError(f"알 수 없는 분포: {distribution!r}")


def _add_service_staff(layout: LayoutDoc, object_id: str) -> LayoutDoc:
    item = next((o for o in layout.objects if o.id == object_id), None)
    if item is None:
        raise CommandError(f"시설물을 찾을 수 없습니다: {object_id}")
    service = item.service
    if not isinstance(service, ServersService) or service.capacity_per_unit != 1 or service.staff_required != service.units:
        raise CommandError(f"{item.label}: 직원 한 명이 한 번에 한 명을 응대하는 창구만 증원할 수 있습니다.")
    if not service.hours or any(h.start >= h.end for h in service.hours):
        raise CommandError(f"{item.label}: 창구 운영 시간을 먼저 확인하세요.")
    shift = Shift(start=min(h.start for h in service.hours), end=max(h.end for h in service.hours))
    assigned = [s for s in layout.staff if s.assigned_object == object_id]
    # 무배정은 기본 창구를 가정하고, 교대 근무는 엔진이 시간대별로 구별하지 못한다.
    # 이 경우 기록상의 증원이 실제 처리량 변화와 일치하지 않으므로 비교하지 않는다.
    if not assigned or len(assigned) > service.units or any(
        s.role == "guide" or s.shift.start > shift.start or s.shift.end < shift.end for s in assigned
    ):
        raise CommandError(f"{item.label}: 운영 시간 전체를 담당할 기존 전담 인력을 창구당 한 명 이하로 배정하세요.")
    if len(layout.staff) >= 100:
        raise CommandError("운영 인력은 최대 100명입니다.")

    extra = len(assigned) == service.units
    objects = list(layout.objects)
    if extra:
        expanded = service.model_copy(update={"units": service.units + 1, "staff_required": service.staff_required + 1})
        objects[objects.index(item)] = item.model_copy(update={"service": expanded})
    ids = {s.id for s in layout.staff}
    staff_id = next(f"extra-{i}" for i in range(1, len(ids) + 2) if f"extra-{i}" not in ids)
    worker = StaffAssignment(
        id=staff_id, role=item.type, assigned_object=object_id, shift=shift,
        position=staff_position(item, len(assigned), extra_counter=extra),
    )
    return layout.model_copy(update={"objects": objects, "staff": [*layout.staff, worker]})


def apply_scenario(layout: LayoutDoc, demand: DemandPlan, ops: list) -> tuple[LayoutDoc, DemandPlan]:
    """기본값을 채운 배치와 수요에 연산을 적용합니다."""
    for op in ops:
        match op:
            case AddServiceStaff(object_id=object_id):
                layout = _add_service_staff(layout, object_id)
            case ScaleParticipants(factor=factor):
                total = max(1, round(demand.total_participants * factor))
                demand = demand.model_copy(
                    update={
                        "total_participants": total,
                        "arrival": demand.arrival.model_copy(update={"bins": _rescale(demand.arrival.bins, total)}),
                        "departure": demand.departure.model_copy(update={"bins": _rescale(demand.departure.bins, total)}),
                    }
                )
            case ReshapeArrival(share=share, within_minutes=minutes, anchor=anchor):
                start = clock_to_s(anchor or demand.arrival.official_start)
                bins = _concentrate(demand.arrival.bins, demand.total_participants, share, start, minutes)
                demand = demand.model_copy(update={"arrival": demand.arrival.model_copy(update={"bins": bins})})
            case ConcentrateDeparture(share=share, within_minutes=minutes, anchor=anchor):
                last = max(clock_to_s(b.end) for b in demand.departure.bins)
                start = clock_to_s(anchor) if anchor else last - minutes * 60
                bins = _concentrate(demand.departure.bins, demand.total_participants, share, start, minutes)
                demand = demand.model_copy(update={"departure": demand.departure.model_copy(update={"bins": bins})})
            case SetVisitProbability(object_id=object_id, value=value):
                if not any(o.id == object_id for o in layout.objects):
                    raise CommandError(f"시설물을 찾을 수 없습니다: {object_id}")
                profiles = [p.model_copy(update={"visit_probability": {**p.visit_probability, object_id: value}}) for p in demand.profiles]
                demand = demand.model_copy(update={"profiles": profiles})
            case ScaleServiceTime(object_type=object_type, object_id=object_id, factor=factor):
                objects = []
                for item in layout.objects:
                    match_item = (object_type is None or item.type == object_type) and (object_id is None or item.id == object_id)
                    if match_item and item.service is not None:
                        field = "dwell_time_s" if item.service.mode == "open" else "service_time_s"
                        scaled = _scale_distribution(getattr(item.service, field), factor)
                        item = item.model_copy(update={"service": item.service.model_copy(update={field: scaled})})
                    objects.append(item)
                layout = layout.model_copy(update={"objects": objects})
            case SetArrivalBins(bins=bins):
                total = sum(b.count for b in bins)
                if total == 0:
                    raise CommandError("입장 인원이 0명입니다")
                first = min(clock_to_s(b.start) for b in bins)
                gate_open = _clock(min(first, clock_to_s(demand.arrival.gate_open)))
                demand = demand.model_copy(
                    update={
                        "total_participants": total,
                        "arrival": demand.arrival.model_copy(update={"bins": [b for b in bins if b.count > 0], "gate_open": gate_open, "source": "measured"}),
                        "departure": demand.departure.model_copy(update={"bins": _rescale(demand.departure.bins, total)}),
                    }
                )
            case SetServiceTime(object_id=object_id, distribution=distribution):
                if not any(o.id == object_id and o.service is not None for o in layout.objects):
                    raise CommandError(f"운영 설정이 있는 시설물을 찾을 수 없습니다: {object_id}")
                objects = []
                for item in layout.objects:
                    if item.id == object_id:
                        field = "dwell_time_s" if item.service.mode == "open" else "service_time_s"
                        item = item.model_copy(update={"service": item.service.model_copy(update={field: distribution, "source": "measured"})})
                    objects.append(item)
                layout = layout.model_copy(update={"objects": objects})
            case CloseOpening(opening_id=opening_id):
                others = [d for d in layout.door_states if d.opening_id != opening_id]
                layout = layout.model_copy(update={"door_states": [*others, DoorState(opening_id=opening_id, passable=False)]})
            case _:
                raise CommandError(f"알 수 없는 시나리오 연산입니다: {op!r}")
    return layout, demand
