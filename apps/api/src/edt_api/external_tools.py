"""External tools may read one project or submit an edit for in-app approval."""

import hashlib
import json
from contextlib import contextmanager
from datetime import datetime
from typing import Literal
from uuid import UUID

from edt_domain.schema import FurnitureDesign
from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from . import external_layouts as layouts
from .external_access import ACCESS, authorize, own_grant
from .settings import Settings
from .workspace_models import ExternalProposal
from .workspaces import tenant_scope as _tenant

TOOLS = "/v1/external"
REVIEW = ACCESS + "/{grant_id}/proposals"


class LayoutRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    layout_id: UUID
    base_revision: int = Field(ge=0, strict=True)


class CompareInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    first: LayoutRef
    second: LayoutRef


class EditInput(LayoutRef):
    changes: list[layouts.Change] = Field(min_length=1, max_length=20)


class ProposalInput(EditInput):
    preview_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    request_id: UUID


class ObjectPosition(BaseModel):
    center: tuple[float, float]
    rotation_deg: float | None
    furniture_design: FurnitureDesign | None = Field(default=None, exclude_if=lambda v: v is None)


class ProposedChange(BaseModel):
    object_id: str
    label: str
    dx_m: float
    dy_m: float
    rotation_deg: float
    before: ObjectPosition
    after: ObjectPosition


class ReviewIssue(BaseModel):
    code: str
    severity: str
    message: str


class ReviewReport(BaseModel):
    blocked: bool
    issues: list[ReviewIssue]


class ExternalProposalOut(BaseModel):
    id: UUID
    request_id: UUID
    layout_id: UUID
    layout_name: str
    base_revision: int
    created_at: datetime
    changes: list[ProposedChange]
    report: ReviewReport


class ExternalDecisionOut(BaseModel):
    status: Literal["approved", "rejected"]
    revision: int | None


def _preview(db, grant, body: EditInput, *, lock=False) -> dict:
    result = layouts.preview_layout(db, grant.venue_id, body.layout_id, body.base_revision,
                                    body.changes, lock=lock)
    # Bind the exact relative commands and the full validation result (including geometry revision).
    raw = json.dumps([str(grant.id), _commands(body), result], sort_keys=True, separators=(",", ":"))
    return {**result, "preview_id": hashlib.sha256(raw.encode()).hexdigest()}


def _commands(body: EditInput) -> list[dict]:
    return [c.model_dump(mode="json", exclude_defaults=True) for c in body.changes]


def _check_preview(result: dict, body: ProposalInput):
    if result["preview_id"] != body.preview_id:
        raise HTTPException(409, "검토한 배치나 공간 정보가 달라졌습니다. 미리보기를 다시 실행하세요.")
    if result["report"]["blocked"]:
        raise HTTPException(422, "배치 오류를 해결한 뒤 다시 제안하세요.")


def _receipt(row: ExternalProposal) -> dict:
    status = "approved" if row.result_revision is not None else (
        "rejected" if row.payload.get("rejected") else "pending")
    return {"status": status, "request_id": str(row.request_id), "layout_id": str(row.layout_id),
            "base_revision": row.base_revision, "revision": row.result_revision}


def _for_review(row: ExternalProposal) -> ExternalProposalOut:
    data = row.payload
    return ExternalProposalOut(id=row.id, request_id=row.request_id, layout_id=row.layout_id,
                               layout_name=data["name"], base_revision=row.base_revision,
                               created_at=row.created_at, changes=data["changes"], report=data["report"])


def _comparison(a: dict, b: dict) -> dict:
    def compact(item):
        return {key: value for key, value in item.items() if key != "objects"}

    delta = {"objects": b["object_count"] - a["object_count"], "seats": b["seat_count"] - a["seat_count"]}
    for key in ("reachable_seats", "walkable_area_m2"):
        before, after = a["report"][key], b["report"][key]
        delta[key] = None if before is None or after is None else round(after - before, 3)
    return {"first": compact(a), "second": compact(b), "second_minus_first": delta,
            "same_floor_version": all(a[k] == b[k] for k in ("venue_version_id", "venue_revision", "floor_id"))}


def register(app: FastAPI, engine: Engine, settings: Settings):
    @contextmanager
    def transaction(request: Request, response: Response, grant_id: UUID | None = None):
        response.headers["Cache-Control"] = "no-store"
        with Session(engine) as db, db.begin():
            grant, member = (authorize(db, request) if grant_id is None else
                             own_grant(db, request, settings, grant_id))
            yield db, grant, member.workspace_id

    @app.get(TOOLS + "/layouts")
    def list_external_layouts(request: Request, response: Response) -> dict:
        with transaction(request, response) as (db, grant, workspace), _tenant(db, workspace):
            return {"venue_id": str(grant.venue_id), "layouts": layouts.list_layouts(db, grant.venue_id)}

    @app.post(TOOLS + "/inspect")
    def inspect_external_layout(body: LayoutRef, request: Request, response: Response) -> dict:
        with transaction(request, response) as (db, grant, workspace), _tenant(db, workspace):
            return layouts.inspect_layout(db, grant.venue_id, body.layout_id, body.base_revision)

    @app.post(TOOLS + "/compare")
    def compare_external_layouts(body: CompareInput, request: Request, response: Response) -> dict:
        with transaction(request, response) as (db, grant, workspace), _tenant(db, workspace):
            return _comparison(*(layouts.inspect_layout(db, grant.venue_id, ref.layout_id, ref.base_revision)
                                 for ref in (body.first, body.second)))

    @app.post(TOOLS + "/preview")
    def preview_external_changes(body: EditInput, request: Request, response: Response) -> dict:
        with transaction(request, response) as (db, grant, workspace), _tenant(db, workspace):
            return _preview(db, grant, body)

    @app.post(TOOLS + "/proposals")
    def propose_external_changes(body: ProposalInput, request: Request, response: Response) -> dict:
        with transaction(request, response) as (db, grant, workspace):
            existing = db.scalar(select(ExternalProposal).where(
                ExternalProposal.grant_id == grant.id, ExternalProposal.request_id == body.request_id))
            if existing:
                if (existing.layout_id != body.layout_id or existing.base_revision != body.base_revision
                        or existing.payload["preview_id"] != body.preview_id
                        or existing.payload["commands"] != _commands(body)):
                    raise HTTPException(409, "이미 다른 제안에 사용한 요청 ID입니다.")
                return _receipt(existing)
            with _tenant(db, workspace):
                result = _preview(db, grant, body)
                _check_preview(result, body)
            changes = [{**c.model_dump(mode="json"), **item}
                       for c, item in zip(body.changes, result["changes"], strict=True)]
            row = ExternalProposal(grant_id=grant.id, request_id=body.request_id, layout_id=body.layout_id,
                                   base_revision=body.base_revision, payload={
                                       "preview_id": body.preview_id, "commands": _commands(body),
                                       "name": result["name"], "changes": changes,
                                       "report": ReviewReport.model_validate(result["report"]).model_dump(mode="json"),
                                   })
            db.add(row)
            return _receipt(row)

    @app.get(TOOLS + "/proposals/{request_id}")
    def external_status(request_id: UUID, request: Request, response: Response) -> dict:
        with transaction(request, response) as (db, grant, _):
            row = db.scalar(select(ExternalProposal).where(
                ExternalProposal.grant_id == grant.id, ExternalProposal.request_id == request_id))
            if row is None:
                raise HTTPException(404, "이 연결에서 보낸 제안이 없습니다.")
            return _receipt(row)

    @app.get(REVIEW)
    def pending_external_proposals(grant_id: UUID, request: Request, response: Response) -> list[ExternalProposalOut]:
        with transaction(request, response, grant_id) as (db, grant, _):
            rows = db.scalars(select(ExternalProposal).where(
                ExternalProposal.grant_id == grant.id, ExternalProposal.result_revision.is_(None),
                ExternalProposal.payload["rejected"].as_boolean().is_not(True),
            ).order_by(ExternalProposal.created_at.desc()))
            return [_for_review(row) for row in rows]

    @app.post(REVIEW + "/{proposal_id}/{decision}")
    def decide_external_proposal(grant_id: UUID, proposal_id: UUID, decision: Literal["approve", "reject"],
                                 request: Request, response: Response) -> ExternalDecisionOut:
        with transaction(request, response, grant_id) as (db, grant, workspace):
            row = db.scalar(select(ExternalProposal).where(
                ExternalProposal.id == proposal_id, ExternalProposal.grant_id == grant.id).with_for_update())
            if not row:
                raise HTTPException(404, "검토할 제안이 없습니다.")
            status = _receipt(row)["status"]
            target = "approved" if decision == "approve" else "rejected"
            if status not in ("pending", target):
                raise HTTPException(409, "이미 처리한 제안입니다.")
            if status == "pending" and decision == "reject":
                row.payload = {**row.payload, "rejected": True}
            elif status == "pending":
                body = ProposalInput(layout_id=row.layout_id, base_revision=row.base_revision,
                                     request_id=row.request_id, preview_id=row.payload["preview_id"],
                                     changes=row.payload["commands"])
                with _tenant(db, workspace):
                    _check_preview(_preview(db, grant, body, lock=True), body)
                    revision = layouts.commit_layout(db, grant.venue_id, row.layout_id, row.base_revision, body.changes)
                row.result_revision = revision
            return ExternalDecisionOut(status=target, revision=row.result_revision)
