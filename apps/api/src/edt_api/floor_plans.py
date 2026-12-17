"""Project one storey for the editor, keeping measurements and underlays with its plan."""

from urllib.parse import quote

from edt_domain.quality import EditorState, MeasurementInput
from edt_domain.schema import Floor, VenueGeometry
from fastapi import HTTPException
from pydantic import BaseModel, Field, FiniteFloat

from .models import Measurement, VenueVersion


class FloorBrief(BaseModel):
    id: str
    name: str
    elevation_m: float


class FloorCreate(BaseModel):
    revision: int = Field(ge=0)
    name: str = Field(min_length=1, max_length=80)
    elevation_m: FiniteFloat


def floor_geometry(geometry: VenueGeometry, floor_id: str | None) -> VenueGeometry:
    try:
        return geometry.on_floor(floor_id)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


def replace_floor(geometry: VenueGeometry, floor: Floor) -> VenueGeometry:
    return geometry.model_copy(update={"floors": [floor if current.id == floor.id else current for current in geometry.floors]})


def editor_state(version: VenueVersion, floor: Floor) -> EditorState:
    stored = dict(version.editor)
    drawings = stored.pop("floor_drawings", {})
    return EditorState.model_validate(stored if floor.id == version.geometry["floors"][0]["id"] else drawings.get(floor.id, {}))


def set_editor_state(version: VenueVersion, floor: Floor, editor: EditorState) -> None:
    stored = dict(version.editor)
    drawings = dict(stored.pop("floor_drawings", {}))
    if floor.id == version.geometry["floors"][0]["id"]:
        stored = editor.model_dump(mode="json")
    else:
        drawings[floor.id] = editor.model_dump(mode="json")
    if drawings:
        stored["floor_drawings"] = drawings
    version.editor = stored


def measured_rows(version: VenueVersion, floor: Floor):
    primary = version.geometry["floors"][0]["id"]
    prefix = "" if floor.id == primary else f"floor/{quote(floor.id, safe='')}/"
    for row in version.measurements:
        if (not prefix and not row.target_ref.startswith("floor/")) or (prefix and row.target_ref.startswith(prefix)):
            yield row, row.target_ref[len(prefix):]


def measurements(version: VenueVersion, floor: Floor) -> list[MeasurementInput]:
    return [MeasurementInput(target_ref=ref, measured_m=row.measured_m, method=row.method) for row, ref in measured_rows(version, floor)]


def set_measurements(db, version: VenueVersion, floor: Floor, items: list[MeasurementInput]) -> None:
    prefix = "" if floor.id == version.geometry["floors"][0]["id"] else f"floor/{quote(floor.id, safe='')}/"
    refs = [prefix + item.target_ref for item in items]
    if len(set(refs)) != len(refs) or any(item.target_ref.startswith("floor/") for item in items):
        raise HTTPException(422, "같은 대상의 실측값이 중복되거나 참조가 잘못되었습니다")
    if any(len(ref) > 200 for ref in refs):
        raise HTTPException(422, "실측 대상 이름이 너무 깁니다")
    for row, _ in list(measured_rows(version, floor)):
        version.measurements.remove(row)
    db.flush()
    version.measurements.extend(Measurement(target_ref=ref, measured_m=item.measured_m, method=item.method)
                                for ref, item in zip(refs, items, strict=True))
