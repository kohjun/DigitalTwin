"""Monthly workspace allowances use logical runs and the batch admission time in Korea."""

from datetime import datetime, timedelta, timezone
from typing import Annotated
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from .sim_models import SimulationBatch, SimulationRun
from .storage_usage import effective_limit
from .subscription_ledger import workspace_entitlements

KST = timezone(timedelta(hours=9))
COMPLETED = ("succeeded", "degraded")
RESERVED = ("queued", "running")
RunLimit = Annotated[int, Field(strict=True, ge=0, le=2_147_483_647)]


class RunBudgetChange(BaseModel):
    previous_runs: RunLimit | None
    limit_runs: RunLimit | None


class SimulationUsage(BaseModel):
    workspace_id: UUID | None
    month: str
    completed: int
    reserved: int
    failed: int
    skipped: int
    completed_wall_seconds: float
    team_limit: int | None
    service_limit: int | None
    plan_limit: int | None
    limit: int | None
    remaining: int | None


def month_window(now: datetime, previous: bool = False) -> tuple[datetime, datetime]:
    start = now.astimezone(KST).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    if previous:
        return (start - timedelta(days=1)).replace(day=1), start
    return start, (start + timedelta(days=32)).replace(day=1)


def team_limit(db: Session, lock: bool = False) -> int | None:
    workspace = db.info.get("workspace_id")
    if workspace is None:
        if lock:
            # The legacy single-user schema has no workspace row to serialize admissions.
            db.execute(text("SELECT pg_advisory_xact_lock(719255102)"))
        return None
    query = "SELECT monthly_run_limit FROM public.gp_workspace WHERE id = :workspace"
    return db.execute(text(query + (" FOR UPDATE" if lock else "")), {"workspace": workspace}).scalar_one()


def monthly_runs(start: datetime, end: datetime, *columns):
    return (select(*columns).select_from(SimulationRun).join(SimulationBatch)
            .where(SimulationBatch.created_at >= start, SimulationBatch.created_at < end))


def plan_limit(db: Session, now: datetime) -> int | None:
    workspace = db.info.get("workspace_id")
    if workspace is None:
        return None
    terms = workspace_entitlements(db, now)
    return terms.monthly_runs if terms else db.info.get("free_run_limit")


def check_capacity(db: Session, team: int | None, now: datetime, requested: int) -> None:
    limit = effective_limit(team, db.info.get("service_run_limit"), plan_limit(db, now))
    if limit is None:
        return
    used = db.scalar(monthly_runs(*month_window(now), func.count())
                     .where(SimulationRun.status.in_(RESERVED + COMPLETED)))
    remaining = max(0, limit - used)
    if requested > remaining:
        raise HTTPException(409, f"이번 달 남은 시뮬레이션은 {remaining}회입니다. 요청한 {requested}회의 실행 횟수를 줄이거나 팀 한도를 확인하세요.")


def measure(db: Session, previous: bool = False) -> SimulationUsage:
    now = datetime.now(KST)
    start, end = month_window(now, previous)
    # Current limits can change at any time. Do not attribute today's limit to a past month.
    team = None if previous else team_limit(db)
    service = None if previous else db.info.get("service_run_limit")
    plan = None if previous else plan_limit(db, now)
    limit = effective_limit(team, service, plan)
    status = SimulationRun.status
    wall_seconds = SimulationRun.metrics["wall_s"].as_float()
    completed, reserved, failed, skipped, seconds = db.execute(monthly_runs(
        start, end, func.count().filter(status.in_(COMPLETED)), func.count().filter(status.in_(RESERVED)),
        func.count().filter(status == "failed"), func.count().filter(status == "skipped"),
        func.sum(wall_seconds).filter(status.in_(COMPLETED)),
    )).one()
    return SimulationUsage(workspace_id=db.info.get("workspace_id"), month=start.strftime("%Y-%m"),
                           completed=completed, reserved=reserved, failed=failed, skipped=skipped,
                           completed_wall_seconds=seconds or 0, team_limit=team, service_limit=service,
                           plan_limit=plan, limit=limit, remaining=None if limit is None else max(0, limit - completed - reserved))
