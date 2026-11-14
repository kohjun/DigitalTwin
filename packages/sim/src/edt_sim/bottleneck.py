"""병목 탐지. 정의는 docs/04-simulation-design.md 8절입니다."""

from __future__ import annotations

import numpy as np
from scipy.ndimage import label
from shapely import contains_xy
from shapely.geometry.base import BaseGeometry

from .density import CELL_M, DensityGrid

DENSITY_LIMIT = 2.0
SPEED_RATIO_LIMIT = 0.5
MIN_SAMPLES_PER_WINDOW = 5


def find_bottlenecks(
    positions_cm: np.ndarray,
    states: np.ndarray,
    desired_speed: np.ndarray,
    moving_states: tuple[int, ...],
    tick_s: float,
    grid: DensityGrid,
    excluded: BaseGeometry | None,
    null_coord: int,
) -> list[dict]:
    """대기열·개방 영역을 뺀 셀에서 밀도가 높고 이동이 느린 상태가 30초 이상 이어진 구간을 찾습니다."""
    frames, ny, nx = grid.values.shape
    window = max(1, round(grid.frame_s / tick_s))
    origin_x, origin_y = grid.origin

    usable = np.ones((ny, nx), dtype=bool)
    if excluded is not None and not excluded.is_empty:
        xs = origin_x + (np.arange(nx) + 0.5) * CELL_M
        ys = origin_y + (np.arange(ny) + 0.5) * CELL_M
        grid_x, grid_y = np.meshgrid(xs, ys)
        usable = ~contains_xy(excluded, grid_x, grid_y)

    flagged_any = np.zeros((ny, nx), dtype=bool)
    delay = np.zeros((ny, nx), dtype=np.float64)
    moving = np.isin(states, moving_states)
    for frame in range(frames):
        first = frame * window
        last = min(first + window, positions_cm.shape[0] - 1)
        if last <= first:
            continue
        a = positions_cm[first:last]
        b = positions_cm[first + 1 : last + 1]
        present = (a[..., 0] != null_coord) & (b[..., 0] != null_coord) & moving[first:last]
        if not present.any():
            continue
        steps = np.hypot(*np.moveaxis((b[present].astype(np.float64) - a[present]) / 100.0, -1, 0))
        speeds = steps / tick_s
        agent_index = np.broadcast_to(np.arange(positions_cm.shape[1]), present.shape)[present]
        ratio = np.minimum(speeds / np.maximum(desired_speed[agent_index], 0.1), 1.0)
        ix = np.clip(((a[present][:, 0] / 100.0 - origin_x) / CELL_M).astype(int), 0, nx - 1)
        iy = np.clip(((a[present][:, 1] / 100.0 - origin_y) / CELL_M).astype(int), 0, ny - 1)

        samples = np.zeros((ny, nx))
        total_ratio = np.zeros((ny, nx))
        lost = np.zeros((ny, nx))
        np.add.at(samples, (iy, ix), 1.0)
        np.add.at(total_ratio, (iy, ix), ratio)
        np.add.at(lost, (iy, ix), (1.0 - ratio) * tick_s)
        with np.errstate(divide="ignore", invalid="ignore"):
            mean_ratio = np.where(samples > 0, total_ratio / samples, 1.0)
        flagged = (grid.values[frame] >= DENSITY_LIMIT) & (mean_ratio <= SPEED_RATIO_LIMIT) & (samples >= MIN_SAMPLES_PER_WINDOW) & usable
        flagged_any |= flagged
        delay[flagged] += lost[flagged]

    regions, count = label(flagged_any, structure=np.ones((3, 3)))
    found: list[dict] = []
    for region in range(1, count + 1):
        rows, cols = np.nonzero(regions == region)
        found.append(
            {
                "bbox": [
                    round(origin_x + float(cols.min()) * CELL_M, 2),
                    round(origin_y + float(rows.min()) * CELL_M, 2),
                    round(origin_x + float(cols.max() + 1) * CELL_M, 2),
                    round(origin_y + float(rows.max() + 1) * CELL_M, 2),
                ],
                "delay_person_s": round(float(delay[regions == region].sum()), 1),
                "cells": int(rows.size),
            }
        )
    return sorted(found, key=lambda item: -item["delay_person_s"])
