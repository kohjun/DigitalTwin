"""API 입출력 형식."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Annotated, Literal

from edt_domain.quality import EditorState, MeasurementInput, QualityReport
from edt_domain.schema import ClosedDoorPanel, VenueGeometry, VerticalLink
from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator

from .floor_plans import FloorBrief
from .models import VenueAsset

# PostgreSQL returns timestamptz in its session zone. Use the same instant and
# representation for a fresh response, a later read, and an idempotent retry.
UtcTimestamp = Annotated[datetime, AfterValidator(lambda instant: instant.astimezone(UTC))]


class VenueCreate(BaseModel):
    expected_workspace_id: uuid.UUID | None = None
    request_id: uuid.UUID | None = None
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
    approved_at: UtcTimestamp | None


MeasurementBasis = Literal["site", "manufacturer", "design"]
CustomerModel = Literal["include", "footprint"]
PropNote = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240, pattern=r"^[^\x00-\x1f]+$")]


class TeamPropSpec(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100, pattern=r"^[^\x00-\x1f]+$")]
    category: Literal["seating", "tables", "program", "entry", "decor"]
    shape: Literal["rect", "circle"]
    width_m: float = Field(gt=0, allow_inf_nan=False)
    depth_m: float = Field(gt=0, allow_inf_nan=False)
    height_m: float = Field(gt=0, allow_inf_nan=False)
    seat_count: int | None = Field(default=None, ge=0)
    seat_access_edge: int | None = Field(default=None, ge=0, le=3, exclude_if=lambda v: v is None)
    blocks_walking: bool = True
    measurement_basis: MeasurementBasis | None = Field(default=None, exclude_if=lambda v: v is None)
    measurement_note: PropNote | None = Field(default=None, exclude_if=lambda v: v is None)
    model_credit: PropNote | None = Field(default=None, exclude_if=lambda v: v is None)
    customer_model: CustomerModel = Field(default="include", exclude_if=lambda v: v == "include")

    @model_validator(mode="after")
    def check_diameter(self):
        if self.shape == "circle" and self.width_m != self.depth_m:
            raise ValueError("원형의 폭과 깊이는 같은 지름이어야 합니다")
        return self


class TeamProp(BaseModel):
    source_asset_id: uuid.UUID
    revision: int
    listed: bool
    spec: TeamPropSpec


class InstallationProp(BaseModel):
    name: str
    revision: int
    width_m: float
    depth_m: float
    height_m: float
    measurement_basis: MeasurementBasis | None = None
    customer_model: CustomerModel
    model_credit: str | None = None


class AssetOut(BaseModel):
    id: uuid.UUID
    kind: str
    mime: str
    meta: dict
    created_at: UtcTimestamp
    team_prop: TeamProp | None = None

    @classmethod
    def from_asset(cls, row: VenueAsset) -> AssetOut:
        meta = dict(row.meta)
        entry = meta.pop("team_catalog", None) or meta.pop("team_copy", None)
        return cls(id=row.id, kind=row.kind, mime=row.mime, meta=meta, created_at=row.created_at, team_prop=entry)


class VenueOut(BaseModel):
    id: uuid.UUID
    name: str
    venue_type: str
    address: str
    declared_area_m2: float | None
    floor_count: int
    declared_capacity: int | None
    permitted_uses: list[str]
    created_at: UtcTimestamp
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
    unbuilt_floor_ids: list[str]
    vertical_links: list[VerticalLink]
    id: uuid.UUID
    venue_id: uuid.UUID
    number: int
    status: str
    revision: int
    parent_version_id: uuid.UUID | None
    geometry: VenueGeometry
    floors: list[FloorBrief]
    editor: EditorState
    measurements: list[MeasurementInput]
    fidelity_tier: str | None
    approved_at: UtcTimestamp | None
    report: ReportOut


class VersionCreate(BaseModel):
    parent_version_id: uuid.UUID


class ConnectionsSave(BaseModel):
    revision: int = Field(ge=0)
    links: list[VerticalLink]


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
    unbuilt_floor_ids: list[str]
    report: ReportOut
    artifacts: list[ArtifactOut]
    walkable_area_m2: float | None
    closed_doors: list[ClosedDoorPanel] = Field(default_factory=list, exclude_if=lambda v: not v)


class DraftImport(BaseModel):
    asset_id: uuid.UUID
    revision: int


class DxfPreview(BaseModel):
    unit_to_m: float
    unit_assumed: bool
    polygons: list[list[tuple[float, float]]]
    lines: list[tuple[float, float, float, float]]
    truncated: bool
