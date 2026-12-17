"""공통 시드의 보행 결과와 행사 제약으로 배치 후보를 평가한다."""

from __future__ import annotations

import math
from statistics import fmean

from edt_domain.results import MIN_CONVERGENCE_RUNS, percentile

# 대기·이탈, 통행, 밀도, 좌석 충족, 비용. 현장 안전 등급이 아닌 후보 비교용 가중치다.
WEIGHTS = {
    "balanced": (25, 20, 20, 20, 15),
    "flow": (30, 30, 25, 10, 5),
    "capacity": (20, 15, 15, 45, 5),
    "cost": (15, 15, 10, 10, 50),
}
METRICS = {
    "wait_s": "wait_mean_s",
    "density": "peak_density_pm2",
    "reneged": "reneged_total",
}
REQUIRED = (
    *METRICS.values(),
    "queue_peak_max",
    "bottleneck_count",
    "exit_complete_s",
    "completion_ratio",
    "stuck",
    "outside_walkable_samples",
)


def _number(value: object) -> bool:
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def _constraints(item: dict, target: int, budget: int | None) -> list[str]:
    reasons = []
    if not _number(item.get("seats")) or not _number(item.get("cost")):
        return ["좌석 수와 비용을 확인하세요."]
    if item["seats"] < target:
        reasons.append(f"최소 좌석보다 {target - item['seats']}석 부족합니다.")
    if budget is not None and item["cost"] > budget:
        reasons.append(f"예산을 {item['cost'] - budget:,}원 초과합니다.")
    return reasons


def _score(run: dict, participants: int, seats: int, cost_ratio: float, weights: tuple) -> float:
    # 각 기준값에서 해당 항목의 효용이 절반이 된다. 한 지표가 다른 지표를 압도하지 않게 제한한다.
    queue = (
        0.5 / (1 + run["wait_mean_s"] / 120)
        + 0.2 / (1 + 5 * run["queue_peak_max"] / participants)
        + 0.3 / (1 + 20 * run["reneged_total"] / participants)
    )
    flow = 0.5 / (1 + run["bottleneck_count"]) + 0.5 / (1 + run["exit_complete_s"] / 120)
    density = 1 / (1 + run["peak_density_pm2"] / 2)
    factors = (queue, flow, density, min(seats / participants, 1), 1 - cost_ratio)
    return sum(weight * factor for weight, factor in zip(weights, factors, strict=True))


def rank_layouts(
    candidates: list[dict], *, priority: str, participants: int, seat_target: int, budget: int | None,
    extra_constraints: dict[str, list[str]] | None = None,
) -> dict:
    """좌석과 예산, 통로 등 확인된 제약을 먼저 적용한 뒤 같은 회차끼리 비교한다. 비용 단위는 원이다."""
    if priority not in WEIGHTS or participants <= 0 or seat_target < 0 or (budget is not None and budget < 0):
        raise ValueError("우선순위와 행사 인원, 좌석, 예산을 확인하세요.")
    if len({item["id"] for item in candidates}) != len(candidates):
        raise ValueError("배치 후보 ID가 중복되었습니다.")

    excluded = {
        item["id"]: list((extra_constraints or {}).get(item["id"], [])) or _constraints(item, seat_target, budget)
        for item in candidates
    }
    feasible = [item for item in candidates if not excluded[item["id"]]]
    seeds = sorted(set.intersection(*(set(c["runs"]) for c in feasible))) if feasible else []
    reference = budget or max((c["cost"] for c in feasible), default=0) or 1
    rows = []
    scores = {}
    for item in candidates:
        key = item["id"]
        reasons = excluded[key]
        row = {"id": key, "score": None, "eligible": False, "reasons": reasons, **dict.fromkeys(METRICS)}
        rows.append(row)
        if reasons:
            continue
        runs = [item["runs"][s] for s in seeds]
        if not runs:
            reasons.append("공통 회차의 실행 결과를 기다리고 있습니다.")
            continue
        if any(
            run.get("participants") != participants or run.get("seed", s) != s
            for s, run in zip(seeds, runs, strict=True)
        ):
            reasons.append("참가 인원 또는 실행 시드가 기준과 다릅니다.")
            continue
        for field, metric in METRICS.items():
            if all(_number(run.get(metric)) for run in runs):
                row[field] = round(fmean(run[metric] for run in runs), 2)
        if any(not _number(run.get(metric)) for run in runs for metric in REQUIRED):
            reasons.append("누락되거나 유효하지 않은 실행 지표가 있습니다.")
            continue
        if any(
            run["completion_ratio"] != 1
            or run["stuck"]
            or run["outside_walkable_samples"]
            or run.get("entered", participants) != participants
            or run.get("exited", participants) != participants
            for run in runs
        ):
            reasons.append("입퇴장 미완료, 고립 또는 보행 영역 이탈이 있습니다.")
            continue
        scores[key] = [
            _score(run, participants, item["seats"], item["cost"] / reference, WEIGHTS[priority])
            for run in runs
        ]
        row.update(eligible=True, score=round(fmean(scores[key]), 2))
        reasons.append(f"참가자 {participants}명에 좌석 {item['seats']}석 · 예상 비용 {item['cost']:,}원")
        reasons.append(
            f"평균 대기 {row['wait_s']:g}초 · 평균 병목 {fmean(r['bottleneck_count'] for r in runs):.1f}곳"
        )
        if len(seeds) < MIN_CONVERGENCE_RUNS:
            reasons.append("회차가 적어 점수는 참고용입니다.")

    rows.sort(key=lambda row: (-(row["score"] if row["eligible"] else -1), row["id"]))

    def result(headline: str, winner: str | None = None) -> dict:
        return {"recommended_id": winner, "headline": headline, "paired_seeds": len(seeds), "rows": rows}

    if any(not _number(c.get("seats")) or not _number(c.get("cost")) for c in candidates):
        return result("좌석 수나 비용이 누락된 후보를 확인한 뒤 다시 비교하세요.")
    if not feasible:
        if extra_constraints:
            return result("행사 조건을 충족하는 후보가 없습니다. 각 배치안의 제외 사유를 확인하세요.")
        return result("좌석과 예산을 충족하는 후보가 없습니다.")
    if len(seeds) < MIN_CONVERGENCE_RUNS:
        return result(f"추천하려면 공통 시드로 {MIN_CONVERGENCE_RUNS}회 이상 실행하세요.")
    if len(scores) != len(feasible):
        return result("실행 기록이나 보행 문제가 있는 후보를 확인한 뒤 다시 비교하세요.")
    if len(candidates) < 2:
        return result("비교할 후보가 하나 더 필요합니다.")
    best = rows[0]["id"]
    title = next(item["title"] for item in feasible if item["id"] == best)
    if len(scores) == 1:
        if extra_constraints:
            return result(f"행사 조건을 충족한 유일한 후보는 ‘{title}’입니다.", best)
        return result(f"좌석과 예산 조건을 충족한 유일한 후보는 ‘{title}’입니다.", best)
    for key, other in scores.items():
        if key == best:
            continue
        gaps = [a - b for a, b in zip(scores[best], other, strict=True)]
        if fmean(gaps) < 1 or sum(g > 0 for g in gaps) < 0.9 * len(gaps) or percentile(gaps, 0.1) <= 0:
            return result("점수 차이가 작거나 회차별 우세가 엇갈려 추천을 보류합니다.")
    return result(
        f"우선 검토 후보는 ‘{title}’입니다. 공통 {len(seeds)}회에서 가중 점수가 일관되게 높았습니다.", best
    )
