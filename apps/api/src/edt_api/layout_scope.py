"""Resolve the exact layout revisions and floor plans selected for an installation."""

import uuid
from dataclasses import dataclass

from edt_domain.schema import Floor, LayoutDoc, VenueGeometry, VerticalLink
from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .event_models import Layout, LayoutRevision, geometry_for_revision


class LayoutPin(BaseModel):
    layout_id: uuid.UUID
    revision: int = Field(ge=0)


class FloorChoice(LayoutPin):
    floor_id: str
    floor_name: str
    layout_name: str


@dataclass
class SelectedFloor:
    layout: Layout
    number: int
    doc: LayoutDoc
    geometry: VenueGeometry
    floor: Floor

    def choice(self) -> FloorChoice:
        return FloorChoice(layout_id=self.layout.id, revision=self.number, floor_id=self.floor.id,
                           floor_name=self.floor.name, layout_name=self.layout.name)


def preview_pins(values: list[str]) -> list[LayoutPin]:
    try:
        return [LayoutPin(layout_id=key, revision=rev) for key, rev in (value.split(":") for value in values)]
    except ValueError as error:
        raise HTTPException(422, "선택한 배치와 리비전을 확인하세요") from error


def read_floor(db: Session, layout: Layout, number: int) -> SelectedFloor:
    revision = db.scalar(select(LayoutRevision).where(LayoutRevision.layout_id == layout.id, LayoutRevision.number == number))
    if revision is None:
        raise HTTPException(404, "배치 리비전을 찾을 수 없습니다")
    geometry = VenueGeometry.model_validate(geometry_for_revision(db, layout, number))
    doc = LayoutDoc.model_validate(revision.doc)
    return SelectedFloor(layout, number, doc, geometry, geometry.on_floor(doc.floor_id).floors[0])


def compatible_layout(layout: Layout):
    return (Layout.venue_version_id == layout.venue_version_id,
            Layout.event_id.is_(None) | (Layout.event_id == layout.event_id))


def read_scope(db: Session, base: SelectedFloor, additional: list[LayoutPin]) -> list[SelectedFloor]:
    selected = [base]
    for pin in additional:
        other = db.scalar(select(Layout).where(Layout.id == pin.layout_id, *compatible_layout(base.layout)))
        if other is None:
            raise HTTPException(404, "이 공간에서 선택한 배치를 찾을 수 없습니다")
        selected.append(read_floor(db, other, pin.revision))
    return selected


def floor_options(db: Session, base: SelectedFloor, floor_ids: set[str]) -> list[FloorChoice]:
    names = {floor.id: floor.name for floor in base.geometry.floors if floor.id in floor_ids and floor.id != base.floor.id}
    if not names:
        return []
    candidates = db.execute(select(Layout.id, Layout.name, Layout.head_number, LayoutRevision.doc["floor_id"].as_string())
        .join(LayoutRevision, (LayoutRevision.layout_id == Layout.id) & (LayoutRevision.number == Layout.head_number))
        .where(*compatible_layout(base.layout)).order_by(Layout.event_id.is_(None), Layout.created_at, Layout.id))
    return [FloorChoice(layout_id=key, layout_name=name, revision=rev, floor_name=names[fid], floor_id=fid)
            for key, name, rev, raw_floor in candidates if (fid := raw_floor or base.geometry.floors[0].id) in names]


def connected_floors(start: str, links: list[VerticalLink]) -> set[str]:
    neighbors: dict[str, set[str]] = {}
    for link in links:
        neighbors.setdefault(link.from_floor, set()).add(link.to_floor)
        neighbors.setdefault(link.to_floor, set()).add(link.from_floor)
    seen, pending = {start}, [start]
    while pending:
        for key in neighbors.get(pending.pop(), set()) - seen:
            seen.add(key)
            pending.append(key)
    return seen


def connected_options(db: Session, base: SelectedFloor) -> list[FloorChoice]:
    links = [link for link in base.geometry.vertical_links if link.from_pos is not None]
    return floor_options(db, base, connected_floors(base.floor.id, links))


def building_geometry(selected: list[SelectedFloor]) -> VenueGeometry:
    plans = {row.floor.id: row for row in selected}
    if len(plans) != len(selected):
        raise HTTPException(422, "같은 층에서는 한 배치안만 선택하세요")
    links = []
    for row in selected:
        for link in row.geometry.vertical_links:
            if link.from_pos is None or link.from_floor != row.floor.id or link.to_floor not in plans:
                continue
            if link in plans[link.to_floor].geometry.vertical_links:
                links.append(link)
    if connected_floors(selected[0].floor.id, links) != set(plans):
        raise HTTPException(422, "선택한 리비전 사이를 걸을 수 없습니다. 같은 통로를 사용하는 리비전과 중간 층을 선택하세요")
    return selected[0].geometry.model_copy(update={"floors": [r.floor for r in selected], "vertical_links": links})
