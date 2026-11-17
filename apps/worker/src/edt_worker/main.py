"""시뮬레이션 작업자. 대기 중인 회차를 하나씩 가져와 실행합니다 (docs/02-architecture.md 9절)."""

from __future__ import annotations

import argparse
import multiprocessing
import time
import uuid
from datetime import UTC, datetime, timedelta

from edt_api import event_models, field_models  # noqa: F401 - 외래 키 해석을 위해 테이블을 등록합니다.
from edt_api.settings import Settings, load_settings
from edt_api.sim_models import SimulationBatch, SimulationRun
from edt_api.storage import LocalStorage
from edt_domain.compiler import CompileError
from edt_domain.results import aggregate_runs, can_stop_early, representative_index
from edt_domain.simulation_input import SimulationInput
from edt_sim.engine import EngineConfig
from edt_sim.playback import write_playback
from edt_sim.runner import Case, RunOptions, RunTimedOut, simulate
from pydantic import ValidationError
from sqlalchemy import create_engine, or_, select
from sqlalchemy.orm import Session, sessionmaker

MAX_ATTEMPTS = 3
STALE_AFTER = timedelta(seconds=120)
HEARTBEAT_EVERY_S = 3.0
STUCK_LIMIT = 0.01
MIN_COMPLETION = 0.95
MIN_SUCCESS_RATIO = 0.8
OK_STATUSES = ("succeeded", "degraded")
# skipped: 결과가 안정돼 조기 종료하면서 실행하지 않은 회차
TERMINAL_STATUSES = (*OK_STATUSES, "failed", "skipped")
INPUT_ERRORS = (CompileError, ValueError, ValidationError, RunTimedOut)


class RunSkipped(Exception):
    """조기 종료로 이 회차를 건너뛰게 되어 실행을 멈춥니다."""


def _now() -> datetime:
    return datetime.now(UTC)


class Worker:
    def __init__(self, settings: Settings | None = None, early_stop: bool = True):
        settings = settings or load_settings()
        self.wall_limit_s = settings.worker_wall_limit_s
        self.early_stop = early_stop
        self.engine = create_engine(settings.database_url, pool_pre_ping=True)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.storage = LocalStorage(settings.storage_dir)

    def recover_stale(self, db: Session) -> None:
        """하트비트가 끊긴 회차를 되돌리거나 실패 처리합니다."""
        limit = _now() - STALE_AFTER
        stale = db.scalars(
            select(SimulationRun)
            .where(SimulationRun.status == "running", or_(SimulationRun.heartbeat_at < limit, SimulationRun.heartbeat_at.is_(None)))
            .with_for_update(skip_locked=True)
        ).all()
        batches = set()
        for run in stale:
            if run.attempts < MAX_ATTEMPTS:
                run.status = "queued"
                run.progress = 0.0
            else:
                run.status = "failed"
                run.error = "작업자가 응답하지 않았습니다"
                run.finished_at = _now()
                batches.add(run.batch_id)
        db.commit()
        for batch_id in batches:
            self.finish_batch(db, batch_id)

    def claim(self, db: Session) -> uuid.UUID | None:
        """대기 중인 회차 하나를 잠그고 가져옵니다. 여러 작업자가 동시에 돌아도 겹치지 않습니다."""
        run = db.scalars(
            # 같은 묶음 안에서는 시드 순서로 실행해, 조기 종료해도 끝난 회차가 앞쪽 시드로 모입니다(배치안 비교의 시드 짝 유지).
            select(SimulationRun)
            .where(SimulationRun.status == "queued")
            .order_by(SimulationRun.created_at, SimulationRun.seed)
            .limit(1)
            .with_for_update(skip_locked=True)
        ).first()
        if run is None:
            db.rollback()
            return None
        run.status = "running"
        run.attempts += 1
        run.heartbeat_at = _now()
        run.batch.status = "running"
        db.commit()
        return run.id

    def finish_batch(self, db: Session, batch_id: uuid.UUID) -> None:
        batch = db.scalars(select(SimulationBatch).where(SimulationBatch.id == batch_id).with_for_update()).one()
        self.stop_early_if_stable(db, batch)
        statuses = [r.status for r in batch.runs]
        if all(s in TERMINAL_STATUSES for s in statuses):
            succeeded = [r for r in batch.runs if r.status in OK_STATUSES and r.metrics]
            attempted = [s for s in statuses if s != "skipped"]
            batch.status = "succeeded" if attempted and len(succeeded) / len(attempted) >= MIN_SUCCESS_RATIO else "failed"
            if batch.status == "succeeded":
                metrics = [r.metrics for r in succeeded]
                batch.aggregate = aggregate_runs(metrics)
                # 시간대별 혼잡 지도 원본은 집계에만 쓰고 회차에는 남기지 않습니다(큰 행사장에서 회차당 수백 KB).
                for run in succeeded:
                    run.metrics = {k: v for k, v in run.metrics.items() if k != "slots"}
                representative = succeeded[representative_index(metrics)]
                batch.representative_run_id = representative.id
                # 궤적은 용량이 크므로 대표 회차만 남깁니다.
                for run in succeeded:
                    if run is not representative and run.trajectory_uri:
                        self.storage.remove_tree(run.trajectory_uri)
                        run.trajectory_uri = None
        db.commit()

    def stop_early_if_stable(self, db: Session, batch: SimulationBatch) -> None:
        """끝난 회차만으로 범위가 안정되면 남은 회차를 건너뜁니다.

        회차 길이가 비슷해 작업자 수만큼 한꺼번에 끝나므로, 실행 중인 회차도 함께 멈춰야 시간이 줄어듭니다.
        실행 중인 회차는 다음 하트비트(최대 HEARTBEAT_EVERY_S초)에서 멈추고 결과를 버립니다.
        """
        if not self.early_stop:
            return
        done = sorted((r for r in batch.runs if r.status in OK_STATUSES and r.metrics), key=lambda r: r.seed)
        if not can_stop_early([r.metrics for r in done]):
            return
        waiting = db.scalars(
            select(SimulationRun)
            .where(SimulationRun.batch_id == batch.id, SimulationRun.status.in_(("queued", "running")))
            .with_for_update(skip_locked=True)
        ).all()
        for run in waiting:
            run.status = "skipped"
            run.finished_at = _now()
        db.flush()

    def execute(self, run_id: uuid.UUID) -> None:
        with self.sessions() as db:
            run = db.get(SimulationRun, run_id)
            batch_id, seed, input_uri = run.batch_id, run.seed, run.batch.input_uri

        last_beat = [time.monotonic()]

        def beat(progress: float) -> None:
            if time.monotonic() - last_beat[0] < HEARTBEAT_EVERY_S:
                return
            last_beat[0] = time.monotonic()
            with self.sessions() as db:
                row = db.get(SimulationRun, run_id)
                if row.status == "skipped":
                    raise RunSkipped
                row.progress = round(progress, 3)
                row.heartbeat_at = _now()
                db.commit()

        try:
            frozen = SimulationInput.model_validate_json(self.storage.path(input_uri).read_bytes())
            case = Case(venue=frozen.venue, layout=frozen.layout, demand=frozen.demand)
            settings = frozen.engine
            options = RunOptions(
                seed=seed,
                engine=EngineConfig(model=settings.model, dt_s=settings.dt_s, time_gap_s=settings.time_gap_s, radius_m=settings.radius_m),
                tick_s=settings.behavior_tick_s,
                wall_limit_s=self.wall_limit_s,
            )
            result = simulate(case, options, beat)
            key = f"simulations/runs/{run_id}"
            write_playback(self.storage.path(key), case, result)
        except RunSkipped:
            return
        except INPUT_ERRORS as error:
            self._fail(run_id, batch_id, str(error))
            return
        except Exception as error:  # noqa: BLE001 - 인프라 오류는 재시도하고, 원인은 기록합니다.
            self._retry_or_fail(run_id, batch_id, f"{type(error).__name__}: {error}")
            return

        if result.summary["entered"] == 0:
            self._fail(run_id, batch_id, "아무도 입장하지 못했습니다. 입구 설정을 확인하세요")
            return

        unreliable = result.summary["stuck_ratio"] > STUCK_LIMIT or result.summary["completion_ratio"] < MIN_COMPLETION
        with self.sessions() as db:
            row = db.get(SimulationRun, run_id)
            if row.status == "skipped":
                # 실행 중에 조기 종료가 결정됐습니다. 묶음은 이미 집계됐으므로 결과를 버립니다.
                self.storage.remove_tree(key)
                return
            row.status = "degraded" if unreliable else "succeeded"
            row.progress = 1.0
            row.metrics = result.summary
            row.stuck_ratio = result.summary["stuck_ratio"]
            row.trajectory_uri = key
            row.finished_at = _now()
            row.batch.cpu_seconds += result.summary["wall_s"]
            db.commit()
            self.finish_batch(db, batch_id)

    def _fail(self, run_id: uuid.UUID, batch_id: uuid.UUID, message: str) -> None:
        with self.sessions() as db:
            row = db.get(SimulationRun, run_id)
            row.status = "failed"
            row.error = message[:2000]
            row.finished_at = _now()
            db.commit()
            self.finish_batch(db, batch_id)

    def _retry_or_fail(self, run_id: uuid.UUID, batch_id: uuid.UUID, message: str) -> None:
        with self.sessions() as db:
            row = db.get(SimulationRun, run_id)
            attempts = row.attempts
            if attempts < MAX_ATTEMPTS:
                row.status = "queued"
                row.progress = 0.0
                row.error = message[:2000]
                db.commit()
                return
        self._fail(run_id, batch_id, message)

    def run_once(self) -> bool:
        """회차 하나를 처리합니다. 처리할 것이 없으면 False입니다."""
        with self.sessions() as db:
            self.recover_stale(db)
            run_id = self.claim(db)
        if run_id is None:
            return False
        self.execute(run_id)
        return True

    def loop(self, idle_s: float = 1.0) -> None:
        while True:
            if not self.run_once():
                time.sleep(idle_s)


def _serve() -> None:
    Worker().loop()


def main() -> None:
    parser = argparse.ArgumentParser(prog="edt-worker")
    parser.add_argument("--concurrency", type=int, default=1, help="동시에 처리할 회차 수")
    args = parser.parse_args()
    if args.concurrency <= 1:
        _serve()
        return
    context = multiprocessing.get_context("spawn")
    processes = [context.Process(target=_serve, daemon=True) for _ in range(args.concurrency)]
    for process in processes:
        process.start()
    for process in processes:
        process.join()


if __name__ == "__main__":
    main()
