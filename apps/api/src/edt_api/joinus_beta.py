"""Private, operator-only Joinus drawing exchange. Nothing here is an HTTP route."""

import argparse
import hashlib
import re
import uuid
from pathlib import Path
from typing import Annotated, Literal

from edt_domain.compiler import compile_space
from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.quality import EditorState
from edt_domain.schema import LayoutDoc, LayoutObject, PolygonFootprint, RectFootprint, VenueGeometry
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from .event_models import Layout, LayoutRevision
from .joinus import bundle_furniture, bundle_geometry, occupied_floor
from .models import Venue, VenueVersion
from .workspaces import schema_name

_KINDS = {
    "chair": ("의자", "chair_row", "chair_wood"),
    "table": ("메인 테이블", "table", "table_party"),
    "round_table": ("원형 테이블", "table", "table_high_round"),
    "poker_table": ("포커 테이블", "table", "table_poker"),
    "billiard_table": ("당구대", "table", "table_billiard"),
    "arcade_machine": ("게임기", "booth", "arcade_machine"),
    "dart_board": ("다트 기기", "prop", None),
}
_Length = Annotated[float, Field(gt=0, le=30)]
_Coordinate = Annotated[float, Field(ge=-100, le=100)]
_MAX_BYTES = 512 * 1024


class _Item(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    id: str = Field(pattern=r"^prop_[a-z_]+(_[0-9]+)?$", max_length=64)
    center: tuple[_Coordinate, _Coordinate]
    size: tuple[_Length, _Length]
    angle: float = Field(ge=0, le=360)
    height: _Length

    def object(self) -> LayoutObject:
        name = self.id.removeprefix("prop_")
        kind = re.sub(r"_\d+$", "", name)
        if kind not in _KINDS:
            raise ValueError("조인어스 모델에 지원하지 않는 가구가 있습니다.")
        label, category, preset = _KINDS[kind]
        if kind == "chair" and self.id in {f"prop_chair_{i}" for i in range(11, 19)}:
            preset = "bar_stool"
        return LayoutObject(
            id=self.id, label=label + name[len(kind):].replace("_", " "), type=category,
            footprint=RectFootprint(shape="rect", center=self.center, size=self.size, rotation_deg=self.angle),
            height_m=self.height, model_preset=preset, seat_count=1 if kind == "chair" else None,
        )


class _Drawing(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    format: Literal["joinus-drawing-v1"]
    geometry: VenueGeometry
    furniture: list[_Item] = Field(min_length=1, max_length=300)

    def layouts(self):
        venue = self.geometry
        if len(venue.floors) != 1 or venue.inventory or venue.vertical_links:
            raise ValueError("조인어스 단일 층 도면만 등록할 수 있습니다.")
        floor = venue.floors[0]
        if floor.cad_reference or any(zone.survey for zone in floor.floor_zones):
            raise ValueError("외부 좌표계와 측량 원본은 등록할 수 없습니다.")
        if any(item.source not in {"drawing", "estimated"} for item in (
            *floor.spaces, *floor.openings, *floor.columns, *floor.fixed_objects, *floor.floor_zones,
            *floor.overhead_obstructions,
        )):
            raise ValueError("도면 또는 추정 자료만 가져오세요. 현장 실측은 별도로 확인해야 합니다.")
        if not compile_space(venue).ok:
            raise ValueError("조인어스 도면 구조와 연결 상태를 확인하세요.")
        items = {o.id: (*o.center, o.angle, o.size) for o in self.furniture}
        if len(items) != len(self.furniture):
            raise ValueError("가구 식별자가 중복되었습니다.")
        original = LayoutDoc(schema_version="1.0", objects=[o.object() for o in self.furniture])
        # Retain the native furniture unmodified above. For circulation only, clip to
        # usable floor and merge tucked-in chairs with tables as in the local studio.
        obstacles, notes = occupied_floor(venue, items, set())
        groups = []
        for polygon in obstacles:
            if polygon.is_empty:
                continue
            members = [o for o in original.objects if polygon.intersection(footprint_polygon(o.footprint)).area > 0]
            groups.append(LayoutObject(
                id=f"group_{len(groups) + 1}", label=f"가구 점유면 {len(groups) + 1}", type="prop",
                footprint=PolygonFootprint(shape="polygon", points=list(polygon.exterior.coords)[:-1]),
                height_m=max(o.height_m for o in members),
            ))
        routes = LayoutDoc(schema_version="1.0", objects=groups)
        if not groups or validate_layout(venue, routes, require_portals=False).blocked:
            raise ValueError("동선 검토용 가구 점유면을 확인하세요.")
        return original, routes, notes


def export_joinus(path: Path) -> None:
    """Read only the local derived plan, collision metadata and native model bounds."""
    geometry = bundle_geometry().model_copy(update={
        "origin_note": "조인어스 도면 기준(m) · 홀 연결부는 모델 추정 · 가구는 3D 모델 기준 · 현장 실측 전",
    })
    items, heights = bundle_furniture()
    drawing = _Drawing(format="joinus-drawing-v1", geometry=geometry, furniture=[
        _Item(id=key, center=(x, y), angle=angle, size=size, height=heights[key])
        for key, (x, y, angle, size) in items.items()
    ])
    original, routes, notes = drawing.layouts()
    data = drawing.model_dump_json(exclude_defaults=True).encode("utf-8")
    if len(data) > _MAX_BYTES:
        raise ValueError("조인어스 도면 데이터 용량을 확인하세요.")
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.read_bytes() != data:
            raise FileExistsError("기존 자료와 다릅니다. 새 경로를 지정하세요.")
    else:
        with path.open("xb") as out:
            out.write(data)
    print(f"현장 실측 전 초안 · 가구 {len(original.objects)}개 · 동선 점유면 {len(routes.objects)}개")
    for note in notes:
        print(f"동선 검토용 배치만 해당 · {note}")


def import_joinus(db: Session, storage, path: str | Path) -> uuid.UUID:
    """Insert a single draft in the caller's tenant transaction, without committing or uploading assets."""
    workspace_id = db.info.get("workspace_id")
    mapping = db.connection().get_execution_options().get("schema_translate_map") or {}
    if not isinstance(workspace_id, uuid.UUID) or mapping.get(None) != schema_name(workspace_id):
        raise ValueError("대상 워크스페이스와 전용 데이터베이스 세션을 확인하세요.")
    with Path(path).open("rb") as file:
        data = file.read(_MAX_BYTES + 1)
    if len(data) > _MAX_BYTES:
        raise ValueError("조인어스 도면 데이터가 너무 큽니다.")
    try:
        drawing = _Drawing.model_validate_json(data)
    except ValidationError:
        raise ValueError("조인어스 도면 파일 형식을 확인하세요.") from None
    digest = hashlib.sha256(drawing.model_dump_json().encode("utf-8")).hexdigest()
    venue_id = uuid.uuid5(workspace_id, "groundplan/private/joinus")
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": str(venue_id)})
    if db.get(Venue, venue_id) is not None:
        previous = db.scalar(select(LayoutRevision.actor).join(LayoutRevision.layout).join(Layout.venue_version).where(
            VenueVersion.venue_id == venue_id, VenueVersion.number == 1, LayoutRevision.number == 0,
            LayoutRevision.actor["joinus_draft"].as_string() == digest,
        ))
        if not previous:
            raise ValueError("이미 등록된 조인어스 도면과 다릅니다. 기존 자료를 덮어쓰지 않았습니다.")
        return venue_id

    original, routes, notes = drawing.layouts()
    venue = Venue(id=venue_id, name="조인어스 파티룸", venue_type="party_room")
    version = VenueVersion(
        venue=venue, number=1, status="draft", geometry=drawing.geometry.model_dump(mode="json"),
        editor=EditorState().model_dump(mode="json"),
    )
    # The project library opens the most recently saved layout first.
    for title, doc, exclusions, review in (
        ("동선 검토용 · 가구 묶음", routes, notes,
         "가구가 차지하는 면적을 합쳤습니다." + (" 도면 밖 의자 1개는 제외했습니다." if notes else "")),
        ("가구 원본 · 간격 검수 필요", original, [],
         "도면 밖 의자 1개와 가구 간격을 확인하세요." if notes else "가구 간격을 확인하세요."),
    ):
        layout = Layout(venue_version=version, name=title)
        layout.revisions.append(LayoutRevision(
            number=0, doc=doc.model_dump(mode="json"), commands=[],
            actor={"kind": "user", "joinus_draft": digest, "source": "model", "notes": exclusions, "model_review": review},
        ))
        db.add(layout)
        db.flush()
    return venue_id


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="조인어스 내부 검수용 도면과 가구 수치 내보내기")
    parser.add_argument("--output", type=Path, required=True)
    export_joinus(parser.parse_args().output)
