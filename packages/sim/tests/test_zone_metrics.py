"""구역 혼잡도 지표. 엔진 없이 위치 기록을 직접 만들어 계산을 확인합니다."""

import numpy as np
import pytest
from edt_domain.zones import ResolvedZone
from edt_sim.zones import zone_counts, zone_summary
from shapely.geometry import Polygon

NULL = -32768


def test_counts_peak_and_crowded_time():
    frames, agents = 120, 30
    positions = np.full((frames, agents, 2), NULL, dtype=np.int16)
    # 0–59초에는 10명, 60–119초에는 30명이 2x2m 구역 안에 있습니다. 1명은 늘 구역 밖입니다.
    for t in range(frames):
        inside = 10 if t < 60 else 29
        positions[t, :inside] = (100, 100)
        positions[t, inside] = (900, 900)
    zone = ResolvedZone("z", "구역", Polygon([(0, 0), (2, 0), (2, 2), (0, 2)]), 4.0, False)
    counts = zone_counts(positions, [zone], NULL)
    assert counts["z"][0] == 10 and counts["z"][-1] == 29
    row = zone_summary(counts, [zone], (positions[..., 0] != NULL).any(axis=1), 1.0)["z"]
    assert row["peak_count"] == pytest.approx(29)
    assert row["peak_density_pm2"] == pytest.approx(29 / 4, abs=1e-3)
    assert 60 <= row["peak_time_s"] <= 120
    # 30초 평균이 4명(1명/㎡)을 넘는 시간은 전체입니다.
    assert row["crowded_s"] == frames - 30 + 1
    assert row["mean_count"] == pytest.approx((10 * 60 + 29 * 60) / 120)


def test_empty_venue_has_zero_occupancy():
    positions = np.full((10, 3, 2), NULL, dtype=np.int16)
    zone = ResolvedZone("z", "구역", Polygon([(0, 0), (2, 0), (2, 2), (0, 2)]), 4.0, False)
    counts = zone_counts(positions, [zone], NULL)
    row = zone_summary(counts, [zone], (positions[..., 0] != NULL).any(axis=1), 1.0)["z"]
    assert row["peak_count"] == 0
    assert row["mean_count"] == 0
