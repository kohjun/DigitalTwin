"""Worker summaries and replay chunks must remain paired with their original layout and seed."""

import json
from pathlib import Path
from uuid import uuid4

import numpy as np
import pytest
from edt_api.rehearsal_metrics import CHECK_IN, MAX_POINTS, _path, recommend, summarize
from edt_api.sim_models import SimulationBatch, SimulationRun
from edt_api.storage import LocalStorage
from edt_domain.results import aggregate_runs, representative_index


def _batch(metrics):
    runs = [
        SimulationRun(id=uuid4(), seed=data["seed"], metrics=data, status="succeeded") for data in metrics
    ]
    return SimulationBatch(
        runs=runs, run_count=len(runs), status="succeeded", aggregate=aggregate_runs(metrics),
        representative_run_id=runs[representative_index(metrics)].id,
    )


def _candidate(name, wait=10, cost=0):
    metrics = []
    for i, seed in enumerate((11, 12, 13)):
        spots = [{"bbox": [i / 10, 0, 2, 2], "delay_person_s": 2 + 2 * i}] if i < 2 else []
        metrics.append({
            "participants": 2, "seed": seed, "completion_ratio": 1, "stuck": 0,
            "outside_walkable_samples": 0, "peak_density_pm2": 1.5, "wait_mean_s": wait + i,
            "entry_wait_mean_s": 4 - 2 * i,
            "reneged_total": 0, "queue_peak_max": 2, "exit_complete_s": 20,
            "bottlenecks": spots, "bottleneck_count": len(spots),
            "stations": {
                CHECK_IN: {"label": "비공개", "wait_p90_s": 30 + i, "served": 2},
                "b": {"label": "매장", "wait_p90_s": 25 if i == 0 else 40},
            },
        })
    return {"id": name, "title": name, "seats": 2, "batch": _batch(metrics), "cost": cost}


def _rank(*items, **kwargs):
    return recommend(list(items), participants=2, seat_target=2, **kwargs)


def test_comparison_reports_iteration_bands_and_service_percentiles_separately(tmp_path):
    batch = _candidate("A")["batch"]
    summary = summarize(batch, LocalStorage(tmp_path))
    assert summary.wait_s.model_dump() == {"mean": 13, "p10": 12.2, "p90": 13.8}
    assert summary.entry_wait_s.mean == 2
    assert summary.service_wait_p90_s == 36.67
    assert summary.queue_peak.mean == 2 and summary.density_pm2.mean == 1.5
    assert summary.bottleneck_count.mean == 0.667 and len(summary.bottlenecks) == 1
    spot = summary.bottlenecks[0]
    assert spot.bbox == (0, 0, 2, 2) and spot.occurrence_rate == 0.667 and spot.delay_person_s.mean == 3
    assert summary.distance_m is None and not summary.paths and summary.representative_seed == 12
    assert "비공개" not in summary.model_dump_json()
    batch.runs[0].metrics["stations"] = {}
    assert summarize(batch, LocalStorage(tmp_path)).service_wait_p90_s is None


def test_replay_handles_chunk_boundaries_gaps_and_truncated_storage(tmp_path):
    storage = LocalStorage(tmp_path)
    batch = _candidate("A")["batch"]
    batch.runs[1].trajectory_uri = "replay"
    storage.write_bytes("replay/manifest.json", json.dumps({
        "version": 1, "summary": {"seed": 12}, "n_agents": 2, "n_frames": 6, "chunk_frames": 3,
        "null_coord": -32768, "chunks": ["traj_0000.bin", "traj_0001.bin"],
    }).encode())
    missing = [-32768, -32768]
    points = np.array([
        [missing, [0, 0]], [[0, 0], [300, 400]], [[100, 0], missing],
        [[100, 200], [2500, 0]], [[100, 300], [2600, 0]], [missing, missing],
    ], dtype="<i2")
    for i, chunk in enumerate(np.split(points, 2)):
        storage.write_bytes(f"replay/traj_{i:04d}.bin", chunk.tobytes() + bytes(6))
    result = summarize(batch, storage)
    assert result.distance_m == 5  # 4 m + 6 m, excluding the second agent's missing interval
    assert result.paths == [[(0, 0), (1, 0), (1, 3)], [(0, 0), (3, 4)]]
    storage.write_bytes("replay/traj_0001.bin", bytes(28))
    degraded = summarize(batch, storage)
    assert degraded.wait_s == result.wait_s and degraded.distance_m is None and not degraded.paths


def test_long_paths_keep_the_exit_and_outdoor_variance_is_reported(tmp_path):
    points = np.array([[i * 10, 40 * (i % 2)] for i in range(400)], dtype="<i2")
    path = _path(points, -32768)
    assert len(path) <= MAX_POINTS and path[0] == (0, 0) and path[-1] == (39.9, .4)
    batch = _candidate("A", wait=40)["batch"]
    assert not batch.aggregate["needs_more_runs"]
    batch.runs[0].metrics["entry_wait_mean_s"] = 300
    assert summarize(batch, LocalStorage(tmp_path)).needs_more_runs


def test_priority_constraints_cost_and_ties():
    fast, slow = _candidate("fast", cost=20_000), _candidate("slow", wait=300)
    assert _rank(fast, slow, priority="flow").recommended_id == "fast"
    assert _rank(fast, slow, priority="cost").recommended_id == "slow"
    assert _rank(fast, slow, priority="flow", budget=15_000).recommended_id == "slow"
    tied = _rank(slow, _candidate("same", wait=300))
    assert not tied.recommended_id and tied.paired_seeds == 3
    fast["issues"] = ["최소 통로 폭 미달"]
    constrained = _rank(slow, fast, priority="flow")
    assert constrained.recommended_id == "slow"
    assert not constrained.rows[-1].eligible and constrained.rows[-1].reasons == fast["issues"]
    slow["issues"] = ["입석 공간 부족"]
    assert not _rank(slow, fast).recommended_id


def test_outside_wait_is_scored_once_and_incomplete_checkin_withholds_the_winner():
    outdoors, indoors = _candidate("outdoors", wait=0), _candidate("indoors", wait=30)
    for run in outdoors["batch"].runs:
        run.metrics["entry_wait_mean_s"] = 300
    result = _rank(outdoors, indoors)
    assert result.recommended_id == "indoors" and result.rows[1].wait_s == 301
    assert result == _rank(outdoors, indoors)
    outdoors["batch"].runs[0].metrics["stations"][CHECK_IN]["served"] = 1
    rejected = _rank(outdoors, indoors)
    assert rejected.recommended_id is None and "접수" in rejected.headline


def test_full_event_requires_all_runs_to_reach_their_seat_target_and_exit(tmp_path):
    fast, slow = _candidate("fast"), _candidate("slow", wait=300)
    assert summarize(fast["batch"], LocalStorage(tmp_path), full_event=True) is None
    for candidate in (fast, slow):
        for run in candidate["batch"].runs:
            run.metrics["event"] = {"seated": 2, "standing": 0, "circulated": 2, "conversations": 1, "exited": 2}
    assert _rank(fast, slow).recommended_id == "fast"
    fast["batch"].runs[0].metrics["event"].update(seated=1, standing=1)
    assert _rank(fast, slow).recommended_id == "slow"
    slow["batch"].runs[2].metrics["event"]["exited"] = 1
    result = _rank(fast, slow)
    assert not result.recommended_id and "퇴장" in result.headline


def test_group_activity_counts_are_per_conversation_and_old_runs_keep_totals(tmp_path):
    batch = _candidate("A")["batch"]
    storage = LocalStorage(tmp_path)
    for run in batch.runs:
        run.metrics["event"] = {"seated": 2, "standing": 0, "circulated": 0, "conversations": 1, "exited": 2}
    old = summarize(batch, storage, full_event=True).event
    assert old.conversations.mean == 1 and old.seated_conversations is None
    for run in batch.runs:
        run.metrics["event"].update(seated_conversations=1, group_conversations=0, solo_walkers=0)
    current = summarize(batch, storage, full_event=True).event
    assert current.seated_conversations.mean == current.conversations.mean == 1
    assert current.group_conversations.mean == current.solo_walkers.mean == 0


@pytest.mark.parametrize("problem", ["failed", "degraded", "running", "skipped", "missing", "different", "duplicate"])
def test_never_recommends_with_incomplete_or_unpaired_runs(problem):
    broken = _candidate("B")
    runs = broken["batch"].runs
    if problem == "missing":
        runs.pop()
    elif problem in ("different", "duplicate"):
        runs[-1].seed = 20 if problem == "different" else 11
    else:
        runs[-1].status = problem
    assert _rank(_candidate("A", wait=300), broken) is None


@pytest.mark.parametrize("change", [{"participants": 9}, {"stuck": 1}, {"wait_mean_s": None}, {"exited": 1}])
def test_unreliable_scores_withhold_recommendation(change):
    broken = _candidate("B")
    broken["batch"].runs[2].metrics.update(change)
    assert _rank(_candidate("A", wait=300), broken).recommended_id is None


@pytest.mark.slow
def test_sample_hall_worker_replay_roundtrip(tmp_path):
    from edt_sim.playback import write_playback
    from edt_sim.runner import Case, RunOptions, simulate

    case = Case.load(Path(__file__).parents[3] / "fixtures/venues/sample_hall")
    result = simulate(case, RunOptions(seed=1))
    storage = LocalStorage(tmp_path)
    write_playback(storage.path("worker"), case, result)
    batch = _batch([result.summary])
    batch.runs[0].trajectory_uri = "worker"
    summary = summarize(batch, storage)
    assert summary.representative_seed == 1 and len(summary.paths) == 8
    assert summary.wait_s.mean == pytest.approx(result.summary["wait_mean_s"] + result.summary["entry_wait_mean_s"])
    assert summary.distance_m > 0 and summary.service_wait_p90_s is not None
