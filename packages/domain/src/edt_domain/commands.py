"""배치안 편집 명령. 사람의 드래그와 AI의 지시가 같은 경로로 적용됩니다 (docs/02-architecture.md 8절)."""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Annotated, Any, Literal

from pydantic import Field, TypeAdapter
from shapely.geometry import Polygon

from .geometry import footprint_polygon
from .schema import (
    BatchService,
    CircleFootprint,
    Doc,
    DoorState,
    FixedDist,
    LayoutDoc,
    LayoutObject,
    OpenService,
    Point,
    QueueSpec,
    RectFootprint,
    ServersService,
    Service,
    Size,
    Source,
    StaffAssignment,
    TimeWindow,
    TriangularDist,
    Zone,
)


class CommandError(ValueError):
    pass


class AddObject(Doc):
    op: Literal["add_object"]
    object: LayoutObject


class MoveObject(Doc):
    op: Literal["move_object"]
    id: str
    center: Point


class RotateObject(Doc):
    op: Literal["rotate_object"]
    id: str
    rotation_deg: float


class ResizeObject(Doc):
    op: Literal["resize_object"]
    id: str
    size: Size


class UpdateObject(Doc):
    op: Literal["update_object"]
    id: str
    label: str | None = None
    height_m: float | None = Field(default=None, gt=0)
    blocks_walking: bool | None = None
    # 관심 태그. 빈 목록이면 모두 지웁니다.
    tags: list[str] | None = None
    # 3D 모델 프리셋·색상·사용자 GLB 자산. 빈 문자열("")을 보내면 기본값(None)으로 되돌립니다.
    model_preset: str | None = None
    color: str | None = None
    model_asset_id: str | None = None


class DeleteObject(Doc):
    op: Literal["delete_object"]
    id: str


class UpdateService(Doc):
    op: Literal["update_service"]
    id: str
    patch: dict[str, Any]


class SetQueuePath(Doc):
    op: Literal["set_queue_path"]
    id: str
    queue: QueueSpec


class AssignStaff(Doc):
    op: Literal["assign_staff"]
    staff: StaffAssignment


class SetDoorState(Doc):
    op: Literal["set_door_state"]
    state: DoorState


class SetMinAisle(Doc):
    op: Literal["set_min_aisle"]
    min_aisle_m: float = Field(gt=0)


class ConfigureService(Doc):
    """처리 방식을 입력받아 접근 지점과 대기 경로까지 만듭니다."""

    op: Literal["configure_service"]
    id: str
    mode: Literal["servers", "batch", "open"]
    hours: list[TimeWindow] = Field(min_length=1)
    units: int = Field(default=1, ge=1)
    capacity_per_unit: int = Field(default=1, ge=1)
    min_start: int = Field(default=1, ge=1)
    service_time_s: tuple[float, float, float]
    turnover_s: float = Field(default=0.0, ge=0)
    staff_required: int = Field(default=0, ge=0)
    side: Literal["front", "back", "left", "right"] = "front"
    queue_length_m: float = Field(default=5.0, gt=0)
    on_full: Literal["balk", "wait_outside"] = "balk"
    reach_m: float = Field(default=1.5, ge=0)
    density_target_pm2: float = Field(default=1.5, gt=0)
    source: Source = "estimated"


class ClearService(Doc):
    op: Literal["clear_service"]
    id: str


class RemoveStaff(Doc):
    op: Literal["remove_staff"]
    staff_id: str


class AddZone(Doc):
    op: Literal["add_zone"]
    zone: Zone


class UpdateZone(Doc):
    op: Literal["update_zone"]
    id: str
    label: str | None = Field(default=None, min_length=1, max_length=60)
    polygon: list[Point] | None = Field(default=None, min_length=3, max_length=200)


class DeleteZone(Doc):
    op: Literal["delete_zone"]
    id: str


class RestoreRevision(Doc):
    """실행 취소. 지정한 리비전의 내용을 새 리비전으로 다시 적용합니다."""

    op: Literal["restore_revision"]
    number: int = Field(ge=0)


Command = Annotated[
    AddObject
    | MoveObject
    | RotateObject
    | ResizeObject
    | UpdateObject
    | DeleteObject
    | UpdateService
    | SetQueuePath
    | AssignStaff
    | SetDoorState
    | SetMinAisle
    | ConfigureService
    | ClearService
    | RemoveStaff
    | AddZone
    | UpdateZone
    | DeleteZone
    | RestoreRevision,
    Field(discriminator="op"),
]

_SERVICE = TypeAdapter(Service)


def _find(doc: LayoutDoc, object_id: str) -> LayoutObject:
    for item in doc.objects:
        if item.id == object_id:
            return item
    raise CommandError(f"시설물을 찾을 수 없습니다: {object_id}")


def _replace(doc: LayoutDoc, updated: LayoutObject) -> LayoutDoc:
    return doc.model_copy(update={"objects": [updated if o.id == updated.id else o for o in doc.objects]})


def _rect(item: LayoutObject) -> RectFootprint:
    if not isinstance(item.footprint, RectFootprint):
        raise CommandError(f"사각형 시설물만 지원합니다: {item.id}")
    return item.footprint


SIDE_NORMALS: dict[str, tuple[float, float]] = {"front": (0, -1), "back": (0, 1), "left": (-1, 0), "right": (1, 0)}
ACCESS_GAP_M = 0.3
QUEUE_GAP_M = 0.5


def _service_time(values: tuple[float, float, float]):
    low, mode, high = values
    if not 0 <= low <= mode <= high:
        raise CommandError("서비스 시간은 최소, 최빈, 최대 순서여야 합니다")
    if low == high:
        return FixedDist(dist="fixed", value=low)
    return TriangularDist(dist="triangular", min=low, mode=mode, max=high)


def _build_service(item: LayoutObject, c: ConfigureService):
    footprint = _rect(item)
    if c.mode == "open":
        x0, y0, x1, y1 = footprint_polygon(footprint).bounds
        reach = c.reach_m
        return OpenService(
            mode="open",
            area=[(x0 - reach, y0 - reach), (x1 + reach, y0 - reach), (x1 + reach, y1 + reach), (x0 - reach, y1 + reach)],
            density_target_pm2=c.density_target_pm2,
            dwell_time_s=_service_time(c.service_time_s),
            hours=c.hours,
            staff_required=c.staff_required,
            source=c.source,
        )

    angle = math.radians(footprint.rotation_deg)
    cos, sin = math.cos(angle), math.sin(angle)
    local_n = SIDE_NORMALS[c.side]
    n = (local_n[0] * cos - local_n[1] * sin, local_n[0] * sin + local_n[1] * cos)
    t = (-n[1], n[0])
    half = (footprint.size[1] if c.side in ("front", "back") else footprint.size[0]) / 2
    cx, cy = footprint.center
    access = (round(cx + n[0] * (half + ACCESS_GAP_M), 3), round(cy + n[1] * (half + ACCESS_GAP_M), 3))
    start = (round(access[0] + n[0] * QUEUE_GAP_M, 3), round(access[1] + n[1] * QUEUE_GAP_M, 3))
    end = (round(start[0] + t[0] * c.queue_length_m, 3), round(start[1] + t[1] * c.queue_length_m, 3))
    common = {
        "units": c.units,
        "capacity_per_unit": c.capacity_per_unit if c.mode == "batch" else 1,
        "service_time_s": _service_time(c.service_time_s),
        "turnover_s": FixedDist(dist="fixed", value=c.turnover_s),
        "hours": c.hours,
        "staff_required": c.staff_required,
        "access_point": access,
        "queue": QueueSpec(path=[start, end], on_full=c.on_full),
        "source": c.source,
    }
    if c.mode == "batch":
        return BatchService(mode="batch", min_start=min(c.min_start, c.capacity_per_unit), **common)
    return ServersService(mode="servers", **common)


MIN_ZONE_AREA_M2 = 0.5


def _check_zone_polygon(points: list[Point]) -> list[Point]:
    polygon = Polygon(points)
    if not polygon.is_valid:
        raise CommandError("구역 경계가 스스로 교차합니다")
    if polygon.area < MIN_ZONE_AREA_M2:
        raise CommandError(f"구역은 {MIN_ZONE_AREA_M2}㎡ 이상이어야 합니다")
    return [(round(x, 3), round(y, 3)) for x, y in points]


def _find_zone(doc: LayoutDoc, zone_id: str) -> Zone:
    for zone in doc.zones:
        if zone.id == zone_id:
            return zone
    raise CommandError(f"구역을 찾을 수 없습니다: {zone_id}")


def _apply(doc: LayoutDoc, command, load_revision: Callable[[int], LayoutDoc] | None) -> LayoutDoc:
    match command:
        case AddZone(zone=zone):
            if any(z.id == zone.id for z in doc.zones):
                raise CommandError(f"이미 있는 구역 ID입니다: {zone.id}")
            zone = zone.model_copy(update={"polygon": _check_zone_polygon(zone.polygon)})
            return doc.model_copy(update={"zones": [*doc.zones, zone]})
        case UpdateZone(id=zone_id, label=label, polygon=points):
            zone = _find_zone(doc, zone_id)
            changes = {}
            if label is not None:
                changes["label"] = label
            if points is not None:
                changes["polygon"] = _check_zone_polygon(points)
            updated = zone.model_copy(update=changes)
            return doc.model_copy(update={"zones": [updated if z.id == zone_id else z for z in doc.zones]})
        case DeleteZone(id=zone_id):
            _find_zone(doc, zone_id)
            return doc.model_copy(update={"zones": [z for z in doc.zones if z.id != zone_id]})
        case ConfigureService(id=object_id) as configure:
            item = _find(doc, object_id)
            return _replace(doc, item.model_copy(update={"service": _build_service(item, configure)}))
        case ClearService(id=object_id):
            item = _find(doc, object_id)
            return _replace(doc, item.model_copy(update={"service": None}))
        case RemoveStaff(staff_id=staff_id):
            return doc.model_copy(update={"staff": [s for s in doc.staff if s.id != staff_id]})
        case AddObject(object=item):
            if any(o.id == item.id for o in doc.objects):
                raise CommandError(f"이미 있는 시설물 ID입니다: {item.id}")
            return doc.model_copy(update={"objects": [*doc.objects, item]})
        case MoveObject(id=object_id, center=center):
            item = _find(doc, object_id)
            if isinstance(item.footprint, RectFootprint | CircleFootprint):
                return _replace(doc, item.model_copy(update={"footprint": item.footprint.model_copy(update={"center": center})}))
            raise CommandError(f"옮길 수 없는 형태입니다: {object_id}")
        case RotateObject(id=object_id, rotation_deg=angle):
            item = _find(doc, object_id)
            return _replace(doc, item.model_copy(update={"footprint": _rect(item).model_copy(update={"rotation_deg": angle % 360})}))
        case ResizeObject(id=object_id, size=size):
            item = _find(doc, object_id)
            if size[0] <= 0 or size[1] <= 0:
                raise CommandError("크기는 0보다 커야 합니다")
            return _replace(doc, item.model_copy(update={"footprint": _rect(item).model_copy(update={"size": size})}))
        case UpdateObject(id=object_id) as update:
            item = _find(doc, object_id)
            changes: dict[str, Any] = {}
            for k, v in update.model_dump(exclude={"op", "id"}).items():
                if v is None:
                    continue
                if k in ("model_preset", "color", "model_asset_id") and v == "":
                    changes[k] = None
                else:
                    changes[k] = v
            return _replace(doc, item.model_copy(update=changes))
        case DeleteObject(id=object_id):
            _find(doc, object_id)
            return doc.model_copy(update={"objects": [o for o in doc.objects if o.id != object_id]})
        case UpdateService(id=object_id, patch=patch):
            item = _find(doc, object_id)
            current = item.service.model_dump(mode="json") if item.service else {}
            return _replace(doc, item.model_copy(update={"service": _SERVICE.validate_python({**current, **patch})}))
        case SetQueuePath(id=object_id, queue=queue):
            item = _find(doc, object_id)
            if item.service is None or not hasattr(item.service, "queue"):
                raise CommandError(f"대기열을 쓰지 않는 시설입니다: {object_id}")
            return _replace(doc, item.model_copy(update={"service": item.service.model_copy(update={"queue": queue})}))
        case AssignStaff(staff=staff):
            others = [s for s in doc.staff if s.id != staff.id]
            return doc.model_copy(update={"staff": [*others, staff]})
        case SetDoorState(state=state):
            others = [d for d in doc.door_states if d.opening_id != state.opening_id]
            return doc.model_copy(update={"door_states": [*others, state]})
        case SetMinAisle(min_aisle_m=value):
            return doc.model_copy(update={"min_aisle_m": value})
        case RestoreRevision(number=number):
            if load_revision is None:
                raise CommandError("이 문맥에서는 리비전을 되돌릴 수 없습니다")
            return load_revision(number)
    raise CommandError(f"알 수 없는 명령입니다: {command!r}")


def apply_commands(
    doc: LayoutDoc, commands: list, load_revision: Callable[[int], LayoutDoc] | None = None
) -> LayoutDoc:
    """명령을 순서대로 적용합니다. 하나라도 실패하면 CommandError이고 원본은 변하지 않습니다."""
    for command in commands:
        doc = _apply(doc, command, load_revision)
    return doc
