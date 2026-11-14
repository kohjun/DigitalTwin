"""API 입출력 형식."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from edt_domain.quality import EditorState, MeasurementInput, QualityReport
from edt_domain.schema import VenueGeometry
from pydantic import BaseModel, Field


class VenueCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    venue_type: str = Field(min_length=1, max_length=50)
    address: str = ""
    declared_area_m2: float | None = Field(default=None, gt=0)
    floor_count: int = Field(default=1, ge=1)
    declared_capacity: int | None = Field(default=None, gt=0)
    permitted_uses: list[str] = []


class VersionBrief(BaseModel):
    id: uuid.UUID
    number: int
    status: str
    fidelity_tier: str | None
    approved_at: datetime | None


class AssetOut(BaseModel):
    id: uuid.UUID
    kind: str
    mime: str
    meta: dict
    created_at: datetime


class VenueOut(BaseModel):
    id: uuid.UUID
    name: str
    venue_type: str
    address: str
    declared_area_m2: float | None
    floor_count: int
    declared_capacity: int | None
    permitted_uses: list[str]
    created_at: datetime
    versions: list[VersionBrief]
    assets: list[AssetOut]


class IssueOut(BaseModel):
    code: str
    severity: Literal["error", "warning"]
    message: str
    ref: str | None = None


class ReportOut(BaseModel):
    issues: list[IssueOut]
    quality: QualityReport
    compiled_ok: bool


class VersionOut(BaseModel):
    id: uuid.UUID
    venue_id: uuid.UUID
    number: int
    status: str
    revision: int
    parent_version_id: uuid.UUID | None
    geometry: VenueGeometry
    editor: EditorState
    measurements: list[MeasurementInput]
    fidelity_tier: str | None
    approved_at: datetime | None
    report: ReportOut


class VersionCreate(BaseModel):
    parent_version_id: uuid.UUID


class GeometrySave(BaseModel):
    revision: int
    geometry: VenueGeometry
    editor: EditorState


class MeasurementsSave(BaseModel):
    measurements: list[MeasurementInput]


class ArtifactOut(BaseModel):
    id: uuid.UUID
    kind: str
    input_sha256: str


class CompileOut(BaseModel):
    report: ReportOut
    artifacts: list[ArtifactOut]
    walkable_area_m2: float | None


class DraftImport(BaseModel):
    asset_id: uuid.UUID
    revision: int


class DxfPreview(BaseModel):
    unit_to_m: float
    unit_assumed: bool
    polygons: list[list[tuple[float, float]]]
    lines: list[tuple[float, float, float, float]]
    truncated: bool
