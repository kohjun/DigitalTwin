"""회차 지표의 범위 집계와 배치안 비교 (docs/04-simulation-design.md 9절). 표준 라이브러리만 사용합니다."""

from __future__ import annotations

import math
import statistics
from collections import Counter

IOU_MATCH = 0.3
MIN_CONVERGENCE_RUNS = 3
CONVERGENCE_LIMIT = 0.10
# 조기 종료: 최소 8회, 평균 신뢰구간과 P10·P90이 평균의 5% 안에서 안정되면 남은 회차를 건너뜁니다.
# 8은 작업자 수(8 vCPU)와 맞춘 값입니다. 회차 길이가 비슷해 8개씩 한꺼번에 끝나므로, 9 이상이면
# 두 번째 묶음이 끝날 때까지 기다려야 해 시간이 거의 줄지 않습니다.
EARLY_STOP_MIN_RUNS = 8
EARLY_STOP_LIMIT = 0.05
EARLY_STOP_HOLDOUT = 2
GLOBAL_KEYS = (
    "wait_mean_s",
    "queue_peak_max",
    "entry_complete_s",
    "entry_complete_95_s",
    "exit_complete_s",
    "peak_density_pm2",
    "bottleneck_count",
    "balks_total",
    "reneged_total",
    "crowd_changes",
    "guided_changes",
    "group_conversations",
    "conversation_participants",
    "group_reunions",
    "group_spread_m",
    "completion_ratio",
    "squeezes",
)
OBJECT_KEYS = ("wait_mean_s", "wait_p90_s", "wait_max_s", "queue_join_mean_s", "queue_peak", "utilization", "served", "balks", "reneged", "reneged_wait_mean_s", "joined", "exposed", "stopped", "interested", "visible_cells")
ZONE_KEYS = ("peak_count", "peak_density_pm2", "peak_time_s", "mean_count", "crowded_s")
CONVERGENCE_KEYS = ("wait_mean_s", "entry_complete_s", "peak_density_pm2")
REPRESENTATIVE_KEYS = ("wait_mean_s", "entry_complete_s", "peak_density_pm2")
COMPARISON_METRICS = (
    ("wait_mean_s", "평균 대기시간(초)"),
    ("queue_peak_max", "최대 대기 인원"),
    ("entry_complete_95_s", "95% 입장 완료(초)"),
    ("entry_complete_s", "입장 완료(초)"),
    ("exit_complete_s", "퇴장 완료(초)"),
    ("peak_density_pm2", "최대 밀도(명/㎡)"),
    ("bottleneck_count", "병목 구간"),
    ("balks_total", "줄 서기 전 보류(건)"),
    ("reneged_total", "대기 중 이탈(건)"),
    ("reneged_per_100", "입장 100명당 대기 중 이탈(건)"),
)


def percentile(values: list[float], fraction: float) -> float:
    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    lower = math.floor(position)
    upper = min(lower + 1, len(ordered) - 1)
    return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower)


def band(values: list[float]) -> dict[str, float]:
    return {
        "mean": round(statistics.fmean(values), 3),
        "p10": round(percentile(values, 0.1), 3),
        "p90": round(percentile(values, 0.9), 3),
    }


def _numbers(rows: list[dict], key: str) -> list[float]:
    return [float(r[key]) for r in rows if r.get(key) is not None]


def _iou(a: list[float], b: list[float]) -> float:
    width = min(a[2], b[2]) - max(a[0], b[0])
    height = min(a[3], b[3]) - max(a[1], b[1])
    if width <= 0 or height <= 0:
        return 0.0
    inter = width * height
    return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)


def _merge_bottlenecks(runs: list[dict]) -> list[dict]:
    """회차별 병목을 겹침 비율로 대응시켜 발생 비율과 지연을 구합니다."""
    groups: list[dict] = []
    for run_index, run in enumerate(runs):
        for item in run.get("bottlenecks", []):
            target = next((g for g in groups if _iou(g["bbox"], item["bbox"]) >= IOU_MATCH and run_index not in g["runs"]), None)
            if target is None:
                target = {"bbox": item["bbox"], "runs": set(), "delays": []}
                groups.append(target)
            target["runs"].add(run_index)
            target["delays"].append(item["delay_person_s"])
    merged = [
        {"bbox": g["bbox"], "occurrence_rate": round(len(g["runs"]) / len(runs), 3), "delay_person_s": band(g["delays"])}
        for g in groups
    ]
    return sorted(merged, key=lambda g: -g["occurrence_rate"] * g["delay_person_s"]["mean"])


def _needs_more_runs(runs: list[dict]) -> bool:
    """주요 지표의 95% 신뢰구간 반폭이 평균의 10%를 넘으면 회차 증가를 권장합니다."""
    for key in CONVERGENCE_KEYS:
        values = _numbers(runs, key)
        if len(values) < MIN_CONVERGENCE_RUNS:
            continue
        mean = statistics.fmean(values)
        if mean > 0 and 1.96 * statistics.stdev(values) / math.sqrt(len(values)) > CONVERGENCE_LIMIT * mean:
            return True
    return False


def can_stop_early(runs: list[dict]) -> bool:
    """시드 순서로 끝난 회차들만으로 결과가 안정됐는지 봅니다(조기 종료 규칙).

    EARLY_STOP_MIN_RUNS회 이상 끝났고, 주요 지표마다 다음을 모두 만족해야 합니다.
    - 평균의 95% 신뢰구간 반폭이 평균의 EARLY_STOP_LIMIT 이하(권장 기준 10%보다 엄격).
    - 마지막 EARLY_STOP_HOLDOUT회를 빼고 계산한 P10·P90과 전부로 계산한 P10·P90의 차이가 평균의 EARLY_STOP_LIMIT 이하.
    값이 없는 지표는 판단에서 뺍니다. 지표가 하나도 없으면 멈추지 않습니다.
    """
    if len(runs) < EARLY_STOP_MIN_RUNS:
        return False
    judged = 0
    for key in CONVERGENCE_KEYS:
        values = _numbers(runs, key)
        if len(values) < EARLY_STOP_MIN_RUNS:
            continue
        mean = statistics.fmean(values)
        if mean <= 0:
            continue
        judged += 1
        if 1.96 * statistics.stdev(values) / math.sqrt(len(values)) > EARLY_STOP_LIMIT * mean:
            return False
        head = values[:-EARLY_STOP_HOLDOUT]
        for fraction in (0.1, 0.9):
            if abs(percentile(values, fraction) - percentile(head, fraction)) > EARLY_STOP_LIMIT * mean:
                return False
    return judged > 0


def _pad(values: list[float], length: int, fill: float) -> list[float]:
    return values + [fill] * (length - len(values))


def aggregate_series(runs: list[dict]) -> dict | None:
    """시각별 범위입니다. 먼저 끝난 회차는 입장 누적을 마지막 값으로, 대기 인원을 0으로 채웁니다."""
    series = [r["series"] for r in runs if r.get("series")]
    if not series:
        return None
    length = max(len(s["entered"]) for s in series)
    entered = [_pad(s["entered"], length, s["entered"][-1] if s["entered"] else 0) for s in series]

    def bands(key: str) -> dict[str, list[dict]]:
        out = {}
        for ref in series[0].get(key, {}):
            columns = [_pad(s[key].get(ref, []), length, 0) for s in series]
            out[ref] = [band(list(values)) for values in zip(*columns, strict=True)]
        return out

    return {
        "origin": series[0]["origin"],
        "step_s": series[0]["step_s"],
        "entered": [band(list(values)) for values in zip(*entered, strict=True)],
        "queues": bands("queues"),
        "zones": bands("zones"),
    }


def aggregate_zones(runs: list[dict]) -> dict[str, dict]:
    """구역별 범위입니다. 최대 밀도의 평균이 큰 순서로 정렬하지만, JSONB에 저장하면 키 순서가 바뀌므로 화면에서 다시 정렬합니다."""
    rows = [r["zones"] for r in runs if r.get("zones")]
    if not rows:
        return {}
    zones = {}
    for zone_id, first in rows[0].items():
        values = [r[zone_id] for r in rows if zone_id in r]
        zones[zone_id] = {"label": first["label"], "area_m2": first["area_m2"], "from_space": first["from_space"]}
        for key in ZONE_KEYS:
            zones[zone_id][key] = band(_numbers(values, key))
    return dict(sorted(zones.items(), key=lambda item: -item[1]["peak_density_pm2"]["mean"]))


def aggregate_runs(runs: list[dict]) -> dict:
    objects: dict[str, dict] = {}
    for object_id in runs[0]["stations"]:
        rows = [r["stations"][object_id] for r in runs if object_id in r["stations"]]
        objects[object_id] = {"label": rows[0]["label"], "kind": rows[0].get("kind")}
        for key in OBJECT_KEYS:
            values = _numbers(rows, key)
            if values:
                objects[object_id][key] = band(values)
    return {
        "run_count_effective": len(runs),
        "global": {key: band(values) for key in GLOBAL_KEYS if (values := _numbers(runs, key))},
        "objects": objects,
        "bottlenecks": _merge_bottlenecks(runs),
        "needs_more_runs": _needs_more_runs(runs),
        "series": aggregate_series(runs),
        "zones": aggregate_zones(runs),
        "timeline": aggregate_timeline(runs),
        "profiles": aggregate_profiles(runs),
        "slot_maps": aggregate_slot_maps(runs),
    }


SESSION_KEYS = ("invited", "at_start", "peak_present", "overflow", "turned_away", "after_food")
BREAK_KEYS = ("sent", "food_peak")


def aggregate_timeline(runs: list[dict]) -> dict:
    """세션·휴식 시간대 지표의 범위. 세션은 key(시설@시작), 휴식은 이름@시작으로 맞춥니다."""
    sessions: dict[str, dict] = {}
    for run in runs:
        for row in run.get("sessions", []):
            entry = sessions.setdefault(row["key"], {k: row[k] for k in ("title", "object_id", "start", "end", "capacity")} | {"_rows": []})
            entry["_rows"].append(row)
    breaks: dict[str, dict] = {}
    for run in runs:
        for row in run.get("breaks", []):
            entry = breaks.setdefault(f"{row['label']}@{row['start']}", {k: row[k] for k in ("label", "start", "end")} | {"_rows": []})
            entry["_rows"].append(row)
    for table, keys in ((sessions, SESSION_KEYS), (breaks, BREAK_KEYS)):
        for entry in table.values():
            rows = entry.pop("_rows")
            for key in keys:
                values = _numbers(rows, key)
                if values:
                    entry[key] = band(values)
    return {
        "sessions": sorted(sessions.values(), key=lambda s: (s["start"], s["title"])),
        "breaks": sorted(breaks.values(), key=lambda b: b["start"]),
    }


def aggregate_slot_maps(runs: list[dict]) -> dict | None:
    """슬롯별 칸 밀도를 회차 사이에서 합칩니다. 칸마다 평균과 P90(없는 회차는 0)을 냅니다."""
    maps = [r["slots"] for r in runs if r.get("slots") and r["slots"].get("rows")]
    if not maps:
        return None
    grid = {k: maps[0][k] for k in ("origin", "cell_m", "nx", "ny")}
    by_key: dict[str, dict] = {}
    for run_map in maps:
        for row in run_map["rows"]:
            entry = by_key.setdefault(row["key"], {k: row[k] for k in ("key", "label", "kind", "start", "end")} | {"_rows": []})
            entry["_rows"].append(row)
    total = len(maps)
    slots = []
    for entry in by_key.values():
        rows = entry.pop("_rows")
        cells: dict[tuple[int, int], list[float]] = {}
        for row in rows:
            for x, y, value in row["cells"]:
                cells.setdefault((x, y), []).append(value)
        merged = []
        for (x, y), values in cells.items():
            padded = values + [0.0] * (total - len(values))
            merged.append([x, y, round(statistics.fmean(padded), 2), round(percentile(padded, 0.9), 2)])
        merged.sort(key=lambda c: -c[3])
        del merged[MAX_SLOT_CELLS:]
        entry["peak"] = band(_numbers(rows, "peak_pm2"))
        entry["crowded_cells"] = band(_numbers(rows, "crowded_cells"))
        entry["cells"] = merged
        slots.append(entry)
    return {**grid, "slots": slots}


# 슬롯 하나에 남기는 칸 수 상한(P90 큰 순). 큰 행사장에서 응답 크기를 제한합니다.
MAX_SLOT_CELLS = 4000
PROFILE_KEYS = ("entered", "stay_mean_min", "visits_mean", "session_share")


def aggregate_profiles(runs: list[dict]) -> dict:
    """참가자 유형별 지표의 범위."""
    table: dict[str, dict] = {}
    for run in runs:
        for pid, row in (run.get("profiles") or {}).items():
            table.setdefault(pid, {"label": row["label"], "_rows": []})["_rows"].append(row)
    for entry in table.values():
        rows = entry.pop("_rows")
        for key in PROFILE_KEYS:
            values = _numbers(rows, key)
            if values:
                entry[key] = band(values)
    return table


def representative_index(runs: list[dict]) -> int:
    """주요 지표가 중앙값에 가장 가까운 회차를 고릅니다."""

    def distance(run: dict) -> float:
        total = 0.0
        for key in REPRESENTATIVE_KEYS:
            values = _numbers(runs, key)
            if not values or run.get(key) is None:
                continue
            spread = (max(values) - min(values)) or 1.0
            total += abs(float(run[key]) - statistics.median(values)) / spread
        return total

    return min(range(len(runs)), key=lambda i: (distance(runs[i]), i))


def _comparison_value(row: dict, key: str) -> float | None:
    # 인원이 다른 안도 비교할 수 있도록 회차별 입장 인원을 분모로 쓴다.
    # 한 사람이 여러 시설에서 이탈할 수 있어 비율(%)이 아닌 100명당 건수다.
    if key == "reneged_per_100":
        count = _comparison_value(row, "reneged_total")
        entered = _comparison_value(row, "entered")
        return count * 100 / entered if count is not None and entered else None
    value = row.get(key)
    if isinstance(value, bool) or not isinstance(value, (float, int)) or not math.isfinite(value) or value < 0:
        return None
    return float(value)


def compare_runs(a: dict[int, dict], b: dict[int, dict]) -> dict:
    """같은 시드끼리 B-A를 집계한다. 지표별 유효 쌍의 합집합만 전체 비교 회차로 센다."""
    seeds = sorted(set(a) & set(b))
    paired_seeds: set[int] = set()
    metrics = []
    for key, label in COMPARISON_METRICS:
        pairs = []
        for seed in seeds:
            left, right = _comparison_value(a[seed], key), _comparison_value(b[seed], key)
            if left is not None and right is not None:
                pairs.append((left, right))
                paired_seeds.add(seed)
        if not pairs:
            continue
        better = sum(1 for x, y in pairs if y < x)
        worse = sum(1 for x, y in pairs if y > x)
        metrics.append(
            {
                "key": key,
                "label": label,
                "a": band([x for x, _ in pairs]),
                "b": band([y for _, y in pairs]),
                "difference": band([y - x for x, y in pairs]),
                "b_better_runs": better,
                "b_worse_runs": worse,
                "pairs": len(pairs),
            }
        )
    return {"paired_seeds": len(paired_seeds), "metrics": metrics}


def count_sources(document: object) -> dict[str, int]:
    """문서 안의 source 값을 세어 입력 출처 분포를 만듭니다."""
    counter: Counter[str] = Counter()

    def walk(node: object) -> None:
        if isinstance(node, dict):
            if isinstance(node.get("source"), str):
                counter[node["source"]] += 1
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    walk(document)
    return dict(counter)
