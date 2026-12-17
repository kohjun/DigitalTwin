"""공통 회차 비교와 대표 보행 궤적. 집계가 끝난 실행 결과만 읽는다."""

from __future__ import annotations

import json
import math
from statistics import fmean, stdev

import numpy as np
from edt_agent.layout_ranking import rank_layouts
from edt_domain.results import CONVERGENCE_LIMIT, MIN_CONVERGENCE_RUNS, band
from pydantic import BaseModel, FiniteFloat, ValidationError
from shapely.geometry import LineString

from .layout_optimization import DesignRanking
from .sim_models import SimulationBatch, SimulationRun
from .storage import LocalStorage

Point = tuple[float, float]
MAX_PATHS = 8
MAX_POINTS = 256
CHECK_IN = "paired_check_in"


class RehearsalBand(BaseModel):
    """반복 실험 간 분포. 개인별 대기시간의 백분위와는 다르다."""

    mean: FiniteFloat
    p10: FiniteFloat
    p90: FiniteFloat


class RehearsalBottleneck(BaseModel):
    bbox: tuple[FiniteFloat, FiniteFloat, FiniteFloat, FiniteFloat]
    occurrence_rate: FiniteFloat
    delay_person_s: RehearsalBand


class EventParticipation(BaseModel):
    seated: RehearsalBand
    standing: RehearsalBand
    circulated: RehearsalBand
    conversations: RehearsalBand
    exited: RehearsalBand
    # Earlier recordings contain only totals. Missing breakdowns are not zero.
    seated_conversations: RehearsalBand | None = None
    group_conversations: RehearsalBand | None = None
    solo_walkers: RehearsalBand | None = None


class RehearsalMetrics(BaseModel):
    event: EventParticipation | None = None
    wait_s: RehearsalBand
    entry_wait_s: RehearsalBand | None = None
    queue_peak: RehearsalBand
    density_pm2: RehearsalBand
    bottleneck_count: RehearsalBand
    exit_s: RehearsalBand | None
    reneged: RehearsalBand
    service_wait_p90_s: FiniteFloat | None
    distance_m: FiniteFloat | None
    representative_seed: int | None
    paths: list[list[Point]]
    bottlenecks: list[RehearsalBottleneck]
    needs_more_runs: bool


class RehearsalRanking(DesignRanking):
    """최소 좌석 수, 통로 등 운영 조건을 충족한 배치안의 공통 시드 비교."""


def _path(points: np.ndarray, missing: int) -> list[Point]:
    # 입장 전·퇴장 후의 빈 프레임을 잇지 않고 한 사람의 가장 긴 연속 구간만 표시한다.
    visible = (points != missing).all(axis=1)
    borders = np.flatnonzero(np.diff(visible, prepend=False, append=False))
    if not len(borders):
        return []
    start, end = max(borders.reshape(-1, 2), key=lambda span: span[1] - span[0])
    if end - start < 2:
        return []
    track = LineString(points[start:end])
    if not track.length:
        return []
    tolerance_cm = 8
    line = track.simplify(tolerance_cm, preserve_topology=False)
    while len(line.coords) > MAX_POINTS:  # 긴 경로도 퇴장 지점까지 보존한다.
        tolerance_cm *= 2
        line = track.simplify(tolerance_cm, preserve_topology=False)
    return [(x / 100, y / 100) for x, y in line.coords]


def _movement(storage: LocalStorage, run: SimulationRun) -> tuple[float | None, list[list[Point]]]:
    """재생 v1의 int16 좌표를 청크별로 읽는다. 거리는 단순화 전 모든 참가자·프레임 기준이다."""
    if not run.trajectory_uri:
        return None, []
    try:
        data = json.loads(storage.path(f"{run.trajectory_uri}/manifest.json").read_bytes())
        count, total, chunk_frames = data["n_agents"], data["n_frames"], data["chunk_frames"]
        missing = data["null_coord"]
        if (
            data["version"] != 1
            or data["summary"]["seed"] != run.seed
            or count != run.metrics["participants"]
            or not 1 <= count <= 1000
            or not 1 <= chunk_frames <= 600
            or not 1 <= total <= 100_000
        ):
            return None, []
        sample = np.linspace(0, count - 1, num=min(count, MAX_PATHS), dtype=int)
        prev = np.full((1, count, 2), missing, dtype=np.int16)
        seen = np.zeros(count, dtype=bool)
        distance_cm = 0.0
        tracks = []
        for i, offset in enumerate(range(0, total, chunk_frames)):
            frames = min(chunk_frames, total - offset)
            path = storage.path(f"{run.trajectory_uri}/traj_{i:04d}.bin")
            # 한 파일은 전체 좌표(4바이트/명/프레임) 뒤에 상태(1바이트)가 붙는다.
            if path.stat().st_size != frames * count * 5:
                return None, []
            xy = np.fromfile(path, dtype="<i2", count=frames * count * 2).reshape(frames, count, 2)
            tracks.append(xy[:, sample])
            joined = np.concatenate((prev, xy))
            present = (joined != missing).all(axis=2)
            seen |= present.any(axis=0)
            steps = np.diff(joined.astype(np.float32), axis=0)
            distance_cm += np.hypot(steps[..., 0], steps[..., 1]).sum(
                where=present[1:] & present[:-1], dtype=np.float64,
            )
            prev = xy[-1:]
        paths = [_path(points, missing) for points in np.concatenate(tracks).transpose(1, 0, 2)]
        distance = round(float(distance_cm) / (count * 100), 2) if seen.all() else None
        return distance, [path for path in paths if path]
    except (OSError, ValueError, KeyError, TypeError, OverflowError):
        # 보존 기한이 지난 재생 파일 또는 불완전한 청크는 집계 수치와 구분한다.
        return None, []


def _completed(batch: SimulationBatch | None) -> bool:
    return bool(
        batch and batch.status == "succeeded" and batch.runs
        and len(batch.runs) == batch.run_count
        and all(r.status == "succeeded" and r.metrics for r in batch.runs)
    )


def _total_wait(metrics: dict) -> float | None:
    # wait_outside는 접수 줄이 가득 차면 입구에서 대기시킨다. 밀린 줄이 짧은 대기로 보이지 않게 한다.
    waits = (metrics.get("entry_wait_mean_s"), metrics.get("wait_mean_s"))
    if all(type(v) in (int, float) and math.isfinite(v) and v >= 0 for v in waits):
        return round(sum(waits), 3)
    return None


def summarize(batch: SimulationBatch, storage: LocalStorage, *, full_event: bool = False) -> RehearsalMetrics | None:
    if not _completed(batch) or not batch.aggregate:
        return None
    aggregate = batch.aggregate
    representative = next((r for r in batch.runs if r.id == batch.representative_run_id), None)
    distance, paths = _movement(storage, representative) if representative else (None, [])
    try:
        totals = aggregate["global"]
        waits = [_total_wait(r.metrics) for r in batch.runs]
        if None in waits:
            return None
        # 작업자의 변동성 표시는 접수 줄만 본다. 입장 대기를 더한 지표에도 같은 기준을 적용한다.
        uncertain_wait = (
            len(waits) < MIN_CONVERGENCE_RUNS
            or 1.96 * stdev(waits) / math.sqrt(len(waits)) > CONVERGENCE_LIMIT * fmean(waits)
        )
        # 시설별 개인 대기 P90 중 최댓값을 회차별로 구해 평균한다. 관측이 없으면 0으로 간주하지 않는다.
        peaks = [
            max((s["wait_p90_s"] for s in r.metrics["stations"].values()
                 if s.get("wait_p90_s") is not None), default=None)
            for r in batch.runs
        ]
        participation = None
        if full_event:
            # Never mix old admission-only runs with complete events, even on worker upgrades.
            events = [r.metrics["event"] for r in batch.runs]
            participation = EventParticipation.model_validate({
                key: band([event[key] for event in events])
                for key in EventParticipation.model_fields if all(key in event for event in events)
            })
        return RehearsalMetrics(
            event=participation,
            wait_s=band(waits), entry_wait_s=band([r.metrics["entry_wait_mean_s"] for r in batch.runs]),
            queue_peak=totals["queue_peak_max"],
            density_pm2=totals["peak_density_pm2"], bottleneck_count=totals["bottleneck_count"],
            exit_s=totals.get("exit_complete_s"), reneged=totals["reneged_total"],
            service_wait_p90_s=round(fmean(peaks), 2) if None not in peaks else None,
            distance_m=distance, representative_seed=representative.seed if representative else None,
            paths=paths, bottlenecks=aggregate["bottlenecks"],
            needs_more_runs=aggregate["needs_more_runs"] or uncertain_wait,
        )
    except (KeyError, TypeError, ValidationError):
        return None


def recommend(
    candidates: list[dict], *, participants: int, seat_target: int, priority: str = "balanced",
    budget: int | None = None,
) -> RehearsalRanking | None:
    """실패하거나 누락된 회차를 제외해 유리한 후보가 생기지 않도록 모든 배치안의 시드를 확인한다."""
    inputs = []
    constraints = {}
    incomplete = False
    missing_exit = False
    for item in candidates:
        batch = item["batch"]
        if not _completed(batch):
            return None
        runs = {r.seed: {**r.metrics, "wait_mean_s": _total_wait(r.metrics)} for r in batch.runs}
        if len(runs) != batch.run_count or (inputs and runs.keys() != inputs[0]["runs"].keys()):
            return None
        issues = list(item.get("issues", []))
        if any(m.get("stations", {}).get(CHECK_IN, {}).get("served") != participants for m in runs.values()):
            issues.append("참가자 전원의 접수 완료를 확인하지 못했습니다.")
            incomplete = True
        if any("event" in m for m in runs.values()):
            if any(m.get("event", {}).get("exited") != participants for m in runs.values()):
                issues.append("참가자 전원의 퇴장 완료를 확인하지 못했습니다.")
                missing_exit = True
            if any(m.get("event", {}).get("seated", 0) < seat_target for m in runs.values()):
                issues.append("최소 좌석 수만큼 실제로 앉지 못한 회차가 있습니다.")
        if issues:
            constraints[item["id"]] = issues
        inputs.append({**item, "runs": runs})
    if not inputs:
        return None
    ranking = rank_layouts(
        inputs, priority=priority, participants=participants, seat_target=seat_target,
        budget=budget, extra_constraints=constraints,
    )
    if incomplete:
        ranking.update(recommended_id=None, headline="접수가 끝나지 않은 회차가 있어 추천을 보류합니다.")
    elif missing_exit:
        ranking.update(recommended_id=None, headline="퇴장이 끝나지 않은 회차가 있어 추천을 보류합니다.")
    return RehearsalRanking.model_validate(ranking)
