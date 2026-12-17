"""같은 난수 시드의 운영안만 비교하는 규칙 기반 추천. 가중합으로 상충하는 결과를 숨기지 않는다."""

from __future__ import annotations

import math

from edt_domain.results import MIN_CONVERGENCE_RUNS, aggregate_runs, band

# 작을수록 좋은 지표, 단위, 제안에 반영할 최소 평균 차이. 현장 안전 기준이 아닌 비교용 가정이다.
OBJECTIVES = (
    ("reneged_total", "대기 중 이탈", "건", 1),
    ("bottleneck_count", "병목", "곳", 1),
    ("peak_density_pm2", "최대 밀도", "명/㎡", 0.1),
    ("wait_mean_s", "평균 대기", "초", 5),
    ("queue_peak_max", "최대 대기 인원", "명", 1),
    ("balks_total", "줄 서기 전 보류", "건", 1),
    ("entry_complete_s", "입장 완료 시간", "초", 10),
    ("exit_complete_s", "퇴장 지연", "초", 10),
)


def _number(value: object) -> bool:
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def _display(value: float) -> str:
    return f"{round(value, 2):g}"


def _range(values: dict, unit: str) -> str:
    if values["p10"] == values["p90"]:
        return f"{_display(values['p10'])}{unit}"
    return f"P10~P90 {_display(values['p10'])}~{_display(values['p90'])}{unit}"


def _actions(name: str, runs: list[dict]) -> list[str]:
    """비교표와 같은 방식으로 중첩 병목을 묶고, 이탈과 대기가 집중된 시설을 한 곳씩 제시한다."""
    if not runs:
        return []
    # 대용량 시간대별 밀도 지도와 구역 통계는 재집계하지 않는다.
    data = aggregate_runs(
        [{"stations": r.get("stations") or {}, "bottlenecks": r.get("bottlenecks") or []} for r in runs]
    )
    actions = []
    if data["bottlenecks"]:
        top = data["bottlenecks"][0]
        x1, y1, x2, y2 = top["bbox"]
        actions.append(
            f"{name}안에서 우선 점검할 병목은 도면의 X {(x1 + x2) / 2:.1f}m, Y {(y1 + y2) / 2:.1f}m 부근입니다. "
            f"발생 회차의 지연은 {_range(top['delay_person_s'], '인·초')}입니다. "
            "주변 가구를 통로 밖으로 옮긴 복사본을 만들어 같은 인원으로 비교해 보세요."
        )
    queues = [s for s in data["objects"].values() if s.get("kind") == "queue"]
    if queues:

        def priority(s: dict) -> tuple:
            return tuple(s.get(k, {}).get("mean", 0) for k in ("reneged", "wait_mean_s", "queue_peak"))

        top = max(queues, key=priority)
        for key, label, unit in (("reneged", "대기 중 이탈", "건"), ("wait_mean_s", "평균 대기", "초")):
            # 짧은 대기만으로 증원을 제안하지 않는다. 45초는 엔진의 안내 개입 기준과 같다.
            measured = top.get(key, {}).get("mean", 0)
            if measured > 0 and (key == "reneged" or measured >= 45):
                actions.append(
                    f"{name}안의 {top['label']}에서 기록한 {label} 범위는 {_range(top[key], unit)}입니다. "
                    "인력 한 명을 더 배치할 때 처리 창구를 늘릴 수 있는지 확인하고 이탈 건수를 비교하세요."
                )
                break
    return actions


def advise(a: dict[int, dict], b: dict[int, dict], *, confounds: list[str]) -> dict:
    """공통 시드의 90% 이상에서 우세하고 반대 근거가 없을 때만 우선 검토할 안을 고른다."""
    seeds = sorted(a.keys() & b.keys())
    count = len(seeds)
    left, right = [a[s] for s in seeds], [b[s] for s in seeds]
    blockers = list(confounds)
    actions = []
    if count < MIN_CONVERGENCE_RUNS:
        blockers.append(f"같은 시드로 짝지은 회차가 {count}개입니다.")
        actions.append(f"두 안을 같은 시드로 각각 {MIN_CONVERGENCE_RUNS}회 이상 실행하세요.")
    if any(x.get("participants") != y.get("participants") for x, y in zip(left, right, strict=True)):
        blockers.append("참가 인원이 달라 대기와 이탈 건수만으로 운영 우열을 정할 수 없습니다.")
        actions.append("수용 인원별 혼잡을 검토한 뒤 같은 인원으로 배치나 인력만 바꿔 비교하세요.")
    if any(
        r.get("completion_ratio") != 1
        or r.get("stuck")
        or r.get("outside_walkable_samples")
        or not r.get("participants")
        for r in left + right
    ):
        blockers.append("입퇴장 완료와 보행 상태가 모든 회차에서 확인되지 않았습니다.")
        actions.append("미완료 회차의 출입구와 이동 경로를 확인한 뒤 다시 실행하세요.")

    evidence: dict[str, list[str]] = {"a": [], "b": [], "uncertain": []}
    minor_risks = {}
    missing = []
    for key, label, unit, floor in OBJECTIVES:
        if not count:
            break
        if any(not _number(r.get(key)) for r in left + right):
            missing.append(label)
            continue
        diffs = [b[s][key] - a[s][key] for s in seeds]
        delta = band(diffs)
        if abs(delta["mean"]) < floor:
            if key in {"reneged_total", "bottleneck_count", "balks_total"} and delta["mean"] != 0:
                worse = "b" if delta["mean"] > 0 else "a"
                minor_risks.setdefault(worse, f"{label} 증가도 확인하세요. B−A 평균 {delta['mean']:g}{unit}")
            continue
        sign = 1 if delta["mean"] > 0 else -1
        wins = sum(d * sign > 0 for d in diffs)
        stable = wins >= 0.9 * count and (delta["p10"] > 0 or delta["p90"] < 0)
        winner = "a" if sign > 0 else "b"
        evidence[winner if stable else "uncertain"].append(
            f"{label} · {winner.upper()}안이 평균 {_display(abs(delta['mean']))}{unit} 낮았습니다. "
            f"같은 방향 {wins}/{count}회 · B−A {_range(delta, unit)}"
        )
    for option, risk in minor_risks.items():
        if evidence[option]:
            evidence["uncertain"].append(risk)
    if missing:
        blockers.append(f"일부 회차에 {', '.join(missing)} 기록이 없습니다.")
    reasons = [items[0] for items in evidence.values() if items]
    if blockers:
        verdict, headline = "insufficient", "비교 조건을 먼저 확인하세요"
        if not actions:
            actions.append("기준안을 복사하고 한 가지 조건만 바꿔 같은 버전으로 다시 실행하세요.")
    elif len(reasons) != 1 or evidence["uncertain"]:
        verdict = "mixed"
        headline = "지표별로 결과가 엇갈립니다" if len(reasons) > 1 else "뚜렷한 우세가 없습니다"
        if not reasons:
            reasons.append("평균 차이가 모든 항목에서 제안 기준보다 작습니다.")
        actions.append("이탈과 혼잡을 우선 확인하고 한 가지 조건만 바꿔 다시 비교하세요.")
    else:
        verdict = "a" if evidence["a"] else "b"
        headline = f"{verdict.upper()}안을 우선 검토하세요"
        reasons = evidence[verdict][:3]
    if verdict != "b":
        actions.extend(_actions("A", left))
    if verdict != "a":
        actions.extend(_actions("B", right))
    if not actions:
        actions.append("선택한 안의 인건비와 실제 설치 여건을 확인한 뒤 적용하세요.")
    return {
        "verdict": verdict,
        "headline": headline,
        "reasons": blockers + reasons,
        "actions": actions,
        "paired_seeds": count,
    }
