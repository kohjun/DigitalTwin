"""Measured adjustments visitors can try on the public, authored plans."""

from dataclasses import dataclass
from typing import Literal

from edt_domain.commands import MoveObject, ResizeObject, apply_commands
from edt_domain.layout_report import LayoutReport
from edt_domain.schema import ClearanceDimension, Floor, LayoutDoc, VenueGeometry
from fastapi import HTTPException
from pydantic import BaseModel


Adjustment = Literal["width", "east", "west", "north"]


class TrialControl(BaseModel):
    label: str
    minimum_cm: int = 0
    maximum_cm: int
    step_cm: int
    initial_cm: int = 0
    object_ids: list[str]
    metric: Literal["aisle", "distance", "visible"]
    metric_label: str
    measurement_id: str | None = None


@dataclass(frozen=True)
class TrialPreset:
    control: TrialControl
    adjustment: Adjustment
    dimension: ClearanceDimension | None = None


PRESETS = {
    "hotel-banquet": TrialPreset(
        TrialControl(label="두 번째 원탁과 의자의 오른쪽 이동 거리", maximum_cm=60, step_cm=10,
                     object_ids=["round_2", *(f"seat_2_{n}" for n in range(1, 7))], metric="aisle",
                     metric_label="중앙 서비스 통로 최소 폭", measurement_id="service_aisle"), "east"),
    "two-room-home": TrialPreset(
        TrialControl(label="식탁 가로 길이", minimum_cm=105, maximum_cm=225, step_cm=10, initial_cm=135,
                     object_ids=["dining"], metric="distance", metric_label="식탁에서 가장 가까운 거실 벽까지",
                     measurement_id="dining_wall"), "width",
        ClearanceDimension(id="dining_wall", label="식탁과 거실 벽 사이", object_id="dining", target_kind="boundary", target_id="living")),
    "practice-gym": TrialPreset(
        TrialControl(label="점수판의 북쪽 이동 거리", maximum_cm=200, step_cm=20,
                     object_ids=["scoreboard"], metric="visible", metric_label="코트 중앙이 보이는 관람 지점"), "north"),
    "garden-market": TrialPreset(
        TrialControl(label="가운데 가판대의 왼쪽 이동 거리", maximum_cm=160, step_cm=20, object_ids=["stall_1"],
                     metric="distance", metric_label="왼쪽과 가운데 가판대 사이", measurement_id="stall_gap"), "west",
        ClearanceDimension(id="stall_gap", label="왼쪽과 가운데 가판대 사이", object_id="stall_0",
                           target_kind="object", target_id="stall_1")),
}


class ExampleTrial(BaseModel):
    name: str
    adjustment: Adjustment
    floor: Floor
    layout: LayoutDoc
    report: LayoutReport
    control: TrialControl
    value_cm: int
    reading: float | None
    initial_reading: float | None


def checked_value(slug: str, value: int | None) -> int:
    preset = PRESETS.get(slug)
    if preset is None:
        raise HTTPException(404, "이 공간에는 배치 체험이 없습니다.")
    control = preset.control
    if value is None:
        return control.initial_cm
    if not control.minimum_cm <= value <= control.maximum_cm or (value - control.minimum_cm) % control.step_cm:
        raise HTTPException(422, f"{control.minimum_cm}~{control.maximum_cm} cm 사이에서 {control.step_cm} cm 단위로 선택하세요.")
    return value


def adjusted_layout(slug: str, value_cm: int, geometry: VenueGeometry, doc: LayoutDoc) -> LayoutDoc:
    distance = checked_value(slug, value_cm) / 100
    preset = PRESETS[slug]
    objects = {o.id: o for o in doc.objects}
    commands = []
    for key in preset.control.object_ids:
        fp = objects[key].footprint
        if preset.adjustment == "width":
            commands.append(ResizeObject(op="resize_object", id=key, size=(distance, fp.size[1])))
        else:
            dx, dy = {"east": (distance, 0), "west": (-distance, 0), "north": (0, distance)}[preset.adjustment]
            x, y = fp.center
            commands.append(MoveObject(op="move_object", id=key, center=(x + dx, y + dy)))
    layout = apply_commands(doc, commands, venue=geometry)
    if preset.dimension:
        return layout.model_copy(update={"dimensions": [*layout.dimensions, preset.dimension]})
    return layout


def reading(control: TrialControl, report: LayoutReport) -> float | None:
    if control.metric == "visible":
        if any(s.status == "unassessed" for s in report.sightlines):
            return None
        return sum(s.status == "clear" for s in report.sightlines)
    if control.metric == "aisle":
        return next((p.width_m for p in report.aisle_paths if p.id == control.measurement_id), None)
    return next((d.distance_m for d in report.dimensions if d.id == control.measurement_id), None)
