"""고정한 예측과 현장 측정값의 비교 (docs/01-project-plan.md 6절 판정 절차).

판정 기준은 계획서의 출발값입니다. 근거가 있는 기준이 아니라 첫 검증을 위한 값입니다.
"""

from __future__ import annotations

import statistics
from typing import Literal

from pydantic import Field

from .observations import ObservationSet, checkin_bins, checkin_complete_s, checkin_total
from .schema import Doc, clock_to_s

COVERAGE_TARGET = 0.7
WAIT_ERROR_TARGET = 0.3
ENTRY_ERROR_TARGET_MIN = 5.0
# 사람 수는 정수로 세므로 범위 양 끝에 반 명의 여유를 둡니다.
COUNT_TOLERANCE = 0.5
FEW_POINTS = 10
TOP_ZONES = 3
TOP_ZONES_MATCH = 2
# 구역이 적으면 아무렇게나 골라도 상위 3곳 중 2곳이 겹칩니다(4곳이면 항상, 5곳이면 70%).
# 우연히 맞을 확률이 절반 이하가 되는 6곳부터 판정합니다.
MIN_RANKED_ZONES = 6


def chance_of_match(zones: int, top: int = TOP_ZONES, needed: int = TOP_ZONES_MATCH) -> float:
    """상위 목록 두 개를 무작위로 골랐을 때 needed개 이상 겹칠 확률입니다."""
    from math import comb

    top = min(top, zones)
    return sum(comb(top, k) * comb(zones - top, top - k) for k in range(needed, top + 1)) / comb(zones, top)

Verdict = Literal["pass", "fail", "not_evaluated"]
PointKind = Literal[
    "queue_count", "entry_cumulative", "entry_complete", "wait_mean", "visitors", "zone_count", "booth_exposed", "booth_stopped", "session_count", "stay_mean"
]


class Band(Doc):
    mean: float
    p10: float
    p90: float


class ReportPoint(Doc):
    kind: PointKind
    object_id: str | None
    label: str
    time: str | None
    actual: float
    predicted: Band
    inside: bool
    # 실측도 0이고 예측 범위도 0뿐인 점입니다. 거저 맞는 점이라 포함률에서 뺍니다.
    trivial: bool = False


class Criterion(Doc):
    key: str
    label: str
    target: str
    value: float | None
    verdict: Verdict
    detail: str


class FacilityCheck(Doc):
    object_id: str
    label: str
    kind: str | None
    predicted_wait_s: Band | None
    actual_wait_s: float | None
    wait_samples: int
    input_service_s: float | None
    actual_service_s: float | None
    service_samples: int
    predicted_served: Band | None
    actual_visitors: int | None


class ZoneCheck(Doc):
    """측정한 시각들에서 가장 붐볐던 순간의 밀도로 구역 순위를 매깁니다."""

    zone_id: str
    label: str
    area_m2: float
    samples: int
    actual_peak_density_pm2: float | None
    predicted_peak_density_pm2: float | None
    actual_rank: int | None
    predicted_rank: int | None


class ValidationReport(Doc):
    verdict: Verdict
    criteria: list[Criterion]
    coverage: float | None
    points: list[ReportPoint]
    facilities: list[FacilityCheck]
    zones: list[ZoneCheck] = Field(default_factory=list)
    synthetic: bool
    warnings: list[str]


def _band(value: dict | None) -> Band | None:
    return Band(mean=value["mean"], p10=value["p10"], p90=value["p90"]) if value else None


def _inside(actual: float, band: Band, tolerance: float) -> bool:
    return band.p10 - tolerance <= actual <= band.p90 + tolerance


def _clock(seconds: float) -> str:
    minutes = round(seconds / 60)
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


class _Series:
    def __init__(self, series: dict):
        self.origin = clock_to_s(series["origin"])
        self.step = series["step_s"]
        self.entered = series["entered"]
        self.queues = series["queues"]
        self.zones = series.get("zones", {})

    def index(self, clock_s: int) -> int:
        return round((clock_s - self.origin) / self.step)

    def entered_at(self, clock_s: int) -> Band | None:
        i = self.index(clock_s)
        if i < 0 or not self.entered:
            return None
        return _band(self.entered[min(i, len(self.entered) - 1)])

    def queue_at(self, object_id: str, clock_s: int) -> Band | None:
        return self._at(self.queues.get(object_id), clock_s)

    def zone_at(self, zone_id: str, clock_s: int) -> Band | None:
        return self._at(self.zones.get(zone_id), clock_s)

    def _at(self, values: list | None, clock_s: int) -> Band | None:
        i = self.index(clock_s)
        if values is None or i < 0:
            return None
        return _band(values[i]) if i < len(values) else Band(mean=0, p10=0, p90=0)


def evaluate(aggregate: dict, observations: ObservationSet, input_service_s: dict[str, float] | None = None) -> ValidationReport:
    """aggregate는 묶음 집계(시계열 포함), input_service_s는 예측에 넣은 시설별 평균 서비스 시간입니다."""
    input_service_s = input_service_s or {}
    objects: dict[str, dict] = aggregate.get("objects", {})
    label = lambda object_id: objects.get(object_id, {}).get("label", object_id)
    warnings: list[str] = []
    points: list[ReportPoint] = []
    series = _Series(aggregate["series"]) if aggregate.get("series") else None
    if series is None:
        warnings.append("이 예측에는 시각별 기록이 없어 대기 인원과 입장 곡선을 비교하지 못했습니다. M5 이후에 실행한 결과로 다시 고정하세요")

    zones: dict[str, dict] = aggregate.get("zones", {})
    unknown = sorted(
        {
            o.target_ref
            for o in observations.observations
            if o.target_ref and (o.target_ref not in zones if o.kind == "zone_count" else o.target_ref not in objects)
        }
    )
    if unknown:
        warnings.append(f"예측에 없는 시설이나 구역의 측정값은 제외했습니다: {', '.join(unknown)}")

    # 대기 인원
    for o in observations.of("queue_count"):
        if series is None or o.target_ref not in objects:
            continue
        predicted = series.queue_at(o.target_ref, clock_to_s(o.t_start))
        if predicted is None:
            warnings.append(f"{label(o.target_ref)} {o.t_start} 측정은 예측 시작 전이라 제외했습니다")
            continue
        points.append(ReportPoint(kind="queue_count", object_id=o.target_ref, label=label(o.target_ref), time=o.t_start, actual=o.value, predicted=predicted, inside=_inside(o.value, predicted, COUNT_TOLERANCE)))

    # 구역 인원
    for o in observations.of("zone_count"):
        if series is None or o.target_ref not in zones:
            continue
        predicted = series.zone_at(o.target_ref, clock_to_s(o.t_start))
        if predicted is None:
            warnings.append(f"{zones[o.target_ref]['label']} {o.t_start} 측정은 예측 시작 전이라 제외했습니다")
            continue
        points.append(ReportPoint(kind="zone_count", object_id=o.target_ref, label=zones[o.target_ref]["label"], time=o.t_start, actual=o.value, predicted=predicted, inside=_inside(o.value, predicted, COUNT_TOLERANCE)))
    zone_checks, zones_criterion = _rank_zones(zones, observations, series)

    # 입장 누적과 입장 완료
    bins = checkin_bins(observations)
    if series is not None and bins:
        cumulative = 0
        for b in bins:
            cumulative += b.count
            predicted = series.entered_at(clock_to_s(b.end))
            if predicted is not None:
                points.append(ReportPoint(kind="entry_cumulative", object_id=None, label="누적 입장", time=b.end, actual=cumulative, predicted=predicted, inside=_inside(cumulative, predicted, COUNT_TOLERANCE)))
    entry_criterion = Criterion(key="entry_complete", label="입장 완료 시각 (95%)", target=f"±{ENTRY_ERROR_TARGET_MIN:.0f}분", value=None, verdict="not_evaluated", detail="입장 기록이 없습니다")
    actual_complete = checkin_complete_s(observations)
    predicted_complete = aggregate.get("global", {}).get("entry_complete_95_s")
    if actual_complete is not None and predicted_complete and series is not None:
        shifted = Band(**{k: series.origin + v for k, v in predicted_complete.items()})
        error_min = abs(shifted.mean - actual_complete) / 60
        points.append(ReportPoint(kind="entry_complete", object_id=None, label="입장 완료 (95%)", time=_clock(actual_complete), actual=actual_complete, predicted=shifted, inside=_inside(actual_complete, shifted, 60.0)))
        entry_criterion = Criterion(
            key="entry_complete",
            label="입장 완료 시각 (95%)",
            target=f"±{ENTRY_ERROR_TARGET_MIN:.0f}분",
            value=round(error_min, 1),
            verdict="pass" if error_min <= ENTRY_ERROR_TARGET_MIN else "fail",
            detail=f"실측 {_clock(actual_complete)}, 예측 {_clock(shifted.mean)} (오차 {error_min:.1f}분)",
        )

    # 시설별 대기와 서비스 시간
    facilities: list[FacilityCheck] = []
    weighted_predicted = 0.0
    weighted_actual = 0.0
    wait_count = 0
    for object_id, row in objects.items():
        waits = [o.value for o in observations.of("wait_time", object_id)]
        services = [o.value for o in observations.of("service_time", object_id)]
        visitors = sum(int(o.value) for o in observations.of("visitor_count", object_id)) if observations.of("visitor_count", object_id) else None
        predicted_wait = _band(row.get("wait_mean_s"))
        predicted_served = _band(row.get("served"))
        actual_wait = statistics.fmean(waits) if waits else None
        if waits and predicted_wait is not None:
            points.append(ReportPoint(kind="wait_mean", object_id=object_id, label=row["label"], time=None, actual=round(actual_wait, 1), predicted=predicted_wait, inside=_inside(actual_wait, predicted_wait, 0.0)))
            weighted_predicted += predicted_wait.mean * len(waits)
            weighted_actual += actual_wait * len(waits)
            wait_count += len(waits)
        if visitors is not None and predicted_served is not None:
            points.append(ReportPoint(kind="visitors", object_id=object_id, label=row["label"], time=None, actual=visitors, predicted=predicted_served, inside=_inside(visitors, predicted_served, COUNT_TOLERANCE)))
        if services and len(services) < 20:
            warnings.append(f"{row['label']}: 서비스 시간 표본이 {len(services)}건으로 권장 20건보다 적습니다")
        facilities.append(
            FacilityCheck(
                object_id=object_id,
                label=row["label"],
                kind=row.get("kind"),
                predicted_wait_s=predicted_wait,
                actual_wait_s=round(actual_wait, 1) if actual_wait is not None else None,
                wait_samples=len(waits),
                input_service_s=round(input_service_s[object_id], 1) if object_id in input_service_s else None,
                actual_service_s=round(statistics.fmean(services), 1) if services else None,
                service_samples=len(services),
                predicted_served=predicted_served,
                actual_visitors=visitors,
            )
        )

    # 행동 모델 v2(B1–B3) 측정: 부스 깔때기, 세션장 인원, 유형별 체류
    for kind in ("booth_exposed", "booth_stopped"):
        key = "exposed" if kind == "booth_exposed" else "stopped"
        for object_id in sorted({o.target_ref for o in observations.of(kind)}):
            predicted = _band(objects.get(object_id, {}).get(key))
            if predicted is None:
                continue
            actual = sum(int(o.value) for o in observations.of(kind, object_id))
            points.append(ReportPoint(kind=kind, object_id=object_id, label=label(object_id), time=None, actual=actual, predicted=predicted, inside=_inside(actual, predicted, COUNT_TOLERANCE)))
    sessions = (aggregate.get("timeline") or {}).get("sessions", [])
    for o in observations.of("session_count"):
        at = clock_to_s(o.t_start)
        session = next((s for s in sessions if s["object_id"] == o.target_ref and clock_to_s(s["start"]) - 1800 <= at <= clock_to_s(s["end"])), None)
        if session is None:
            warnings.append(f"{label(o.target_ref)} {o.t_start} 세션장 인원은 예측에 그 시각 세션이 없어 제외했습니다")
            continue
        # 시작 2분 안의 측정은 시작 시 착석과, 그 밖은 세션 중 최대 동시 인원과 비교합니다.
        key = "at_start" if abs(at - clock_to_s(session["start"])) <= 120 else "peak_present"
        predicted = _band(session.get(key))
        if predicted is not None:
            points.append(ReportPoint(kind="session_count", object_id=o.target_ref, label=session["title"], time=o.t_start, actual=o.value, predicted=predicted, inside=_inside(o.value, predicted, COUNT_TOLERANCE)))
    profiles = aggregate.get("profiles") or {}
    for profile_id in sorted({o.target_ref for o in observations.of("stay_time") if o.target_ref}):
        predicted = _band((profiles.get(profile_id) or {}).get("stay_mean_min"))
        stays = [o.value for o in observations.of("stay_time", profile_id)]
        if predicted is None or not stays:
            continue
        actual = round(statistics.fmean(stays), 1)
        points.append(ReportPoint(kind="stay_mean", object_id=profile_id, label=profiles[profile_id]["label"], time=None, actual=actual, predicted=predicted, inside=_inside(actual, predicted, 2.0)))

    wait_criterion = Criterion(key="wait_error", label="평균 대기시간 오차", target=f"±{WAIT_ERROR_TARGET:.0%}", value=None, verdict="not_evaluated", detail="대기 시간 표본이 없습니다")
    if wait_count and weighted_actual > 0:
        predicted_mean = weighted_predicted / wait_count
        actual_mean = weighted_actual / wait_count
        error = abs(predicted_mean - actual_mean) / actual_mean
        wait_criterion = Criterion(
            key="wait_error",
            label="평균 대기시간 오차",
            target=f"±{WAIT_ERROR_TARGET:.0%}",
            value=round(error, 3),
            verdict="pass" if error <= WAIT_ERROR_TARGET else "fail",
            detail=f"실측 {actual_mean / 60:.1f}분, 예측 {predicted_mean / 60:.1f}분 (표본 {wait_count}건)",
        )

    points = [p.model_copy(update={"trivial": p.actual == 0 and p.predicted.p90 == 0}) for p in points]
    scored = [p for p in points if not p.trivial]
    inside = sum(1 for p in scored if p.inside)
    coverage = inside / len(scored) if scored else None
    trivial = len(points) - len(scored)
    if scored and len(scored) < FEW_POINTS:
        warnings.append(f"비교한 측정값이 {len(scored)}개뿐이라 포함률이 크게 흔들릴 수 있습니다")
    coverage_criterion = Criterion(
        key="coverage",
        label="측정값의 P10–P90 포함률",
        target=f"{COVERAGE_TARGET:.0%} 이상",
        value=round(coverage, 3) if coverage is not None else None,
        verdict="not_evaluated" if coverage is None else "pass" if coverage >= COVERAGE_TARGET else "fail",
        detail=(f"{len(scored)}개 중 {inside}개가 범위 안" + (f", 실측과 예측이 모두 0인 {trivial}개는 제외" if trivial else ""))
        if scored
        else "비교할 측정값이 없습니다",
    )
    criteria = [coverage_criterion, wait_criterion, entry_criterion, zones_criterion]
    evaluated = [c for c in criteria if c.verdict != "not_evaluated"]
    verdict: Verdict = "not_evaluated" if not evaluated else "pass" if all(c.verdict == "pass" for c in evaluated) else "fail"
    if checkin_total(observations) == 0:
        warnings.append("입장 기록이 없어 입장 곡선을 비교하지 못했습니다")
    return ValidationReport(
        verdict=verdict,
        criteria=criteria,
        coverage=round(coverage, 3) if coverage is not None else None,
        points=points,
        facilities=facilities,
        zones=zone_checks,
        synthetic=observations.synthetic,
        warnings=warnings,
    )


def _rank_zones(zones: dict[str, dict], observations: ObservationSet, series: _Series | None) -> tuple[list[ZoneCheck], Criterion]:
    """실측과 예측을 같은 측정 시각에서 비교해 가장 붐빈 순간의 밀도로 순위를 매깁니다."""
    measured: dict[str, list] = {}
    for o in observations.of("zone_count"):
        if o.target_ref in zones:
            measured.setdefault(o.target_ref, []).append(o)
    actual: dict[str, float] = {}
    predicted: dict[str, float] = {}
    for zone_id, rows in measured.items():
        area = zones[zone_id]["area_m2"]
        actual[zone_id] = max(o.value for o in rows) / area
        if series is not None:
            bands = [series.zone_at(zone_id, clock_to_s(o.t_start)) for o in rows]
            means = [b.mean for b in bands if b is not None]
            if means:
                predicted[zone_id] = max(means) / area

    def ranks(scores: dict[str, float]) -> dict[str, int]:
        order = sorted(scores, key=lambda zone_id: (-scores[zone_id], zone_id))
        return {zone_id: i + 1 for i, zone_id in enumerate(order)}

    actual_rank, predicted_rank = ranks(actual), ranks(predicted)
    checks = [
        ZoneCheck(
            zone_id=zone_id,
            label=row["label"],
            area_m2=row["area_m2"],
            samples=len(measured.get(zone_id, [])),
            actual_peak_density_pm2=round(actual[zone_id], 3) if zone_id in actual else None,
            predicted_peak_density_pm2=round(predicted[zone_id], 3) if zone_id in predicted else None,
            actual_rank=actual_rank.get(zone_id),
            predicted_rank=predicted_rank.get(zone_id),
        )
        for zone_id, row in zones.items()
    ]
    checks.sort(key=lambda c: (c.actual_rank is None, c.actual_rank or 0, c.zone_id))

    target = f"{TOP_ZONES}개 중 {TOP_ZONES_MATCH}개 이상"
    ranked = [zone_id for zone_id in actual if zone_id in predicted]
    if len(ranked) < MIN_RANKED_ZONES:
        detail = (
            f"구역 인원을 측정한 구역이 {len(ranked)}곳이라 순위를 비교하지 않았습니다. {MIN_RANKED_ZONES}곳 이상 필요합니다"
            if measured
            else "구역 인원 측정값이 없습니다"
        )
        return checks, Criterion(key="top_zones", label="혼잡 상위 3개 구역 일치", target=target, value=None, verdict="not_evaluated", detail=detail)
    top_actual = [zone_id for zone_id, rank in sorted(actual_rank.items(), key=lambda item: item[1]) if zone_id in ranked][:TOP_ZONES]
    top_predicted = [zone_id for zone_id, rank in sorted(predicted_rank.items(), key=lambda item: item[1]) if zone_id in ranked][:TOP_ZONES]
    matched = len(set(top_actual) & set(top_predicted))
    names = lambda ids: ", ".join(zones[i]["label"] for i in ids)
    return checks, Criterion(
        key="top_zones",
        label="혼잡 상위 3개 구역 일치",
        target=target,
        value=float(matched),
        verdict="pass" if matched >= TOP_ZONES_MATCH else "fail",
        detail=f"실측 상위 {names(top_actual)} / 예측 상위 {names(top_predicted)} ({matched}개 일치, 구역 {len(ranked)}곳에서 우연히 맞을 확률 {chance_of_match(len(ranked)):.0%})",
    )


def rerun_ops(observations: ObservationSet, service_objects: set[str]) -> list[dict]:
    """실측 입장 곡선과 서비스 시간으로 바꾸는 시나리오 연산입니다. 행동 모델은 건드리지 않습니다."""
    from .observations import fit_duration

    ops: list[dict] = []
    bins = checkin_bins(observations)
    if bins:
        ops.append({"op": "set_arrival_bins", "bins": [b.model_dump() for b in bins]})
    for object_id in sorted(service_objects):
        distribution = fit_duration([o.value for o in observations.of("service_time", object_id)])
        if distribution is not None:
            ops.append({"op": "set_service_time", "object_id": object_id, "distribution": distribution.model_dump()})
    return ops
