"""Bounded, explicitly typed print payloads and privacy-safe client previews."""

import base64
import math
from io import BytesIO
from typing import Annotated, Literal

from edt_domain.commands import can_customize
from edt_domain.schema import Floor, LayoutDoc
from fastapi import HTTPException
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field

from .collection_documents import snapshot as public_snapshot
from .place_connections import ConnectedYard
from .place_reconstruction import Snapshot

Label = Annotated[str, Field(max_length=300, pattern=r"^[^\x00-\x1f\x7f]*$")]
_CONFLICT = "사양서와 저장한 최종안이 다릅니다. 프로젝트를 다시 열고 확인하세요."


class _Spec(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class EditionItem(_Spec):
    id: Label
    name: Label
    style: Label
    material: Label
    color: Label
    size: Label
    x: float
    y: float
    rotation: float
    quantity: Literal[1]


class EditionRoom(_Spec):
    id: Label
    name: Label
    style: Label
    floor: Label
    wall: Label
    ceiling: Label
    brightness: int | None
    temperature: int | None
    items: list[EditionItem] = Field(max_length=5000)


class EditionFloor(_Spec):
    name: Label
    rooms: list[EditionRoom] = Field(min_length=1, max_length=500)


class EditionReport(_Spec):
    title: str = Field(min_length=1, max_length=100, pattern=r"^[^\x00-\x1f\x7f]+$")
    note: str = Field(max_length=1200, pattern=r"^[^\x00]*$")
    images: list[str] = Field(min_length=1, max_length=8)
    floors: list[EditionFloor] = Field(min_length=1, max_length=8)
    estimated: bool


class CustomerScene(_Spec):
    floor: Floor
    doc: LayoutDoc
    yard: ConnectedYard | None


def _image(value: str):
    if not value:  # Missing views remain explicitly blank on every subsequent export.
        return
    prefix = "data:image/jpeg;base64,"
    if not value.startswith(prefix) or len(value) > 3_000_000:
        raise HTTPException(422, "층별 이미지 형식과 크기를 확인하세요.")
    try:
        data = base64.b64decode(value[len(prefix):], validate=True)
        with Image.open(BytesIO(data), formats=("JPEG",)) as image:
            if (max(image.size) > 4096 or not data.endswith(b"\xff\xd9")
                    or any(k in image.info for k in ("exif", "xmp", "comment"))):
                raise ValueError
            image.load()
    except (ValueError, OSError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, "층별 미리보기 이미지를 다시 생성하세요.") from exc


def _floors(scene: dict):
    links = scene.get("connections") or {}
    yield Snapshot.model_validate(scene["snapshot"]), links.get("yard")
    for level in links.get("levels", []):
        yield Snapshot.model_validate(level["snapshot"]), level.get("yard")


def check_report(scene: dict, report: EditionReport):
    # Names, finishes and captions are presentation values from the renderer.
    # Bind every row to the server snapshot, not a client-provided 3D document.
    levels = list(_floors(scene))
    if len(report.images) != len(levels) or len(report.floors) != len(levels):
        raise HTTPException(409, _CONFLICT)
    for (snapshot, yard), floor, image in zip(levels, report.floors, report.images, strict=True):
        rooms = [s.id for s in snapshot.geometry.floors[0].spaces]
        if yard:
            rooms.append("walk-yard")
        if floor.rooms[-1].id == "":
            rooms.append("")
        rows = [item for room in floor.rooms for item in room.items]
        objects = {o.id: o for o in snapshot.doc.objects}
        keys = set(objects) | {i["id"] for i in (yard or {}).get("items", [])}
        if ([r.id for r in floor.rooms] != rooms or len(rows) != len(keys)
                or {item.id for item in rows} != keys):
            raise HTTPException(409, _CONFLICT)
        if not report.estimated and (snapshot.evidence.status != "applied"
                                     or not any(s.kind == "plan" for s in snapshot.evidence.sources)):
            raise HTTPException(409, _CONFLICT)
        for room in floor.rooms:
            design = snapshot.doc.room_interiors.get(room.id)
            if design and (room.brightness, room.temperature) != (design.brightness_pct, design.temperature_k):
                raise HTTPException(409, _CONFLICT)
        for item in rows:
            obj = objects.get(item.id)
            if not obj:
                continue  # Outdoor objects use the door-relative frame in the saved yard.
            if (can_customize(obj) and obj.furniture_design and obj.furniture_design.color
                    and obj.furniture_design.color.lower() != item.color.lower()):
                raise HTTPException(409, _CONFLICT)
            fp = obj.footprint
            if fp.shape == "polygon":
                xs, ys = zip(*fp.points, strict=True)
                x, y = (min(xs)+max(xs))/2, (min(ys)+max(ys))/2
                width, depth = max(xs)-min(xs), max(ys)-min(ys)
                angle = 0
            else:
                x, y = fp.center
                width, depth = fp.size if fp.shape == "rect" else (2*fp.radius_m, 2*fp.radius_m)
                angle = fp.rotation_deg if fp.shape == "rect" else 0
            size = " × ".join(str(math.floor(v*1000 + .5)) for v in (width, depth, obj.height_m)) + " mm"
            if size != item.size or max(abs(item.x-x), abs(item.y-y), abs(item.rotation-angle)) > 1e-6:
                raise HTTPException(409, _CONFLICT)
        _image(image)


def customer_preview(scene: dict, report: EditionReport) -> list[CustomerScene]:
    # Remap all identifiers, including yard attachments. Never expose a
    # conversation choice, original evidence, project names, handles or assets.
    result = []
    for (snapshot, yard), floor in zip(_floors(scene), report.floors, strict=True):
        geometry, doc, lookup = public_snapshot(snapshot.geometry, snapshot.doc)
        clean = geometry.floors[0]
        source = snapshot.geometry.floors[0]
        rooms = {r.id: s.id for r, s in zip(source.spaces, clean.spaces, strict=True)}
        items = {original: public for public, original in lookup.items()}
        outdoor = None
        if yard:
            doors = {d.id: s.id for d, s in zip(source.openings, clean.openings, strict=True)}
            outside = []
            for i, item in enumerate(yard.get("items", []), 1):
                items[item["id"]] = f"yard-{i}"
                outside.append({**item, "id": f"yard-{i}"})
            if yard["door"] not in doors:
                raise HTTPException(409, _CONFLICT)
            outdoor = ConnectedYard.model_validate({**yard, "door": doors[yard["door"]], "items": outside})
        for room in floor.rooms:
            room.id = rooms.get(room.id, "walk-yard" if room.id else "")
            for item in room.items:
                item.id = items[item.id]
        result.append(CustomerScene(floor=clean, doc=doc, yard=outdoor))
    return result
