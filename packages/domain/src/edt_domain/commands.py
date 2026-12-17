"""배치안 편집 명령. 사람의 드래그와 AI의 지시가 같은 경로로 적용됩니다 (docs/02-architecture.md 8절)."""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Annotated, Any, Literal

from pydantic import Field, TypeAdapter
from shapely.geometry import Point as ShapelyPoint
from shapely.geometry import Polygon

from .geometry import footprint_polygon, installation_base, support_height, supports_footprint
from .schema import (
    AislePath,
    BatchService,
    CircleFootprint,
    ClearanceDimension,
    Doc,
    DoorState,
    FixedDist,
    FurnitureDesign,
    LayoutAppearance,
    LayoutDoc,
    LayoutObject,
    OpenService,
    Point,
    PolygonFootprint,
    QueueSpec,
    RectFootprint,
    RepeatPosition,
    ServersService,
    Service,
    Sightline,
    Size,
    Source,
    StaffAssignment,
    TimeWindow,
    TourRoute,
    TriangularDist,
    VenueGeometry,
    Zone,
)
from .video_link import VideoURL


class CommandError(ValueError):
    pass


class AddObject(Doc):
    op: Literal["add_object"]
    object: LayoutObject


class RepeatObjects(Doc):
    op: Literal["repeat_objects"]
    ids: list[str] = Field(min_length=1, max_length=100)
    key: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    rows: int = Field(ge=1, le=101, strict=True)
    columns: int = Field(ge=1, le=101, strict=True)
    column_gap_m: float = Field(ge=0, allow_inf_nan=False)
    row_gap_m: float = Field(ge=0, allow_inf_nan=False)
    heading_deg: float = Field(allow_inf_nan=False)
    row_side: Literal["left", "right"] = "left"


class MoveObject(Doc):
    op: Literal["move_object"]
    id: str
    center: Point


class RotateObject(Doc):
    op: Literal["rotate_object"]
    id: str
    rotation_deg: float


class AlignToEdge(Doc):
    op: Literal["align_to_edge"]
    id: str
    space_id: str
    edge_index: int = Field(ge=0)
    side: Literal["back", "front", "left", "right"] = "back"
    gap_m: float = Field(ge=0, allow_inf_nan=False)
    offset_m: float | None = Field(default=None, ge=0, allow_inf_nan=False)


class ResizeObject(Doc):
    op: Literal["resize_object"]
    id: str
    size: Size


class UpdateObject(Doc):
    op: Literal["update_object"]
    id: str
    label: str | None = None
    height_m: float | None = Field(default=None, gt=0)
    support_zone_id: str | None = None
    mount_offset_m: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    seat_count: int | None = Field(default=None, ge=0)
    seat_access_edge: int | None = Field(default=None, ge=0)
    blocks_walking: bool | None = None
    # 관심 태그. 빈 목록이면 모두 지웁니다.
    tags: list[str] | None = None
    # 3D 모델 프리셋·색상·사용자 GLB 자산. 빈 문자열("")을 보내면 기본값(None)으로 되돌립니다.
    model_preset: str | None = None
    color: str | None = None
    furniture_design: FurnitureDesign | None = Field(default=None, exclude_if=lambda v: v is None)
    model_asset_id: str | None = None
    video_url: VideoURL | None = None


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


class AddDimension(Doc):
    op: Literal["add_dimension"]
    dimension: ClearanceDimension


class SetAislePath(Doc):
    op: Literal["set_aisle_path"]
    path: AislePath


class DeleteAislePath(Doc):
    op: Literal["delete_aisle_path"]
    id: str


class SetSightline(Doc):
    op: Literal["set_sightline"]
    sightline: Sightline


class DeleteSightline(Doc):
    op: Literal["delete_sightline"]
    id: str


class DeleteDimension(Doc):
    op: Literal["delete_dimension"]
    id: str


class SetTour(Doc):
    op: Literal["set_tour"]
    stops: TourRoute


class SetAppearance(Doc):
    op: Literal["set_appearance"]
    appearance: LayoutAppearance | None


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
    | RepeatObjects
    | MoveObject
    | RotateObject
    | AlignToEdge
    | ResizeObject
    | UpdateObject
    | DeleteObject
    | UpdateService
    | SetQueuePath
    | AssignStaff
    | SetDoorState
    | SetMinAisle
    | AddDimension
    | SetAislePath
    | DeleteAislePath
    | SetSightline
    | DeleteSightline
    | DeleteDimension
    | SetTour
    | SetAppearance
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


def can_customize(item: LayoutObject) -> bool:
    # The renderer supports overrides only on these procedural furniture shapes.
    return (not item.model_asset_id and item.footprint.shape != "polygon"
            and (item.model_preset or item.type) in {
                "chair_wood", "banquet_chair", "bar_stool", "armchair", "sofa_3seat", "bar_counter_oak",
                "table", "table_party", "table_round", "banquet_round", "table_high_round",
            })


def _replace(doc: LayoutDoc, updated: LayoutObject) -> LayoutDoc:
    return doc.model_copy(update={"objects": [updated if o.id == updated.id else o for o in doc.objects]})


def _rect(item: LayoutObject) -> RectFootprint:
    if not isinstance(item.footprint, RectFootprint):
        raise CommandError(f"사각형 시설물만 지원합니다: {item.id}")
    return item.footprint


SIDE_NORMALS: dict[str, tuple[float, float]] = {"front": (0, -1), "back": (0, 1), "left": (-1, 0), "right": (1, 0)}
ACCESS_GAP_M = 0.3
QUEUE_GAP_M = 0.5


def _align_to_edge(item: LayoutObject, command: AlignToEdge, venue: VenueGeometry | None) -> RectFootprint | CircleFootprint:
    floor = venue.floors[0] if venue and venue.floors else None
    space = next((s for s in floor.spaces if s.id == command.space_id), None) if floor else None
    if space is None or command.edge_index >= len(space.boundary):
        raise CommandError("선택한 공간 경계를 찾을 수 없습니다")
    boundary = Polygon(space.boundary)
    a = space.boundary[command.edge_index]
    b = space.boundary[(command.edge_index + 1) % len(space.boundary)]
    length = math.dist(a, b)
    if length == 0 or not boundary.is_valid or boundary.area == 0:
        raise CommandError("공간 경계를 먼저 확인하세요")
    tx, ty = (b[0] - a[0]) / length, (b[1] - a[1]) / length
    winding = 1 if boundary.exterior.is_ccw else -1
    nx, ny = -ty * winding, tx * winding
    fp = item.footprint
    if isinstance(fp, RectFootprint):
        width, depth = fp.size
        span, thickness = (width, depth) if command.side in ("back", "front") else (depth, width)
        sx, sy = SIDE_NORMALS[command.side]
        angle = round(math.degrees(math.atan2(-ny, -nx) - math.atan2(sy, sx)), 9) % 360
        positioned = fp.model_copy(update={"rotation_deg": angle})
    elif isinstance(fp, CircleFootprint):
        span = thickness = 2 * fp.radius_m
        positioned = fp
    else:
        raise CommandError("벽·경계 정렬은 사각형 또는 원형 물품에서 사용할 수 있습니다")
    if not all(math.isfinite(n) and n > 0 for n in (span, thickness)):
        raise CommandError("물품의 실측 크기는 0보다 커야 합니다")
    if span > length + 1e-8:
        raise CommandError("물품이 선택한 경계보다 깁니다. 다른 면이나 경계를 선택하세요")
    cx, cy = fp.center
    offset = command.offset_m
    if offset is None:
        projected = (cx - a[0]) * tx + (cy - a[1]) * ty
        offset = max(0.0, min(projected - span / 2, length - span))
    if offset + span > length + 1e-8:
        raise CommandError("시작점 거리와 물품 폭의 합이 경계 길이를 넘습니다")
    along, inward = offset + span / 2, command.gap_m + thickness / 2
    x, y = a[0] + tx * along + nx * inward, a[1] + ty * along + ny * inward
    positioned = positioned.model_copy(update={"center": (x, y)})
    if isinstance(positioned, CircleFootprint):
        center = ShapelyPoint(x, y)
        fits = boundary.covers(center) and boundary.boundary.distance(center) + 1e-8 >= positioned.radius_m
    else:
        fits = boundary.buffer(1e-8).covers(footprint_polygon(positioned))
    if not fits:
        raise CommandError("물품이 공간 밖으로 나갑니다. 간격이나 시작점 거리를 조정하세요")

    return positioned


def _transform_service(service: Service | None, transform: Callable[[Point], Point]) -> Service | None:
    if isinstance(service, OpenService):
        return service.model_copy(update={"area": [transform(p) for p in service.area]})
    if isinstance(service, (ServersService, BatchService)):
        queue = service.queue.model_copy(update={"path": [transform(p) for p in service.queue.path]})
        return service.model_copy(update={"access_point": transform(service.access_point), "queue": queue})
    return service


def _reposition(
    doc: LayoutDoc, item: LayoutObject, target: RectFootprint | CircleFootprint,
) -> LayoutDoc:
    source = item.footprint
    if isinstance(source, PolygonFootprint):
        raise CommandError(f"옮길 수 없는 형태입니다: {item.id}")
    if target == source:
        return doc
    radians = (math.radians(target.rotation_deg - source.rotation_deg)
               if isinstance(source, RectFootprint) and isinstance(target, RectFootprint) else 0.0)
    cosine, sine = math.cos(radians), math.sin(radians)

    # Operating points and assigned staff positions use world coordinates in the saved layout.
    def transform(point: Point) -> Point:
        dx, dy = point[0] - source.center[0], point[1] - source.center[1]
        return target.center[0] + dx * cosine - dy * sine, target.center[1] + dx * sine + dy * cosine

    updated = item.model_copy(update={"footprint": target, "service": _transform_service(item.service, transform)})
    staff = [s.model_copy(update={"position": transform(s.position)}) if s.assigned_object == item.id else s
             for s in doc.staff]
    return _replace(doc, updated).model_copy(update={"staff": staff})


def _repeat_objects(doc: LayoutDoc, command: RepeatObjects, venue: VenueGeometry | None) -> LayoutDoc:
    total = (command.rows * command.columns - 1) * len(command.ids)
    if not 1 <= total <= 100:
        raise CommandError("기준 묶음을 포함해 두 자리 이상 지정하고, 새로 추가하는 물품은 한 번에 100개 이하로 정하세요.")
    if len(set(command.ids)) != len(command.ids):
        raise CommandError("반복할 물품이 중복되었습니다.")
    members = [_find(doc, key) for key in command.ids]
    angle = math.radians(command.heading_deg % 360)
    u = (math.cos(angle), math.sin(angle))
    v = (-u[1], u[0]) if command.row_side == "left" else (u[1], -u[0])

    def span(axis: Point) -> float:
        bounds = []
        for member in members:
            fp = member.footprint
            if isinstance(fp, CircleFootprint):
                middle = fp.center[0] * axis[0] + fp.center[1] * axis[1]
                bounds.extend((middle - fp.radius_m, middle + fp.radius_m))
            else:
                bounds.extend(x * axis[0] + y * axis[1] for x, y in footprint_polygon(fp).exterior.coords)
        return max(bounds) - min(bounds)

    col_step = span(u) + command.column_gap_m
    row_step = span(v) + command.row_gap_m
    surfaces = [(zone, Polygon(zone.boundary)) for zone in venue.floors[0].floor_zones] if venue else []
    occupied = {item.id for item in doc.objects}
    copies = []
    for row in range(command.rows):
        for col in range(command.columns):
            if row == col == 0:
                continue
            dx = col * col_step * u[0] + row * row_step * v[0]
            dy = col * col_step * u[1] + row * row_step * v[1]

            def shift(p: Point, dx=dx, dy=dy) -> Point:
                return (p[0] + dx, p[1] + dy)

            for index, item in enumerate(members):
                key = f"{command.key}_{row + 1}_{col + 1}_{index + 1}"
                if key in occupied:
                    raise CommandError("이미 적용한 반복 배치입니다. 현재 배치를 확인하세요.")
                fp = item.footprint
                translated = (fp.model_copy(update={"points": [shift(p) for p in fp.points]})
                              if isinstance(fp, PolygonFootprint) else fp.model_copy(update={"center": shift(fp.center)}))
                fits = [zone for zone, polygon in surfaces if supports_footprint(polygon, translated)]
                support = next((zone for zone in fits if zone.id == item.support_zone_id), None)
                if support is None and fits:
                    support = max(fits, key=lambda zone: support_height(zone, translated))
                copies.append(item.model_copy(update={"id": key,
                              "repeat_position": RepeatPosition(source_id=item.repeat_position.source_id if item.repeat_position else item.id,
                                                                row=row + 1, column=col + 1),
                              "footprint": translated, "service": _transform_service(item.service, shift),
                              "support_zone_id": support.id if support else None}))
    return doc.model_copy(update={"objects": [*doc.objects, *copies]})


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


def _apply(doc: LayoutDoc, command, load_revision: Callable[[int], LayoutDoc] | None, venue: VenueGeometry | None) -> LayoutDoc:
    match command:
        case RepeatObjects() as repeat:
            return _repeat_objects(doc, repeat, venue)
        case AlignToEdge() as alignment:
            item = _find(doc, alignment.id)
            return _reposition(doc, item, _align_to_edge(item, alignment, venue))
        case SetTour(stops=stops):
            return doc.model_copy(update={"tour": stops})
        case SetAppearance(appearance=appearance):
            return doc.model_copy(update={"appearance": appearance})
        case SetAislePath(path=path):
            paths = list(doc.aisle_paths)
            index = next((i for i, old in enumerate(paths) if old.id == path.id), None)
            if index is not None:
                paths[index] = path
            elif len(paths) < 32:
                paths.append(path)
            else:
                raise CommandError("배치 하나에 동선을 최대 32개까지 저장할 수 있습니다")
            return doc.model_copy(update={"aisle_paths": paths})
        case DeleteAislePath(id=path_id):
            return doc.model_copy(update={"aisle_paths": [p for p in doc.aisle_paths if p.id != path_id]})
        case SetSightline(sightline=line):
            _find(doc, line.observer.object_id)
            _find(doc, line.target.object_id)
            rows = list(doc.sightlines)
            for i, existing in enumerate(rows):
                if existing.id == line.id:
                    rows[i] = line
                    break
            else:
                if len(rows) >= 32:
                    raise CommandError("배치 하나에 관람 시야를 최대 32개까지 저장할 수 있습니다")
                rows.append(line)
            return doc.model_copy(update={"sightlines": rows})
        case DeleteSightline(id=line_id):
            return doc.model_copy(update={"sightlines": [row for row in doc.sightlines if row.id != line_id]})
        case AddDimension(dimension=d):
            _find(doc, d.object_id)
            if d.target_kind == "object":
                _find(doc, d.target_id)
                if d.target_id == d.object_id:
                    raise CommandError("간격을 잴 서로 다른 두 대상을 선택하세요")
            if any(old.id == d.id for old in doc.dimensions):
                raise CommandError(f"이미 있는 치수선 ID입니다: {d.id}")
            return doc.model_copy(update={"dimensions": [*doc.dimensions, d]})
        case DeleteDimension(id=dimension_id):
            return doc.model_copy(update={"dimensions": [d for d in doc.dimensions if d.id != dimension_id]})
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
            if venue and not item.mount_offset_m and "support_zone_id" not in item.model_fields_set:
                zones = (z for z in venue.floors[0].floor_zones if supports_footprint(Polygon(z.boundary), item.footprint))
                support = max(zones, key=lambda z: support_height(z, item.footprint), default=None)
                if support:
                    item = item.model_copy(update={"support_zone_id": support.id})
            return doc.model_copy(update={"objects": [*doc.objects, item]})
        case MoveObject(id=object_id, center=center):
            item = _find(doc, object_id)
            if isinstance(item.footprint, RectFootprint | CircleFootprint):
                return _reposition(doc, item, item.footprint.model_copy(update={"center": center}))
            raise CommandError(f"옮길 수 없는 형태입니다: {object_id}")
        case RotateObject(id=object_id, rotation_deg=angle):
            item = _find(doc, object_id)
            return _reposition(doc, item, _rect(item).model_copy(update={"rotation_deg": angle % 360}))
        case ResizeObject(id=object_id, size=size):
            item = _find(doc, object_id)
            if size[0] <= 0 or size[1] <= 0:
                raise CommandError("크기는 0보다 커야 합니다")
            if isinstance(item.footprint, CircleFootprint):
                if size[0] != size[1]:
                    raise CommandError("원형 물품의 너비와 깊이는 같은 지름이어야 합니다")
                return _replace(doc, item.model_copy(update={"footprint": item.footprint.model_copy(update={"radius_m": size[0] / 2})}))
            return _replace(doc, item.model_copy(update={"footprint": _rect(item).model_copy(update={"size": size})}))
        case UpdateObject(id=object_id) as update:
            item = _find(doc, object_id)
            changes: dict[str, Any] = {}
            if "video_url" in update.model_fields_set:
                changes["video_url"] = update.video_url
            if "seat_access_edge" in update.model_fields_set:
                edge = update.seat_access_edge
                fp = item.footprint
                edges = len(footprint_polygon(fp).exterior.coords) - 1 if fp.shape == "polygon" else 4
                if edge is not None and edge >= edges:
                    raise CommandError("좌석에 접근할 외곽 변을 다시 선택하세요")
                changes["seat_access_edge"] = edge
            for k, v in update.model_dump(exclude={"op", "id", "furniture_design"}).items():
                if v is None:
                    continue
                if k in ("model_preset", "color", "model_asset_id", "support_zone_id") and v == "":
                    changes[k] = None
                else:
                    changes[k] = v
            if update.furniture_design is not None:
                if not can_customize(item.model_copy(update=changes)):
                    raise CommandError("기본 가구의 디자인만 변경할 수 있습니다")
                # A colour-only edit preserves individually selected materials and styles.
                prior = item.furniture_design or FurnitureDesign()
                changes["furniture_design"] = prior.model_copy(update=update.furniture_design.model_dump(exclude_none=True))
            if item.type != "screen" and changes.get("model_preset", item.model_preset) != "screen":
                if update.video_url:
                    raise CommandError("영상은 빔프로젝터 스크린에만 연결할 수 있습니다")
                if item.video_url:
                    changes["video_url"] = None
            return _replace(doc, item.model_copy(update=changes))
        case DeleteObject(id=object_id):
            _find(doc, object_id)
            return doc.model_copy(update={
                "objects": [o for o in doc.objects if o.id != object_id],
                "staff": [s for s in doc.staff if s.assigned_object != object_id],
                "sightlines": [s for s in doc.sightlines if object_id not in (s.observer.object_id, s.target.object_id)],
                "dimensions": [d for d in doc.dimensions if d.object_id != object_id
                               and (d.target_kind != "object" or d.target_id != object_id)],
            })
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
            if venue:
                door = next((o for o in venue.floors[0].openings if o.id == state.opening_id and o.kind == "door"), None)
                if not door:
                    raise CommandError(f"도면에서 문을 찾을 수 없습니다: {state.opening_id}")
                if door.photo_candidate:
                    raise CommandError("사진에서 추정한 문은 통행이나 출입구로 지정할 수 없습니다.")
            others = [d for d in doc.door_states if d.opening_id != state.opening_id]
            if state.passable is None and state.use is None:
                return doc.model_copy(update={"door_states": others})
            return doc.model_copy(update={"door_states": [*others, state]})
        case SetMinAisle(min_aisle_m=value):
            return doc.model_copy(update={"min_aisle_m": value})
        case RestoreRevision(number=number):
            if load_revision is None:
                raise CommandError("이 문맥에서는 리비전을 되돌릴 수 없습니다")
            return load_revision(number)
    raise CommandError(f"알 수 없는 명령입니다: {command!r}")


def apply_commands(
    doc: LayoutDoc, commands: list, load_revision: Callable[[int], LayoutDoc] | None = None,
    *, venue: VenueGeometry | None = None,
) -> LayoutDoc:
    """명령을 순서대로 적용합니다. 하나라도 실패하면 CommandError이고 원본은 변하지 않습니다."""
    original = {item.id: item for item in doc.objects}
    for command in commands:
        doc = _apply(doc, command, load_revision, venue)
    if venue:
        for item in doc.objects:
            if item.support_zone_id and original.get(item.id) is not item:
                try:
                    installation_base(venue.floors[0], item)
                except ValueError as error:
                    raise CommandError(str(error)) from error
    return doc
