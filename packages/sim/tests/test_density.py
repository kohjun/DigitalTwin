import numpy as np
import pytest
from edt_sim.density import CELL_M, compute_density
from shapely.geometry import box

NULL = -32768


def grid_positions(xs, ys, frames):
    points = [(round(x * 100), round(y * 100)) for x in xs for y in ys]
    return np.tile(np.array(points, dtype=np.int16), (frames, 1, 1))


def test_uniform_crowd_reads_its_true_density_including_near_walls():
    # 10x10m에 0.5m 간격(4명/㎡)으로 균일하게 배치합니다.
    xs = np.arange(0.25, 10, 0.5)
    grid = compute_density(grid_positions(xs, xs, 60), 1.0, box(0, 0, 10, 10), NULL)
    assert grid.values.shape[1:] == (20, 20)
    assert grid.values[0].mean() == pytest.approx(4.0, abs=0.01)
    # 벽에 붙은 셀도 과소 추정되지 않아야 합니다.
    assert grid.values[0][0, 0] == pytest.approx(4.0, abs=0.05)


def test_people_are_conserved_across_the_grid():
    positions = grid_positions([3.0, 4.0, 5.0], [5.0], 30)
    grid = compute_density(positions, 1.0, box(0, 0, 10, 10), NULL)
    assert (grid.values[0] * CELL_M**2).sum() == pytest.approx(3.0, rel=0.05)


def test_absent_people_are_ignored_and_windows_are_30_seconds():
    positions = np.full((90, 2, 2), NULL, dtype=np.int16)
    positions[30:60, 0] = (500, 500)
    grid = compute_density(positions, 1.0, box(0, 0, 10, 10), NULL)
    assert grid.frame_s == 30.0
    assert grid.values.shape[0] == 3
    assert grid.values[0].max() == 0
    assert grid.values[1].max() > 0
    assert grid.values[2].max() == 0
    assert grid.peak_time_s == 30.0


def test_cells_with_no_walkable_area_stay_zero():
    # 가운데 구멍이 있는 영역입니다.
    walkable = box(0, 0, 10, 10).difference(box(4, 4, 6, 6))
    xs = np.arange(0.25, 4, 0.5)
    grid = compute_density(grid_positions(xs, xs, 30), 1.0, walkable, NULL)
    assert grid.values[0][10, 10] == 0
