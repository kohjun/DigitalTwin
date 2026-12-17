"""시설 처리 능력 계산과 사전 처리량 분석 (docs/04-simulation-design.md 7절, 10절)."""

from __future__ import annotations

from shapely.geometry import Polygon

from .geometry import door_frame, footprint_polygon
from .layout_report import IssueReport
from .schema import (
    BatchService,
    DemandPlan,
    Distribution,
    Doc,
    ExponentialDist,
    FixedDist,
    LayoutDoc,
    NormalDist,
    OpenService,
    ServersService,
    TriangularDist,
    VenueGeometry,
    clock_to_s,
)

RHO_WARN = 0.85
# M0 문 유량 측정(T1)의 하한입니다. 현장 데이터로 교체합니다.
DOOR_FLOW_PER_M_S = 1.3


def mean_seconds(distribution: Distribution) -> float:
    match distribution:
        case FixedDist(value=value):
            return value
        case TriangularDist(min=low, mode=mode, max=high):
            return (low + mode + high) / 3
        case NormalDist(mean=mean) | ExponentialDist(mean=mean):
            return mean
    raise TypeError(f"알 수 없는 분포: {distribution!r}")


def assigned_staff(layout: LayoutDoc, object_id: str) -> int:
    return sum(1 for s in layout.staff if s.assigned_object == object_id)


def effective_units(service: ServersService | BatchService, assigned: int, layout_has_staff: bool) -> int:
    """배정 인원으로 열 수 있는 창구 수입니다. 운영진을 아직 배정하지 않았으면 입력한 창구 수를 씁니다."""
    if not layout_has_staff or service.staff_required <= 0:
        return service.units
    per_unit = service.staff_required / service.units
    return max(1, min(service.units, int(assigned / per_unit + 1e-9)))


class FacilityLoad(Doc):
    object_id: str
    label: str
    arrivals_per_h: float
    capacity_per_h: float
    rho: float
    status: str
    effective_units: int | None
    assigned_staff: int
    required_staff: int


class DoorLoad(Doc):
    opening_id: str
    peak_arrivals_per_min: float
    capacity_per_min: float
    rho: float


class PrecheckReport(Doc):
    facilities: list[FacilityLoad]
    entrance: DoorLoad | None
    issues: list[IssueReport]


def _count_before(bin_, moment_s: int) -> float:
    """도착 구간에서 moment_s 이전에 도착하는 인원(구간 안은 고르게 도착한다고 봅니다)."""
    start, end = clock_to_s(bin_.start), clock_to_s(bin_.end)
    if moment_s <= start or end <= start:
        return 0.0
    return bin_.count * min(1.0, (moment_s - start) / (end - start))


def _clock(seconds: int) -> str:
    return f"{seconds // 3600:02d}:{seconds % 3600 // 60:02d}"


def _open_hours(hours, start_s: int, end_s: int) -> float:
    seconds = sum(max(0, min(clock_to_s(w.end), end_s) - max(clock_to_s(w.start), start_s)) for w in hours)
    return seconds / 3600


def precheck(venue: VenueGeometry, layout: LayoutDoc, demand: DemandPlan) -> PrecheckReport:
    """보행 계산 없이 수요와 처리량을 비교합니다. layout과 demand는 기본값을 채운 상태여야 합니다."""
    bins = demand.arrival.bins
    window_start = min(clock_to_s(b.start) for b in bins)
    window_end = max(clock_to_s(b.end) for b in demand.departure.bins)
    peak_per_h = max(b.count / max(1, clock_to_s(b.end) - clock_to_s(b.start)) * 3600 for b in bins)
    has_staff = bool(layout.staff)
    prefix = set(demand.itinerary.prefix)
    total = demand.total_participants
    visits: dict[str, float] = {}
    dwell_weights: dict[str, float] = {}
    for profile in demand.profiles:
        for object_id, probability in profile.visit_probability.items():
            weight = probability * profile.share
            visits[object_id] = visits.get(object_id, 0.0) + weight
            dwell_weights[object_id] = dwell_weights.get(object_id, 0.0) + weight * profile.dwell_factor

    facilities: list[FacilityLoad] = []
    issues: list[IssueReport] = []
    for item in layout.objects:
        service = item.service
        if service is None or (item.id not in prefix and visits.get(item.id, 0.0) <= 0):
            continue
        hours = _open_hours(service.hours, window_start, window_end) or 1e-6
        arrivals = peak_per_h if item.id in prefix else visits[item.id] * total / hours
        assigned = assigned_staff(layout, item.id)
        if isinstance(service, OpenService):
            units = None
            # 개방 영역은 시설 자체를 뺀 면적과 목표 밀도로 정한 정원이 체류 시간마다 한 번 순환합니다.
            usable = Polygon(service.area).difference(footprint_polygon(item.footprint) if item.blocks_walking else Polygon()).area
            # 일반 방문자는 방문 확률로 가중하고, 필수 경유지는 모든 유형이 이용한다.
            factor = (
                sum(p.share * p.dwell_factor for p in demand.profiles)
                if item.id in prefix else dwell_weights[item.id] / visits[item.id]
            )
            capacity = usable * service.density_target_pm2 / max(1.0, mean_seconds(service.dwell_time_s) * factor) * 3600
        else:
            units = effective_units(service, assigned, has_staff)
            per_round = service.capacity_per_unit if isinstance(service, BatchService) else 1
            capacity = units * per_round * 3600 / max(1.0, mean_seconds(service.service_time_s) + mean_seconds(service.turnover_s))
        rho = arrivals / capacity if capacity > 0 else float("inf")
        status = "over" if rho >= 1 else "warn" if rho >= RHO_WARN else "ok"
        facilities.append(
            FacilityLoad(
                object_id=item.id,
                label=item.label,
                arrivals_per_h=round(arrivals, 1),
                capacity_per_h=round(capacity, 1),
                rho=round(rho, 2),
                status=status,
                effective_units=units,
                assigned_staff=assigned,
                required_staff=service.staff_required,
            )
        )
        if status != "ok":
            text = "처리량이 부족해 대기열이 계속 늘어납니다" if status == "over" else "대기가 크게 늘 수 있습니다"
            issues.append(IssueReport(code="L-09", severity="warning", message=f"{item.label}: 수요가 처리량의 {rho:.0%}입니다. {text}", ref=item.id))
        if item.id in prefix and service.hours:
            # 모두 먼저 들르는 시설(접수 등)이 입장 시작보다 늦게 열면 그 사이 도착한 사람이 앞에서 기다립니다.
            opens = min(clock_to_s(w.start) for w in service.hours)
            early = sum(_count_before(b, opens) for b in bins)
            if early >= 1:
                issues.append(
                    IssueReport(
                        code="L-12",
                        severity="warning",
                        message=f"{item.label}: 입장은 {bins[0].start}부터인데 운영은 {_clock(opens)}에 시작해 약 {early:.0f}명이 열리기를 기다립니다",
                        ref=item.id,
                    )
                )
        if service.staff_required > assigned:
            issues.append(IssueReport(code="L-10", severity="warning", message=f"{item.label}: 운영진 {service.staff_required}명이 필요한데 {assigned}명만 배정했습니다", ref=item.id))

    entrance = None
    floor = venue.floors[0]
    boundaries = {s.id: s.boundary for s in floor.spaces}
    for opening in floor.openings:
        if opening.kind == "door" and "main_entrance" in opening.roles and door_frame(boundaries[opening.space_id], opening):
            capacity_per_min = opening.width_m * DOOR_FLOW_PER_M_S * 60
            rho = (peak_per_h / 60) / capacity_per_min
            entrance = DoorLoad(
                opening_id=opening.id,
                peak_arrivals_per_min=round(peak_per_h / 60, 1),
                capacity_per_min=round(capacity_per_min, 1),
                rho=round(rho, 2),
            )
            if rho >= RHO_WARN:
                issues.append(IssueReport(code="L-09", severity="warning", message=f"주 출입구에 분당 {peak_per_h / 60:.0f}명이 몰려 문 처리량에 근접합니다", ref=opening.id))
            break
    return PrecheckReport(facilities=facilities, entrance=entrance, issues=issues)
