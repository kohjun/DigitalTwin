"""행사 운영 대안의 지표별 유효 회차와 대기 중 이탈 비교."""

import math

import pytest
from edt_domain.results import compare_runs


def test_only_seeds_with_any_shared_measurement_count_and_zero_is_observed():
    a = {
        1: {"reneged_total": 0, "balks_total": 1},
        2: {"reneged_total": None, "balks_total": 3},
        3: {"wait_mean_s": 55},
        4: {"reneged_total": 9},
    }
    b = {
        1: {"reneged_total": 2, "balks_total": 0},
        2: {"reneged_total": 9, "balks_total": 3},
        3: {"peak_density_pm2": 1.2},
        5: {"reneged_total": 0},
    }
    result = compare_runs(a, b)
    assert result["paired_seeds"] == 2
    metrics = {m["key"]: m for m in result["metrics"]}
    assert set(metrics) == {"balks_total", "reneged_total"}
    assert metrics["balks_total"]["pairs"] == 2
    assert metrics["balks_total"]["b_better_runs"] == 1
    assert metrics["balks_total"]["b_worse_runs"] == 0
    assert metrics["reneged_total"]["pairs"] == 1
    assert metrics["reneged_total"]["difference"]["mean"] == 2
    assert metrics["reneged_total"]["b_worse_runs"] == 1


def test_reneging_is_normalized_per_run_and_per_entrant_without_clamping_repeat_events():
    a = {1: {"entered": 10, "reneged_total": 12}, 2: {"entered": 100, "reneged_total": 0}}
    b = {1: {"entered": 20, "reneged_total": 12}, 2: {"entered": 10, "reneged_total": 1}}
    metrics = {m["key"]: m for m in compare_runs(a, b)["metrics"]}
    assert metrics["reneged_total"]["difference"]["mean"] == 0.5
    relative = metrics["reneged_per_100"]
    assert relative["a"]["mean"] == 60
    assert relative["b"]["mean"] == 35
    assert relative["difference"] == {"mean": -25, "p10": -53, "p90": 3}
    assert (relative["b_better_runs"], relative["b_worse_runs"]) == (1, 1)


@pytest.mark.parametrize("missing", [None, math.inf, math.nan, False, -1, "unknown"])
def test_invalid_observations_are_not_comparisons(missing):
    assert compare_runs({1: {"reneged_total": missing}}, {1: {"reneged_total": 0}}) == {
        "paired_seeds": 0,
        "metrics": [],
    }


def test_empty_arrival_has_no_normalized_rate_but_preserves_other_measurements():
    a = {1: {"entered": 0, "reneged_total": 0, "entry_complete_95_s": None}}
    b = {1: {"entered": 15, "reneged_total": 2, "entry_complete_95_s": 120}}
    assert [m["key"] for m in compare_runs(a, b)["metrics"]] == ["reneged_total"]


def test_queue_density_bottlenecks_and_arrival_are_all_lower_is_better():
    high = {"entry_complete_95_s": 120, "queue_peak_max": 6, "peak_density_pm2": 1.5, "bottleneck_count": 2}
    low = {key: value / 2 for key, value in high.items()}
    result = compare_runs({7: high}, {7: low})
    assert {m["key"] for m in result["metrics"]} == set(high)
    for metric in result["metrics"]:
        assert metric["b_better_runs"] == metric["pairs"] == 1
        assert metric["difference"]["mean"] < 0
