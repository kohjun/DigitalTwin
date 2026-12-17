"""Project-scoped layout views and relative edits for external tools."""

from uuid import UUID

from edt_domain.commands import Command, MoveObject, RotateObject, UpdateObject, can_customize
from edt_domain.layout_report import LayoutReport, validate_layout
from edt_domain.schema import (
    FurnitureDesign,
    LayoutDoc,
    LayoutObject,
    PolygonFootprint,
    RectFootprint,
    VenueGeometry,
)
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from .event_models import Layout, LayoutRevision
from .events import Actor, CommandBatch, apply_layout_batch, head
from .models import VenueVersion


class Change(BaseModel):
    """Relative floor coordinates, with the same limits as the place editor."""

    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)

    object_id: str = Field(min_length=1, max_length=100)
    dx_m: float = Field(default=0, ge=-80, le=80)
    dy_m: float = Field(default=0, ge=-80, le=80)
    rotation_deg: float = Field(default=0, ge=-360, le=360)
    furniture_design: FurnitureDesign | None = None

    @model_validator(mode="after")
    def check_delta(self):
        if self.furniture_design is not None and not self.furniture_design.model_dump(exclude_none=True):
            raise ValueError("변경할 디자인, 색상 또는 재질을 지정하세요")
        if not (self.dx_m or self.dy_m or self.rotation_deg % 360 or self.furniture_design):
            raise ValueError("이동 거리, 회전 각도 또는 가구 디자인을 지정하세요")
        return self


def _summary(layout: Layout, venue_revision: int, floor_id: str, object_count: int, seat_count: int) -> dict:
    return {
        "layout_id": str(layout.id), "name": layout.name, "revision": layout.head_number,
        "venue_version_id": str(layout.venue_version_id), "venue_revision": venue_revision,
        "floor_id": floor_id, "object_count": object_count, "seat_count": seat_count,
    }


def list_layouts(db: Session, venue_id: UUID) -> list[dict]:
    rows = db.execute(
        select(Layout, VenueVersion.revision, VenueVersion.geometry["floors"][0]["id"].as_string(),
               LayoutRevision.doc["floor_id"].as_string(), LayoutRevision.doc["objects"])
        .join(Layout.venue_version).join(Layout.revisions)
        .where(VenueVersion.venue_id == venue_id, LayoutRevision.number == Layout.head_number)
        .order_by(Layout.created_at, Layout.id)
    )
    return [_summary(layout, rev, floor_id or default_floor, len(objects or []),
                     sum(item.get("seat_count") or 0 for item in objects or []))
            for layout, rev, default_floor, floor_id, objects in rows]


def _read(db: Session, venue_id: UUID, layout_id: UUID, base_revision: int, *, lock: bool = False):
    # Lock geometry before layout, as in the project editor. Never resolve another project's layout.
    scope = (VenueVersion.venue_id == venue_id, Layout.id == layout_id)
    if lock:
        db.scalar(select(VenueVersion.id).join(Layout, Layout.venue_version_id == VenueVersion.id)
                  .where(*scope).with_for_update(of=VenueVersion))
    query = select(Layout).join(Layout.venue_version).where(*scope)
    layout = db.scalar(query.with_for_update(of=Layout) if lock else query)
    if layout is None:
        raise HTTPException(404, "이 프로젝트에서 배치를 찾을 수 없습니다")
    doc = LayoutDoc.model_validate(head(db, layout).doc)
    if layout.head_number != base_revision:
        previous = db.scalar(select(LayoutRevision.doc).where(
            LayoutRevision.layout_id == layout.id, LayoutRevision.number == base_revision))
        summary = ""
        if previous:
            old = {o.id: _object(o) for o in LayoutDoc.model_validate(previous).objects}
            new = {o.id: _object(o) for o in doc.objects}
            changed = sum(old[k] != new[k] for k in old.keys() & new.keys())
            summary = (f" 물품 추가 {len(new.keys() - old.keys())}개, "
                       f"삭제 {len(old.keys() - new.keys())}개, 변경 {changed}개.")
        raise HTTPException(409, f"배치의 현재 버전은 r{layout.head_number}입니다.{summary} "
                                 "최신 버전에서 다시 제안하세요.")
    return layout, doc


def _position(item: LayoutObject, *, include_design: bool = True) -> dict:
    fp = item.footprint
    return {
        "center": None if isinstance(fp, PolygonFootprint) else list(fp.center),
        "rotation_deg": fp.rotation_deg if isinstance(fp, RectFootprint) else None,
        **({"furniture_design": item.furniture_design.model_dump()} if include_design and item.furniture_design else {}),
    }


def _object(item: LayoutObject) -> dict:
    # In particular, omit video URLs, model references, service details and staff assignments.
    fp = item.footprint
    result = {
        "id": item.id, "type": item.type, "label": item.label, "shape": fp.shape,
        "seat_count": item.seat_count or 0, "height_m": item.height_m, **_position(item),
        "can_customize": can_customize(item),
    }
    if isinstance(fp, RectFootprint):
        result["size"] = list(fp.size)
    elif not isinstance(fp, PolygonFootprint):
        result["radius_m"] = fp.radius_m
    return result


def _report(report: LayoutReport) -> dict:
    summary = report.model_dump(mode="json", include={"blocked", "issues", "walkable_area_m2", "route_widths"})
    summary["reachable_seats"] = report.seat_access.reachable if report.seat_access else None
    return summary


def _overview(layout: Layout, doc: LayoutDoc) -> dict:
    version = layout.venue_version
    floor_id = doc.floor_id or version.geometry["floors"][0]["id"]
    return _summary(layout, version.revision, floor_id, len(doc.objects), sum(o.seat_count or 0 for o in doc.objects))


def inspect_layout(db: Session, venue_id: UUID, layout_id: UUID, base_revision: int) -> dict:
    layout, doc = _read(db, venue_id, layout_id, base_revision)
    geometry = VenueGeometry.model_validate(layout.venue_version.geometry).on_floor(doc.floor_id)
    report = validate_layout(geometry, doc, require_portals=layout.event_id is not None)
    points = [p for space in geometry.floors[0].spaces for p in space.boundary]
    bounds = None
    if points:
        xs, ys = zip(*points, strict=True)
        bounds = [min(xs), min(ys), max(xs), max(ys)]
    return {
        **_overview(layout, doc), "bounds_m": bounds, "min_aisle_m": doc.min_aisle_m,
        "objects": [_object(item) for item in doc.objects], "report": _report(report),
    }


def _commands(items: dict[str, LayoutObject], changes: list[Change]) -> list[Command]:
    if not changes or len(changes) != len({c.object_id for c in changes}):
        raise HTTPException(422, "각 가구의 이동과 회전, 디자인을 한 번에 지정하세요")
    commands: list[Command] = []
    for change in changes:
        key = change.object_id
        item = items.get(key)
        if item is None:
            raise HTTPException(422, "선택한 배치에 없는 가구입니다")
        fp = item.footprint
        if isinstance(fp, PolygonFootprint):
            raise HTTPException(422, "다각형은 이동하거나 회전할 수 없습니다")
        if change.furniture_design:
            if not can_customize(item):
                raise HTTPException(422, "기본 가구의 디자인만 변경할 수 있습니다")
            commands.append(UpdateObject(op="update_object", id=key, furniture_design=change.furniture_design))
        if change.dx_m or change.dy_m:
            x, y = fp.center
            commands.append(MoveObject(op="move_object", id=key, center=(x + change.dx_m, y + change.dy_m)))
        if change.rotation_deg:
            if not isinstance(fp, RectFootprint):
                raise HTTPException(422, "직사각형 가구만 회전할 수 있습니다")
            commands.append(RotateObject(op="rotate_object", id=key, rotation_deg=fp.rotation_deg + change.rotation_deg))
    return commands


def preview_layout(db: Session, venue_id: UUID, layout_id: UUID, base_revision: int,
                   changes: list[Change], *, lock: bool = False) -> dict:
    layout, doc = _read(db, venue_id, layout_id, base_revision, lock=lock)
    before = {o.id: o for o in doc.objects}
    batch = CommandBatch(base_revision=base_revision, dry_run=True, commands=_commands(before, changes))
    result = apply_layout_batch(db, layout, batch, current=doc)
    after = {o.id: o for o in result.doc.objects}
    if not any(before[c.object_id] != after[c.object_id] for c in changes):
        raise HTTPException(422, "현재 디자인과 배치가 같습니다. 변경할 값을 지정하세요.")
    return {
        **_overview(layout, doc), "report": _report(result.report),
        "changes": [
            {"object_id": c.object_id, "label": before[c.object_id].label,
             "before": _position(before[c.object_id], include_design=c.furniture_design is not None),
             "after": _position(after[c.object_id], include_design=c.furniture_design is not None)}
            for c in changes
        ],
    }


def commit_layout(db: Session, venue_id: UUID, layout_id: UUID, base_revision: int,
                  changes: list[Change], *, actor: Actor | None = None) -> int:
    """Called only by the approving editor. The proposal receipt shares this transaction."""
    layout, doc = _read(db, venue_id, layout_id, base_revision, lock=True)
    batch = CommandBatch(
        base_revision=base_revision, actor=actor or Actor(kind="agent", id="external"),
        commands=_commands({o.id: o for o in doc.objects}, changes),
    )
    result = apply_layout_batch(db, layout, batch, current=doc, require_clear=True)
    db.flush()
    return result.revision
