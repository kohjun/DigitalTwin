"""Compare field readings with the geometry and inventory of a pinned design."""

import json
import uuid
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Annotated, Literal

from edt_domain.layout_report import validate_layout
from edt_domain.schema import LayoutDoc, Point, VenueGeometry
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import select

from .event_models import InstallationCheck, LayoutRevision, geometry_for_revision
from .furniture_stock import count_stock


class CheckTarget(BaseModel):
    kind: Literal["aisle", "dimension", "stock"]
    key: str
    label: str
    unit: Literal["mm", "count"]
    planned: int
    minimum: int | None = None
    section: tuple[Point, Point] | None = None
    object_ids: list[str] = Field(default_factory=list, exclude_if=lambda value: not value)


Nonnegative = Annotated[int, Field(ge=0, le=2_147_483_647, strict=True)]


class FieldReading(BaseModel):
    submission_id: uuid.UUID
    kind: Literal["aisle", "dimension", "stock"]
    key: str = Field(min_length=1, pattern=r"^[^\x00]+$")
    planned: Nonnegative
    actual: Nonnegative
    tolerance: Nonnegative
    measured_by: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80, pattern=r"^[^\x00-\x1f]+$")]
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500, pattern=r"^[^\x00]*$")] = ""


class CheckReceipt(BaseModel):
    reading: FieldReading
    target: CheckTarget
    recorded_at: datetime
    difference: int
    within_tolerance: bool
    meets_minimum: bool | None = None


class InstallationLog(BaseModel):
    targets: list[CheckTarget]
    records: list[CheckReceipt]


def millimeters(meters: float) -> int:
    return int((Decimal(str(meters)) * 1000).to_integral_value(rounding=ROUND_HALF_UP))


def targets(db, revision, catalog_file: Path):
    doc = LayoutDoc.model_validate(revision.doc)
    layout = revision.layout
    geometry = VenueGeometry.model_validate(geometry_for_revision(db, layout, revision.number)).on_floor(doc.floor_id)
    report = validate_layout(geometry, doc, require_portals=layout.event_id is not None)
    path_names = {p.id: p.label for p in doc.aisle_paths}
    dim_names = {d.id: d.label for d in doc.dimensions}
    result = [CheckTarget(kind="aisle", key=m.id, label=path_names[m.id], unit="mm", planned=millimeters(m.width_m),
                          minimum=millimeters(doc.min_aisle_m),
                          section=(m.left, m.right) if m.left and m.right else None)
              for m in report.aisle_paths if m.width_m is not None and m.status == "measured"]
    result.extend(CheckTarget(kind="dimension", key=m.id, label=dim_names[m.id], unit="mm", planned=millimeters(m.distance_m),
                              section=(m.start, m.end) if m.start and m.end else None)
                  for m in report.dimensions if m.distance_m is not None)
    members = {}
    stock = count_stock(db, [doc], members=members)
    labels = {}
    if any(not s.revision and s.model_key.startswith("preset:") for s in stock) and catalog_file.is_file():
        try:
            entries = json.loads(catalog_file.read_text(encoding="utf-8"))["entries"]
        except (OSError, ValueError, KeyError) as error:
            raise HTTPException(503, "집기 이름을 불러올 수 없습니다. 배포 카탈로그를 확인하세요") from error
        labels = {"preset:" + preset: entry["label"] for entry in entries if entry.get("label")
                  for preset in entry.get("presets", [])}
    result.extend(CheckTarget(kind="stock", key=s.model_key, label=s.label if s.revision else labels.get(s.model_key, s.label),
                              unit="count", planned=s.required, object_ids=members[s.model_key]) for s in stock)
    return result


def receipt(record: InstallationCheck) -> CheckReceipt:
    reading = FieldReading.model_validate(record.reading)
    difference = reading.actual - record.target["planned"]
    minimum = record.target.get("minimum")
    return CheckReceipt(reading=reading, target=record.target, recorded_at=record.recorded_at.astimezone(UTC),
                        difference=difference, within_tolerance=abs(difference) <= reading.tolerance,
                        meets_minimum=reading.actual >= minimum if minimum is not None else None)


def register(app: FastAPI, db_dependency, catalog_dir: Path):
    path = "/v1/layouts/{layout_id}/revisions/{number}/installation-checks"
    catalog_file = catalog_dir / "catalog.json"

    def find_revision(db, layout_id, number, lock=False):
        if not db.info.get("workspace_id"):
            raise HTTPException(401, "팀 워크스페이스에 로그인하세요")
        query = select(LayoutRevision).where(LayoutRevision.layout_id == layout_id, LayoutRevision.number == number)
        revision = db.scalar(query.with_for_update() if lock else query)
        if revision is None:
            raise HTTPException(404, "측정할 배치 버전을 찾을 수 없습니다")
        return revision

    @app.get(path)
    def installation_log(layout_id: uuid.UUID, number: int, response: Response, db: db_dependency) -> InstallationLog:
        revision = find_revision(db, layout_id, number)
        response.headers["Cache-Control"] = "private, no-store"
        records = db.scalars(select(InstallationCheck).where(InstallationCheck.revision_id == revision.id)
                             .order_by(InstallationCheck.recorded_at.desc(), InstallationCheck.submission_id))
        return InstallationLog(targets=targets(db, revision, catalog_file), records=[receipt(row) for row in records])

    @app.post(path)
    def record_installation(layout_id: uuid.UUID, number: int, body: FieldReading, db: db_dependency) -> CheckReceipt:
        revision = find_revision(db, layout_id, number, lock=True)
        previous = db.get(InstallationCheck, (revision.id, body.submission_id))
        reading = body.model_dump(mode="json")
        if previous:
            if previous.reading != reading:
                raise HTTPException(409, "같은 접수 번호로 다른 측정값이 저장되었습니다")
            return receipt(previous)
        target = next((t for t in targets(db, revision, catalog_file) if (t.kind, t.key) == (body.kind, body.key)), None)
        if target is None:
            raise HTTPException(422, "이 배치 버전에서 계산할 수 있는 측정 항목을 선택하세요")
        if target.planned != body.planned:
            raise HTTPException(409, "도면의 기준값을 다시 확인한 뒤 저장하세요")
        row = InstallationCheck(revision_id=revision.id, submission_id=body.submission_id, recorded_at=datetime.now(UTC),
                                target=target.model_dump(mode="json"), reading=reading)
        db.add(row)
        db.commit()
        return receipt(row)
