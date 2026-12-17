from copy import deepcopy

import pytest
from edt_agent.operations_advisor import advise


def run(**changes):
    return {
        "participants": 36,
        "completion_ratio": 1,
        "stuck": 0,
        "outside_walkable_samples": 0,
        "reneged_total": 0,
        "balks_total": 0,
        "bottleneck_count": 0,
        "peak_density_pm2": 1.2,
        "wait_mean_s": 60,
        "queue_peak_max": 6,
        "entry_complete_s": 500,
        "exit_complete_s": 10,
        **changes,
    }


def batch(**changes):
    return {seed: run(**changes) for seed in (3, 7, 11)}


def test_only_paired_runs_count_and_swapping_options_swaps_verdict():
    a = {**batch(), 13: run(wait_mean_s=1)}
    b = {15: run(wait_mean_s=999), **batch(wait_mean_s=45)}
    before = deepcopy((a, b))
    result = advise(a, b, confounds=[])
    assert result["verdict"] == "b" and result["paired_seeds"] == 3
    assert "15초" in result["reasons"][0] and "3/3" in result["reasons"][0]
    assert advise(b, a, confounds=[])["verdict"] == "a"
    assert (a, b) == before


@pytest.mark.parametrize("seeds", [(), (3,), (3, 7)])
def test_insufficient_pairs(seeds):
    result = advise(batch(), {s: run(wait_mean_s=30) for s in seeds}, confounds=[])
    assert result["verdict"] == "insufficient"
    assert "3회" in result["actions"][0]


@pytest.mark.parametrize(
    "changes",
    [
        {"completion_ratio": 0.98},
        {"outside_walkable_samples": 1},
        {"stuck": 2},
        {"participants": 50},
        {"peak_density_pm2": None},
        {"reneged_total": float("nan")},
    ],
)
def test_unmatched_population_missing_metrics_and_incomplete_runs(changes):
    better = batch(wait_mean_s=20)
    better[3].update(changes)
    assert advise(batch(), better, confounds=[])["verdict"] == "insufficient"


def test_repeated_conditions_conflict_reaches_reader():
    result = advise(batch(), batch(wait_mean_s=20), confounds=["인원과 배치를 함께 변경했습니다."])
    assert result["verdict"] == "insufficient"
    assert result["reasons"][0] == "인원과 배치를 함께 변경했습니다."


def test_no_winner_when_wait_shrinks_but_people_leave_or_density_rises():
    for case in (batch(wait_mean_s=30, reneged_total=2), batch(wait_mean_s=30, peak_density_pm2=2)):
        result = advise(batch(), case, confounds=[])
        assert result["verdict"] == "mixed"
        assert len(result["reasons"]) == 2
    one_loss = batch(wait_mean_s=30)
    one_loss[7]["reneged_total"] = 1
    assert advise(batch(), one_loss, confounds=[])["verdict"] == "mixed"


def test_ties_trivial_and_inconsistent_changes_do_not_win():
    for candidate in (batch(), batch(wait_mean_s=59), {**batch(wait_mean_s=10), 7: run(wait_mean_s=80)}):
        result = advise(batch(), candidate, confounds=[])
        assert result["verdict"] == "mixed" and result["reasons"] and result["actions"]


def test_small_drop_in_losses_does_not_block_other_consistent_gains():
    a = batch()
    a[7]["reneged_total"] = 1
    assert advise(a, batch(wait_mean_s=25), confounds=[])["verdict"] == "b"


def test_short_queue_does_not_trigger_staff_cost_or_duplicate_values():
    candidate = batch(
        wait_mean_s=10, stations={"desk": {"label": "접수", "kind": "queue", "wait_mean_s": 10}}
    )
    result = advise(batch(), candidate, confounds=[])
    assert not any("한 명" in s for s in result["actions"])
    assert not any("~" in s for s in result["reasons"])


def test_repeated_bottleneck_has_priority_over_one_off_and_reneging_over_wait():
    candidate = batch(wait_mean_s=40, bottleneck_count=1, reneged_total=2)
    for row in candidate.values():
        row["bottlenecks"] = [{"bbox": [1, 2, 3, 4], "delay_person_s": 50}]
        row["stations"] = {
            "bar": {"label": "바", "kind": "queue", "reneged": 2, "wait_mean_s": 80},
            "desk": {"label": "접수대", "kind": "queue", "reneged": 0, "wait_mean_s": 180},
        }
    candidate[7]["bottlenecks"].append({"bbox": [30, 10, 35, 15], "delay_person_s": 100})
    candidate[7]["bottleneck_count"] = 2
    result = advise(batch(bottleneck_count=3, reneged_total=5), candidate, confounds=[])
    assert result["verdict"] == "b"
    assert "X 2.0m, Y 3.0m" in result["actions"][0]
    assert "가구" in result["actions"][0]
    assert "바에서" in result["actions"][1] and "인력" in result["actions"][1]
