"""Workspace upload budgets count each stored original once, including legacy uploads."""

from pathlib import Path
from typing import Annotated

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select, text, update
from sqlalchemy.orm import Session

from .models import VenueAsset
from .settings import Settings
from .storage import LocalStorage, workspace_key
from .subscription_ledger import workspace_entitlements

ByteLimit = Annotated[int, Field(ge=0, le=2**53 - 1, strict=True)]


class BudgetChange(BaseModel):
    previous_bytes: ByteLimit | None
    limit_bytes: ByteLimit | None


class UploadCapacity(BaseModel):
    remaining_bytes: int | None
    file_limit_bytes: int


class WorkspaceUsage(BaseModel):
    workspace_id: str
    source_bytes: int
    source_files: int
    missing_sizes: int
    by_kind: dict[str, int]
    team_limit_bytes: int | None
    service_limit_bytes: int | None
    plan_limit_bytes: int | None
    limit_bytes: int | None
    venue_files_bytes: int
    share_files_bytes: int
    simulation_files_bytes: int


def effective_limit(*limits: int | None) -> int | None:
    return min((limit for limit in limits if limit is not None), default=None)


def plan_limit(db: Session, settings: Settings) -> int | None:
    terms = workspace_entitlements(db)
    return terms.storage_bytes if terms else settings.billing_free_storage_bytes


def team_limit(db: Session, lock=False) -> int | None:
    # Project sessions use a tenant schema. The budget belongs to the central workspace.
    query = "SELECT upload_limit_bytes FROM public.gp_workspace WHERE id = :id"
    return db.execute(text(query + (" FOR UPDATE" if lock else "")), {"id": db.info["workspace_id"]}).scalar_one()


def originals(db: Session, storage: LocalStorage, cache_sizes: bool = False):
    source = ~VenueAsset.meta.has_key("team_copy")
    legacy = func.array_agg(VenueAsset.uri).filter(VenueAsset.source_bytes.is_(None))
    rows = db.execute(select(VenueAsset.kind, func.count(), func.sum(VenueAsset.source_bytes), legacy)
                      .where(source).group_by(VenueAsset.kind))
    sizes, count, missing = {}, 0, 0
    for kind, files, measured, unmeasured in rows:
        sizes[kind] = int(measured or 0)
        count += files
        for key in unmeasured or ():
            try:
                size = storage.path(key).stat().st_size
            except FileNotFoundError:
                missing += 1
                continue
            sizes[kind] += size
            if cache_sizes:
                db.execute(update(VenueAsset).where(source, VenueAsset.uri == key,
                           VenueAsset.source_bytes.is_(None)).values(source_bytes=size))
    return sizes, count, missing


def remaining(db: Session, settings: Settings, storage: LocalStorage, *, lock=False):
    if not db.info.get("workspace_id"):
        return None
    limit = effective_limit(team_limit(db, lock), settings.workspace_upload_limit_bytes, plan_limit(db, settings))
    if limit is None:
        return None
    sizes, _, missing = originals(db, storage, cache_sizes=lock)
    if missing:
        raise HTTPException(409, "기존 업로드 원본의 크기를 확인할 수 없습니다. 저장 공간에서 누락 건수를 확인하세요")
    return max(0, limit - sum(sizes.values()))


def check_size(size: int, file_limit: int, available: int | None):
    if size > file_limit:
        raise HTTPException(413, "파일이 너무 큽니다")
    if available is not None and size > available:
        raise HTTPException(413, f"팀 업로드 한도를 초과합니다. 남은 {available:,}바이트 · 선택한 파일 {size:,}바이트")


def folder_bytes(folder: Path) -> int:
    total = 0
    if not folder.exists():
        return total
    for parent, _, files in folder.walk():
        for name in files:
            path = parent / name
            if name.startswith(".pending-") or path.is_symlink():
                continue
            try:
                if path.is_file():
                    total += path.stat().st_size
            except FileNotFoundError:
                continue  # A share can be revoked while the usage view is open.
    return total


def measure(db: Session, settings: Settings, storage: LocalStorage) -> WorkspaceUsage:
    workspace = db.info.get("workspace_id")
    if not workspace:
        raise HTTPException(401, "팀 저장 공간을 확인하려면 로그인하세요")
    budget = team_limit(db)
    plan = plan_limit(db, settings)
    sizes, count, missing = originals(db, storage)
    folder = storage.path(workspace_key(db, ""))
    return WorkspaceUsage(workspace_id=str(workspace), source_bytes=sum(sizes.values()), source_files=count,
        missing_sizes=missing, by_kind=sizes, team_limit_bytes=budget, service_limit_bytes=settings.workspace_upload_limit_bytes,
        plan_limit_bytes=plan, limit_bytes=effective_limit(budget, settings.workspace_upload_limit_bytes, plan),
        venue_files_bytes=folder_bytes(folder / "venues"),
        share_files_bytes=folder_bytes(folder / "shares"), simulation_files_bytes=folder_bytes(folder / "simulations"))
