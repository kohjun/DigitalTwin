"""구역 혼잡도 (docs/04-simulation-design.md 8절). 1초 단위 위치 기록에서 구역별 인원을 셉니다."""

from __future__ import annotations

import numpy as np
from edt_domain.zones import CROWDED_PM2, ResolvedZone
from shapely import contains_xy, prepare

# 순간 값 대신 30초 평균의 최댓값을 최대 인원으로 씁니다. 밀도 격자의 시간 창과 같습니다.
WINDOW_S = 30.0


def zone_counts(positions: np.ndarray, zones: list[ResolvedZone], null: int) -> dict[str, np.ndarray]:
    """구역마다 기록 프레임별 인원입니다."""
    frames = positions.shape[0]
    placed = positions[..., 0] != null
    frame_index, agent_index = np.nonzero(placed)
    xs = positions[frame_index, agent_index, 0] / 100.0
    ys = positions[frame_index, agent_index, 1] / 100.0
    counts = {}
    for zone in zones:
        prepare(zone.polygon)
        inside = contains_xy(zone.polygon, xs, ys)
        counts[zone.id] = np.bincount(frame_index[inside], minlength=frames)
    return counts


def zone_summary(counts: dict[str, np.ndarray], zones: list[ResolvedZone], active: np.ndarray, tick_s: float) -> dict[str, dict]:
    """active는 행사장 안에 한 명이라도 있던 프레임입니다. 평균 인원은 그 시간만 봅니다."""
    window = max(1, round(WINDOW_S / tick_s))
    summary = {}
    for zone in zones:
        series = counts[zone.id].astype(float)
        if len(series) >= window:
            cumulative = np.concatenate([[0.0], np.cumsum(series)])
            rolling = (cumulative[window:] - cumulative[:-window]) / window
        else:
            rolling = np.array([series.mean() if len(series) else 0.0])
        peak_index = int(np.argmax(rolling))
        peak = float(rolling[peak_index])
        summary[zone.id] = {
            "label": zone.label,
            "area_m2": zone.area_m2,
            "from_space": zone.from_space,
            "peak_count": round(peak, 2),
            "peak_density_pm2": round(peak / zone.area_m2, 3),
            "peak_time_s": round((peak_index + window / 2) * tick_s),
            "mean_count": round(float(series[active].mean()) if active.any() else 0.0, 2),
            "crowded_s": round(float((rolling >= CROWDED_PM2 * zone.area_m2).sum()) * tick_s),
        }
    return summary
