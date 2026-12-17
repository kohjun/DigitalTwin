from copy import deepcopy

import pytest
from edt_agent.layout_ranking import WEIGHTS, rank_layouts


def candidate(name, *, seats=12, cost=40000, seeds=(7, 11, 13), **overrides):
    return {
        "id": name,
        "title": f"{name} 배치안",
        "seats": seats,
        "cost": cost,
        "runs": {
            seed: {
                "seed": seed,
                "participants": 20,
                "completion_ratio": 1,
                "stuck": 0,
                "outside_walkable_samples": 0,
                "peak_density_pm2": 1.5,
                "wait_mean_s": 50,
                "reneged_total": 0,
                "bottleneck_count": 0,
                "queue_peak_max": 5,
                "exit_complete_s": 20,
                **overrides,
            }
            for seed in seeds
        },
    }


def rank(*items, priority="balanced", seat_target=0, budget=None):
    return rank_layouts(
        list(items), priority=priority, participants=20, seat_target=seat_target, budget=budget
    )


def test_common_seeds_only_and_no_mutation():
    left = candidate("a", seeds=(7, 11, 13, 19), wait_mean_s=120)
    right = candidate("b", seeds=(1, 7, 11, 13), wait_mean_s=0)
    right["runs"][1]["wait_mean_s"] = 10000
    snapshot = deepcopy([left, right])
    result = rank(left, right)
    assert result == rank(right, left)
    assert [left, right] == snapshot
    assert result["paired_seeds"] == 3 and result["recommended_id"] == "b"
    assert result["rows"][0]["wait_s"] == 0
    assert all(0 <= row["score"] <= 100 for row in result["rows"])


def test_seat_and_budget_boundaries_unsimulated_rejections_and_zero_budget():
    small = candidate("small", seats=9, cost=0, seeds=())
    pricey = candidate("pricey", cost=1, seeds=())
    enough = candidate("enough", seats=10, cost=0)
    result = rank(small, pricey, enough, seat_target=10, budget=0)
    assert result["recommended_id"] == "enough"
    assert result["paired_seeds"] == 3
    rows = {r["id"]: r for r in result["rows"]}
    assert "1석" in rows["small"]["reasons"][0] and "1원" in rows["pricey"]["reasons"][0]
    assert rows["pricey"]["score"] is None and not rows["pricey"]["eligible"]
    assert not rank(small, pricey, budget=0, seat_target=10)["recommended_id"]
    assert not rank()["recommended_id"]
    assert not rank(enough)["recommended_id"]


def test_priorities_change_selection():
    assert all(sum(weights) == 100 for weights in WEIGHTS.values())
    roomy = candidate("more", seats=20, cost=50000, wait_mean_s=200, bottleneck_count=2)
    cheap = candidate("cheap", seats=4, cost=0, wait_mean_s=400, peak_density_pm2=3)
    fast = candidate("fast", seats=10, cost=50000, wait_mean_s=0, peak_density_pm2=0.8)
    for priority, key in [("cost", "cheap"), ("flow", "fast"), ("capacity", "more")]:
        assert rank(cheap, roomy, fast, priority=priority)["recommended_id"] == key


@pytest.mark.parametrize("seeds", [(), (7,), (7, 11), (5, 8, 9)])
def test_short_or_disjoint_run_sets_do_not_win(seeds):
    result = rank(candidate("a", wait_mean_s=0), candidate("b", seeds=seeds))
    assert not result["recommended_id"]
    assert result["paired_seeds"] == len(set(seeds) & {7, 11, 13})


@pytest.mark.parametrize(
    "invalid",
    [
        {"wait_mean_s": None},
        {"peak_density_pm2": float("nan")},
        {"reneged_total": -1},
        {"queue_peak_max": True},
        {"stuck": 2},
        {"outside_walkable_samples": 1},
        {"participants": 19},
        {"completion_ratio": 0.99},
        {"entered": 19},
        {"exited": 19},
        {"seed": 100},
    ],
)
def test_invalid_or_incomplete_candidate_cannot_make_another_the_winner(invalid):
    broken = candidate("broken", wait_mean_s=1)
    broken["runs"][7].update(invalid)
    result = rank(broken, candidate("other"))
    assert result["recommended_id"] is None
    assert result["rows"][1]["score"] is None and not result["rows"][1]["eligible"]


def test_missing_zero_and_unstable_results():
    assert rank(candidate("a"), candidate("b", cost=None))["recommended_id"] is None
    assert rank(candidate("a"), candidate("b", seats=-1))["recommended_id"] is None
    missing = candidate("b")
    del missing["runs"][7]["reneged_total"]
    result = rank(candidate("a"), missing)
    assert result["rows"][0]["reneged"] == 0 and result["rows"][1]["reneged"] is None
    assert rank(candidate("a"), candidate("b"))["recommended_id"] is None
    assert rank(candidate("a"), candidate("b", wait_mean_s=49))["recommended_id"] is None
    partial = candidate("b", wait_mean_s=0)
    partial["runs"][7]["wait_mean_s"] = 55
    assert rank(candidate("a", wait_mean_s=1000), candidate("c"), partial)["recommended_id"] is None


def test_invalid_request():
    with pytest.raises(ValueError):
        rank(candidate("a"), candidate("a"))
    with pytest.raises(ValueError):
        rank(candidate("a"), priority="unknown")
    with pytest.raises(ValueError):
        rank(candidate("a"), budget=-1)
