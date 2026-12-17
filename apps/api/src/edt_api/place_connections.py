"""Private upper-floor snapshots for the interactive walkthrough of one layout."""

import base64
import math
import uuid
from typing import Annotated, Literal

from edt_domain.layout_report import validate_layout
from edt_domain.mesh import build_glb
from edt_domain.schema import Floor, LayoutDoc
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .place_reconstruction import Reconstructions, Snapshot
from .places import PlacePreview, PlaceSketch

_Coordinate = Annotated[float, Field(strict=True, ge=-10000, le=10000)]
_Point = tuple[_Coordinate, _Coordinate]
_LINE = r"^[^\x00-\x1f\x7f]+$"


class YardItem(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    id: str = Field(min_length=1, max_length=100, pattern=r"^yard-[a-zA-Z0-9-]+$")
    kind: Literal["chair", "table", "sofa", "bench", "plant"]
    center: _Point
    angle: float = Field(strict=True, ge=-360, le=360)


class ConnectedYard(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    door: str = Field(min_length=1, max_length=100, pattern=_LINE)
    depth: float = Field(strict=True, ge=1.2, le=40)
    width: float = Field(strict=True, ge=1.2, le=40)
    kind: Literal["yard", "parking", "terrace", "roof"] | None = Field(default=None, exclude_if=lambda v: v is None)
    items: list[YardItem] = Field(default_factory=list, max_length=150, exclude_if=lambda v: not v)


class ConnectedLevel(BaseModel):
    """Landing anchors use each floor's own plan coordinates, in metres."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    name: str = Field(min_length=1, max_length=100, pattern=_LINE)
    sketch: PlaceSketch
    rise: float = Field(strict=True, ge=2, le=12)
    bottom: _Point
    top: _Point
    axis: _Point
    run: float = Field(strict=True, ge=1.2, le=15)
    width: float = Field(strict=True, ge=.8, le=3)
    kind: Literal["straight", "turn", "switchback", "spiral", "lift", "ramp"] | None = Field(
        default=None, exclude_if=lambda v: v is None)
    yard: ConnectedYard | None = Field(default=None, exclude_if=lambda v: v is None)

    @field_validator("axis")
    @classmethod
    def unit_vector(cls, value: _Point) -> _Point:
        if not math.isclose(math.hypot(*value), 1, abs_tol=1e-6):
            raise ValueError("계단 방향은 길이가 1인 벡터로 지정하세요.")
        return value


class ConnectedLevelView(ConnectedLevel):
    floor: Floor
    doc: LayoutDoc
    preview: PlacePreview | None = Field(default=None, exclude_if=lambda v: v is None)


class ConnectedPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    levels: list[ConnectedLevel] = Field(max_length=7)
    yard: ConnectedYard | None = None


class ConnectedPlanView(BaseModel):
    levels: list[ConnectedLevelView]
    yard: ConnectedYard | None = None


def store_connections(plan: ConnectedPlan, base: Snapshot, resolve, workspace_id: uuid.UUID | None) -> dict:
    def check_yard(yard: ConnectedYard | None, snapshot: Snapshot):
        if not yard:
            return
        door = next((d for d in snapshot.geometry.floors[0].openings if d.id == yard.door), None)
        state = next((d for d in snapshot.doc.door_states if d.opening_id == yard.door), None)
        if not (door and door.kind == "door" and door.connects_to == "outside" and door.allows_passage(state)):
            raise HTTPException(422, "야외로 이동할 수 있는 출입문을 선택하세요.")
        ids = {o.id for o in snapshot.doc.objects}
        for item in yard.items:
            x, y = item.center
            if not (0 <= x <= yard.width and 0 <= y <= yard.depth) or item.id in ids:
                raise HTTPException(422, "야외 가구의 위치와 식별자를 확인해 주세요.")
            ids.add(item.id)

    check_yard(plan.yard, base)

    # Resolve only the submitted handles in the active workspace. Never trust
    # client-supplied geometry or persist temporary handles, media, or GLBs.
    levels = []
    for level in plan.levels:
        snapshot = level.sketch.snapshot(resolve(level.sketch, workspace_id))
        check_yard(level.yard, snapshot)
        snapshot.doc = snapshot.doc.without_video_links()
        levels.append({**level.model_dump(mode="json", exclude={"sketch"}),
                       "snapshot": snapshot.model_dump(mode="json")})
    return {"levels": levels, "yard": plan.yard.model_dump(mode="json") if plan.yard else None}


def whitebox_url(snapshot: Snapshot) -> str:
    return "data:model/gltf-binary;base64," + base64.b64encode(build_glb(snapshot.geometry)).decode()


def read_connections(data: dict, store: Reconstructions, workspace_id: uuid.UUID | None, *,
                     with_previews: bool = False, preview_urls: list[str] | None = None) -> ConnectedPlanView:
    levels = []
    for index, saved in enumerate(data["levels"]):
        settings = dict(saved)
        snapshot = Snapshot.model_validate(settings.pop("snapshot"))
        handle = store._remember(snapshot, workspace_id=workspace_id)
        sketch = PlaceSketch(place=snapshot.place, reconstruction_id=handle,
                             omitted_decor=snapshot.evidence.omitted_decor)
        level = ConnectedLevelView(**settings, sketch=sketch, floor=snapshot.geometry.floors[0], doc=snapshot.doc)
        # Final selections and issued editions need all floor images and
        # evidence even when the editor never visited the upper floors.
        if with_previews:
            level.preview = PlacePreview(
                place=snapshot.place, reconstruction_id=handle, evidence=snapshot.evidence,
                floor=level.floor, doc=level.doc, report=validate_layout(snapshot.geometry, snapshot.doc),
                glb_url=preview_urls[index] if preview_urls is not None else whitebox_url(snapshot),
            )
        levels.append(level)
    return ConnectedPlanView(levels=levels, yard=data.get("yard"))
