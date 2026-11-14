"""밀도 격자. 정의는 docs/04-simulation-design.md 8절입니다."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.ndimage import gaussian_filter
from shapely import contains_xy
from shapely.geometry import Polygon

CELL_M = 0.5
WINDOW_S = 30.0
SIGMA_M = 0.75
SUBSAMPLES = 5


@dataclass(frozen=True)
class DensityGrid:
    origin: tuple[float, float]
    cell_m: float
    frame_s: float
    values: np.ndarray  # [프레임, 세로 셀, 가로 셀], 명/㎡

    @property
    def peak(self) -> float:
        return float(self.values.max()) if self.values.size else 0.0

    @property
    def peak_time_s(self) -> float:
        if not self.values.size:
            return 0.0
        return float(np.unravel_index(int(self.values.argmax()), self.values.shape)[0] * self.frame_s)


def walkable_area_per_cell(walkable: Polygon, origin: tuple[float, float], nx: int, ny: int, cell_m: float) -> np.ndarray:
    """셀마다 실제로 걸을 수 있는 면적(㎡)입니다."""
    offsets = (np.arange(SUBSAMPLES) + 0.5) / SUBSAMPLES
    xs = origin[0] + (np.arange(nx)[:, None] + offsets).ravel() * cell_m
    ys = origin[1] + (np.arange(ny)[:, None] + offsets).ravel() * cell_m
    grid_x, grid_y = np.meshgrid(xs, ys)
    inside = contains_xy(walkable, grid_x, grid_y).reshape(ny * SUBSAMPLES, nx * SUBSAMPLES)
    return inside.reshape(ny, SUBSAMPLES, nx, SUBSAMPLES).mean(axis=(1, 3)) * cell_m**2


def compute_density(positions_cm: np.ndarray, tick_s: float, walkable: Polygon, null_coord: int) -> DensityGrid:
    """30초 평균 인원을 가우시안으로 펼쳐 보행 가능 면적으로 나눕니다.

    면적에도 같은 커널을 적용(정규화 합성곱)해 벽이나 시설 옆 셀이 과소 추정되지 않게 합니다.
    """
    x0, y0, x1, y1 = walkable.bounds
    origin = (float(x0), float(y0))
    nx = max(1, int(np.ceil((x1 - x0) / CELL_M)))
    ny = max(1, int(np.ceil((y1 - y0) / CELL_M)))
    area = walkable_area_per_cell(walkable, origin, nx, ny, CELL_M)
    sigma = SIGMA_M / CELL_M
    denominator = gaussian_filter(area, sigma, mode="constant")
    usable = (area > 0) & (denominator > 1e-6)

    window = max(1, round(WINDOW_S / tick_s))
    frames = max(1, int(np.ceil(positions_cm.shape[0] / window)))
    values = np.zeros((frames, ny, nx), dtype=np.float32)
    for frame in range(frames):
        chunk = positions_cm[frame * window : (frame + 1) * window]
        present = chunk[..., 0] != null_coord
        counts = np.zeros((ny, nx), dtype=np.float64)
        if present.any():
            ix = np.clip(((chunk[..., 0][present] / 100.0 - origin[0]) / CELL_M).astype(int), 0, nx - 1)
            iy = np.clip(((chunk[..., 1][present] / 100.0 - origin[1]) / CELL_M).astype(int), 0, ny - 1)
            np.add.at(counts, (iy, ix), 1.0 / chunk.shape[0])
        smoothed = gaussian_filter(counts, sigma, mode="constant")
        values[frame][usable] = (smoothed[usable] / denominator[usable]).astype(np.float32)
    return DensityGrid(origin=origin, cell_m=CELL_M, frame_s=window * tick_s, values=values)
