"""시뮬레이션 입력의 고정 형식과 기본값 채우기. API와 워커가 함께 씁니다."""

from __future__ import annotations

from typing import TYPE_CHECKING

from pydantic import Field

from .event_templates import EventTemplate, event_template
from .geometry import footprint_polygon
from .schema import (
    Arrival,
    Bin,
    DemandPlan,
    Departure,
    Discovery,
    Doc,
    FixedDist,
    Itinerary,
    LayoutDoc,
    LayoutObject,
    OpenService,
    Profile,
    TimeWindow,
    TriangularDist,
    VenueGeometry,
    clock_to_s,
)

if TYPE_CHECKING:
    from .behavior import BehaviorParams

ENGINE_NAME = "jupedsim"
ENGINE_VERSION = "1.4.2"
# 0.6부터 필수 접수와 시간대별 프로그램 집결 순서를 반영한다.
# 0.7은 일행, 대기 이탈, 안내와 성향별 체류를 반영한다.
WALKABLE_COMPILER_VERSION = "0.7.0"
ARRIVAL_BIN_MIN = 10
DEPARTURE_WEIGHTS = (0.3, 0.7)
LAST_MINUTE = 24 * 60 - 1


class EngineSettings(Doc):
    name: str = ENGINE_NAME
    version: str = ENGINE_VERSION
    model: str = "cfs"
    dt_s: float = 0.025
    time_gap_s: float = 0.6
    radius_m: float = 0.2
    behavior_tick_s: float = 1.0


class SimulationInput(Doc):
    """재실행에 필요한 모든 것을 담는 불변 입력입니다."""

    schema_version: str = "1.0"
    venue: VenueGeometry
    layout: LayoutDoc
    demand: DemandPlan
    engine: EngineSettings = EngineSettings()
    compiler_version: str
    defaults_used: list[str] = Field(default_factory=list)
    scenario_name: str | None = None
    seeds: list[int]
    # 결과 형식이 바뀌면 올립니다. 입력이 같아도 새 형식으로 다시 실행되게 합니다 (2: 5분 시계열 추가).
    metrics_version: int = 3  # 접수 줄에 실제로 합류한 평균 시각을 추가했습니다.


# 처리 능력을 입력받기 전(M4)까지 쓰는 시설 유형별 기본값입니다: 방문 확률, 체류 시간, 주변 이용 범위(m).
_TYPE_DEFAULTS: dict[str, tuple[float, tuple[float, float, float], float]] = {
    "booth": (0.6, (60, 180, 300), 1.5),
    "stage": (0.6, (300, 900, 1800), 3.0),
    "food": (0.5, (60, 120, 240), 1.5),
    "photo_zone": (0.4, (30, 90, 180), 1.5),
    "reception": (1.0, (15, 30, 60), 1.5),
    "rest_area": (0.0, (120, 300, 600), 0.0),
}


def _clock(minutes: int) -> str:
    bounded = max(0, min(LAST_MINUTE, minutes))
    return f"{bounded // 60:02d}:{bounded % 60:02d}"


def _split(total: int, weights: tuple[float, ...]) -> list[int]:
    """합계가 정확히 total이 되도록 최대 나머지 방식으로 나눕니다."""
    exact = [total * w for w in weights]
    counts = [int(v) for v in exact]
    order = sorted(range(len(weights)), key=lambda i: (counts[i] - exact[i], i))
    for i in order[: total - sum(counts)]:
        counts[i] += 1
    return counts


def _bins(start: int, end: int, total: int, weights: tuple[float, ...]) -> list[Bin]:
    """분 단위로 나누고 1분 미만 구간에 배정된 인원은 다음 구간에 합칩니다."""
    bins = []
    left = start
    count = 0
    for index, allocated in enumerate(_split(total, weights), start=1):
        count += allocated
        right = start + (end - start) * index // len(weights)
        if right > left:
            bins.append(Bin(start=_clock(left), end=_clock(right), count=count))
            left, count = right, 0
    return bins


def _fit_stay(profile: Profile, limit_min: float) -> Profile:
    """머무는 시간이 행사 길이(게이트부터 종료까지)를 넘지 않게 줄입니다. 짧은 행사에 긴 템플릿을 쓸 때를 위한 것입니다."""
    stay = profile.stay_min
    if not isinstance(stay, TriangularDist) or stay.max <= limit_min:
        return profile
    scale = max(limit_min, 1.0) / stay.max
    fitted = TriangularDist(dist="triangular", min=round(stay.min * scale, 1), mode=round(stay.mode * scale, 1), max=round(stay.max * scale, 1))
    return profile.model_copy(update={"stay_min": fitted})


def _departure_bins(template: EventTemplate, participants: int, end: int, leave_from: int) -> list[Bin]:
    if template.departure_spans is None:
        return _bins(leave_from, end, participants, DEPARTURE_WEIGHTS)
    weights = tuple(w for _, _, w in template.departure_spans)
    counts = _split(participants, weights)
    bins = []
    for (begin, finish, _), count in zip(template.departure_spans, counts, strict=True):
        start = max(leave_from, end + begin)
        stop = min(LAST_MINUTE, end + finish)
        if stop <= start:
            # 23:59 종료처럼 공연 후 퇴장 구간이 없으면 당일 가능한 시간에 합칩니다.
            first = max(leave_from, end + template.departure_spans[0][0])
            return _bins(first, end, participants, weights)
        bins.append(Bin(start=_clock(start), end=_clock(stop), count=count))
    return bins


def default_demand(starts_at: str, ends_at: str, participants: int, event_type: str | None = None) -> DemandPlan:
    """행사 시간·인원·종류로 첫 수요 계획을 만듭니다. 모든 값은 사용자가 고칠 수 있는 추정치입니다."""
    template = event_template(event_type)
    start = clock_to_s(starts_at) // 60
    end = clock_to_s(ends_at) // 60
    gate = max(0, start - template.gate_lead_min)
    weights = template.arrival_weights
    last_arrival = gate + len(weights) * ARRIVAL_BIN_MIN
    leave_from = max(last_arrival, end - 60)
    if end - leave_from < len(DEPARTURE_WEIGHTS):
        # 짧은 행사에서는 공식 행사 시간의 첫 1/3까지 입장하고 마지막 1/3에 퇴장합니다.
        # 00:00~00:01처럼 나눌 수 없는 경우에는 같은 분에 두 계획이 겹칠 수 있습니다.
        third = (end - start) // 3
        last_arrival = max(gate + 1, min(start + third, end - 1))
        leave_from = end - max(1, third)
    arrival_bins = _bins(gate, last_arrival, participants, weights)
    return DemandPlan(
        schema_version="1.0",
        total_participants=participants,
        arrival=Arrival(
            gate_open=_clock(gate),
            official_start=_clock(start),
            bins=arrival_bins,
            group_size=dict(template.group_size),
            source="default",
        ),
        departure=Departure(mode="bins", bins=_departure_bins(template, participants, end, leave_from), source="default"),
        profiles=[_fit_stay(p, end - gate) for p in template.profiles()],
        itinerary=Itinerary(),
        # 새 행사는 시야 기반 발견을 켭니다(부스는 보였을 때 들를지 정함). 기존에 저장된 계획은 그대로 둡니다.
        discovery=Discovery(),
    )


def _default_service(item: LayoutObject, gate_open: str, closes: str, behavior: BehaviorParams | None) -> OpenService | None:
    defaults = _TYPE_DEFAULTS.get(item.type)
    if defaults is None:
        return None
    _, dwell, reach = defaults
    x0, y0, x1, y1 = footprint_polygon(item.footprint).bounds
    area = [(x0 - reach, y0 - reach), (x1 + reach, y0 - reach), (x1 + reach, y1 + reach), (x0 - reach, y1 + reach)]
    calibrated = behavior.types.get(item.type) if behavior else None
    if calibrated is not None and calibrated.duration_s is not None:
        dwell_time, source = calibrated.duration_s, "observed"
    else:
        dwell_time = (
            TriangularDist(dist="triangular", min=dwell[0], mode=dwell[1], max=dwell[2])
            if dwell[0] < dwell[2]
            else FixedDist(dist="fixed", value=dwell[0])
        )
        source = "default"
    return OpenService(
        mode="open",
        area=area,
        density_target_pm2=1.5,
        dwell_time_s=dwell_time,
        hours=[TimeWindow(start=gate_open, end=closes)],
        source=source,
    )


def _type_visit(kind: str, behavior: BehaviorParams | None, discoverable: bool = False) -> float:
    if discoverable and behavior is not None and behavior.discovery is not None and behavior.discovery.visit_given_exposure:
        # 시야 기반 발견에서 방문 확률은 '보였을 때 들를 확률'이므로 깔때기 실측을 씁니다.
        return behavior.discovery.visit_given_exposure
    calibrated = behavior.types.get(kind) if behavior else None
    if calibrated is not None and calibrated.visit_probability is not None:
        return calibrated.visit_probability
    return _TYPE_DEFAULTS.get(kind, (0.5,))[0]


def _apply_behavior_v2(demand: DemandPlan, behavior: BehaviorParams | None) -> DemandPlan:
    """같은 유형 행사에서 보정한 깔때기·체류·일행 값을 기본값 자리에만 반영합니다(사용자가 고친 값은 그대로)."""
    if behavior is None:
        return demand
    updates: dict = {}
    calibrated = behavior.discovery
    if demand.discovery is not None and demand.discovery.source == "default" and calibrated is not None and calibrated.stop_rate:
        # 멈춤률은 실측 그대로, 들르기는 '본 사람 중 들어간 비율'이 되도록 stop_base를 둡니다.
        stop = max(calibrated.stop_rate, calibrated.visit_given_exposure or 0.0, 0.05)
        updates["discovery"] = demand.discovery.model_copy(update={"stop_base": round(min(1.0, stop), 3), "source": "observed"})
    profiles = []
    for profile in demand.profiles:
        change: dict = {}
        stay = behavior.profiles.get(profile.id)
        if profile.source == "default" and stay is not None and stay.stay_min is not None:
            change["stay_min"] = stay.stay_min
        if profile.source == "default" and behavior.group_size:
            change["group_size"] = behavior.group_size
        profiles.append(profile.model_copy(update=change) if change else profile)
    updates["profiles"] = profiles
    return demand.model_copy(update=updates)


def _interest_weighted(base: float, item: LayoutObject, profile: Profile) -> float:
    """유형의 태그 관심 배수를 기본 방문 확률에 곱합니다. 태그가 여러 개면 가장 큰 배수를 씁니다."""
    weights = [profile.interests[tag] for tag in item.tags if tag in profile.interests]
    return round(min(1.0, base * max(weights)), 4) if weights else base


def prepare_for_simulation(
    layout: LayoutDoc, demand: DemandPlan, behavior: BehaviorParams | None = None
) -> tuple[LayoutDoc, DemandPlan, list[str]]:
    """처리 능력이 없는 시설에 유형별 기본값을 채웁니다. 무엇을 채웠는지 함께 돌려줍니다.

    behavior는 같은 유형 행사에서 보정한 값이며, 사용자가 입력한 값은 덮어쓰지 않습니다."""
    layout = layout.without_video_links()
    demand = _apply_behavior_v2(demand, behavior)
    gate_open = demand.arrival.gate_open
    last_end = max(clock_to_s(b.end) for b in demand.departure.bins) // 60
    closes = _clock(last_end + 30)

    used: list[str] = []
    objects: list[LayoutObject] = []
    for item in layout.objects:
        if item.service is None:
            service = _default_service(item, gate_open, closes, behavior)
            if service is not None:
                item = item.model_copy(update={"service": service})
                used.append(item.id)
        objects.append(item)
    resolved = layout.model_copy(update={"objects": objects})

    destinations = [o for o in objects if o.service is not None]
    discoverable_types = set(demand.discovery.types) if demand.discovery is not None and demand.discovery.enabled else set()
    profiles = []
    for profile in demand.profiles:
        # 사용자가 정한 값이 우선이고, 없는 시설은 유형별 기본값을 씁니다. 삭제된 시설의 값은 버립니다.
        visits = {
            o.id: profile.visit_probability.get(o.id, _interest_weighted(_type_visit(o.type, behavior, o.type in discoverable_types), o, profile))
            for o in destinations
            if o.type != "reception" or o.id in profile.visit_probability
        }
        profiles.append(profile.model_copy(update={"visit_probability": {k: v for k, v in visits.items() if v > 0}}))

    itinerary = demand.itinerary
    if not itinerary.prefix:
        first_reception = next((o.id for o in destinations if o.type == "reception"), None)
        if first_reception:
            itinerary = itinerary.model_copy(update={"prefix": [first_reception]})
    return resolved, demand.model_copy(update={"profiles": profiles, "itinerary": itinerary}), used
