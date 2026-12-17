"""시뮬레이션 결과를 에이전트가 읽기 좋은 크기로 줄입니다. 값은 언제나 범위(mean, p10, p90)로 둡니다."""

from __future__ import annotations

GLOBAL_LABELS = {
    "wait_mean_s": "평균 대기시간(초)",
    "queue_peak_max": "최대 대기 인원",
    "entry_complete_95_s": "95% 입장 완료(초, 개장 기준)",
    "entry_complete_s": "입장 완료(초, 개장 기준)",
    "exit_complete_s": "퇴장 완료(초, 개장 기준)",
    "peak_density_pm2": "최대 밀도(명/㎡)",
    "bottleneck_count": "병목 구간 수",
    "balks_total": "대기 포기(건)",
    "completion_ratio": "일정 완료 비율",
}
TOP_OBJECTS = 6
TOP_ZONES = 6
TOP_BOTTLENECKS = 5
NOTICE = "시뮬레이션 추정이며 대피 및 법적 안전 검증이 아닙니다. 수치는 반복 실행의 범위(P10–P90)로 전하세요."


def summarize_batch(batch: dict) -> dict:
    """batch: id, status, run_count, layout_name, layout_revision, aggregate, trust, defaults_used, runs(진행률)."""
    head = {k: batch.get(k) for k in ("id", "status", "layout_name", "layout_revision", "scenario_name", "run_count")}
    aggregate = batch.get("aggregate")
    if not aggregate:
        runs = batch.get("runs") or []
        done = sum(1 for r in runs if r.get("status") in ("succeeded", "degraded", "failed"))
        return {**head, "finished_runs": done, "note": "아직 결과가 없습니다. 실행이 끝난 뒤 다시 확인하세요"}

    objects = aggregate.get("objects") or {}
    ranked = sorted(objects.items(), key=lambda kv: -((kv[1].get("wait_p90_s") or {}).get("mean") or 0))
    zones = aggregate.get("zones") or {}
    zone_rows = sorted(zones.items(), key=lambda kv: -kv[1]["peak_density_pm2"]["mean"])
    trust = batch.get("trust") or {}
    return {
        **head,
        "notice": NOTICE,
        "runs_used": aggregate.get("run_count_effective"),
        "needs_more_runs": aggregate.get("needs_more_runs"),
        "global": {GLOBAL_LABELS.get(k, k): v for k, v in (aggregate.get("global") or {}).items() if k in GLOBAL_LABELS},
        "longest_waits": [
            {"id": object_id, "label": row.get("label"), **{k: row[k] for k in ("wait_mean_s", "wait_p90_s", "queue_peak", "utilization", "balks") if k in row}}
            for object_id, row in ranked[:TOP_OBJECTS]
        ],
        "zones": [
            {"id": zone_id, "label": row["label"], "area_m2": row["area_m2"], "peak_density_pm2": row["peak_density_pm2"], "crowded_s": row["crowded_s"]}
            for zone_id, row in zone_rows[:TOP_ZONES]
        ],
        "bottlenecks": (aggregate.get("bottlenecks") or [])[:TOP_BOTTLENECKS],
        "defaults_used": len(batch.get("defaults_used") or []),
        "assumptions": trust.get("assumptions", []),
        "excluded_analyses": trust.get("excluded_analyses", []),
        "behavior_model_validated": trust.get("behavior_model_validated", False),
    }


def summarize_comparison(comparison: dict) -> dict:
    return {
        "notice": NOTICE + " 차이는 B-A이고 음수면 B가 작습니다.",
        "a": comparison["a"],
        "b": comparison["b"],
        "same_scenario": comparison["same_scenario"],
        "paired_seeds": comparison["paired_seeds"],
        "advice": comparison.get("advice"),
        "layout_changes": comparison.get("layout_changes", [])[:12],
        "metrics": [
            {k: m[k] for k in ("key", "label", "a", "b", "difference", "b_better_runs", "b_worse_runs", "pairs")} for m in comparison["metrics"]
        ],
    }
