"""공간·행사 문서 규격. docs/03-data-model.md를 코드로 옮긴 유일한 원본입니다."""

from __future__ import annotations

from math import isfinite
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, StringConstraints, model_validator
from shapely.geometry import Polygon

from .terrain import validate_mesh
from .video_link import VideoURL

Point = tuple[float, float]
Size = tuple[float, float]
Ring = Annotated[list[Point], Field(min_length=3)]
Clock = Annotated[str, StringConstraints(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]
Source = Literal["measured", "observed", "drawing", "estimated", "default"]
Role = Literal["main_entrance", "entrance", "exit", "emergency_exit"]


def clock_to_s(clock: str) -> int:
    """"HH:MM"을 자정 기준 초로 바꿉니다."""
    hours, minutes = clock.split(":")
    return int(hours) * 3600 + int(minutes) * 60


class Doc(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


# 공통 --------------------------------------------------------------------------


class RectFootprint(Doc):
    shape: Literal["rect"]
    center: Point
    size: Size
    rotation_deg: float = 0.0


class CircleFootprint(Doc):
    shape: Literal["circle"]
    center: Point
    radius_m: float


class PolygonFootprint(Doc):
    shape: Literal["polygon"]
    points: Ring


Footprint = Annotated[RectFootprint | CircleFootprint | PolygonFootprint, Field(discriminator="shape")]


class FixedDist(Doc):
    dist: Literal["fixed"]
    value: float


class TriangularDist(Doc):
    dist: Literal["triangular"]
    min: float
    mode: float
    max: float


class NormalDist(Doc):
    dist: Literal["normal"]
    mean: float
    sd: float
    min: float | None = None
    max: float | None = None


class ExponentialDist(Doc):
    dist: Literal["exponential"]
    mean: float = Field(gt=0)


Distribution = Annotated[FixedDist | TriangularDist | NormalDist | ExponentialDist, Field(discriminator="dist")]


class TimeWindow(Doc):
    start: Clock
    end: Clock


# 공간 --------------------------------------------------------------------------


class Space(Doc):
    id: str
    name: str
    kind: str
    boundary: Ring
    ceiling_m: float
    clear_height_m: float
    source: Source

    @property
    def is_outdoor(self) -> bool:
        return self.kind == "outdoor"


class Swing(Doc):
    hinge: Literal["start", "end"]
    direction: Literal["into_space", "out_of_space"]
    leaves: int = 1


class Opening(Doc):
    id: str
    kind: Literal["door", "window"]
    space_id: str
    edge_index: int
    offset_m: float
    width_m: float
    height_m: float
    sill_m: float | None = None
    connects_to: str | None = None
    roles: list[Role] = []
    passable: bool
    swing: Swing | None = None
    source: Source
    # A photo can suggest an opening but cannot establish a connection.
    photo_candidate: bool = Field(default_factory=bool, exclude_if=lambda v: not v)

    def allows_passage(self, state: DoorState | None) -> bool:
        if self.photo_candidate:
            return False
        return state.passable if state and state.passable is not None else self.passable

    def entry_exit(self, state: DoorState | None) -> tuple[bool, bool]:
        if state and state.use is not None:
            return "entry" in state.use, "exit" in state.use
        return "main_entrance" in self.roles or "entrance" in self.roles, "exit" in self.roles


class ClosedDoorPanel(Doc):
    opening_id: str
    start: Point
    end: Point
    height_m: float
    base_m: float
    leaves: int = Field(default=1, exclude_if=lambda v: v == 1)


class Column(Doc):
    id: str
    footprint: Footprint
    source: Source


class FixedObject(Doc):
    id: str
    kind: str
    footprint: Footprint
    height_m: float
    mobility: Literal["fixed", "movable", "confirm"]
    source: Source


class FloorSlope(Doc):
    heading_deg: FiniteFloat
    end_level_m: FiniteFloat


SurveyPoints = Annotated[list[tuple[FiniteFloat, FiniteFloat, FiniteFloat]], Field(min_length=3, max_length=2048)]
SurveyCRS = Literal["EPSG:5179", "EPSG:5186", "EPSG:4326"]


class SurveyReference(Doc):
    crs: SurveyCRS
    anchor: tuple[FiniteFloat, FiniteFloat]
    local_m: tuple[FiniteFloat, FiniteFloat]
    rotation_deg: float = Field(ge=-180, le=180)


class SurveyInputFrame(Doc):
    crs: SurveyCRS
    reference: SurveyReference


class SurveyDraft(Doc):
    boundary: Annotated[list[tuple[FiniteFloat, FiniteFloat]], Field(min_length=3, max_length=2048)]
    points: SurveyPoints
    frame: SurveyInputFrame | None = None


class TerrainSurvey(Doc):
    points: SurveyPoints
    faces: Annotated[list[tuple[int, int, int]], Field(min_length=1, max_length=4096)]


class SurveyPreview(TerrainSurvey):
    max_corner_adjustment_m: float | None = Field(default=None, exclude_if=lambda value: value is None)
    max_edge_adjustment_m: float | None = Field(default=None, exclude_if=lambda value: value is None)


class SiteSurveyDraft(Doc):
    points: SurveyPoints
    boundary_indices: Annotated[list[Annotated[int, Field(strict=True, ge=0)]], Field(min_length=3, max_length=2048)]
    frame: SurveyInputFrame | None = None


class SiteSurveyPreview(Doc):
    boundary: Ring
    survey: TerrainSurvey
    area_m2: FiniteFloat


class FloorZone(Doc):
    id: str
    kind: str
    boundary: Ring
    level_m: FiniteFloat
    slope: FloorSlope | None = Field(default=None, exclude_if=lambda value: value is None)
    survey: TerrainSurvey | None = Field(default=None, exclude_if=lambda value: value is None)
    walkable: bool
    source: Source

    @model_validator(mode="after")
    def valid_slope_boundary(self):
        if self.survey:
            if self.slope:
                raise ValueError("선형 경사와 측량 지형을 동시에 지정할 수 없습니다")
            validate_mesh(tuple(self.boundary), tuple(self.survey.points), tuple(self.survey.faces))
        if self.slope is not None:
            if not all(isfinite(x) and isfinite(y) for x, y in self.boundary):
                raise ValueError("경사면 경계의 좌표는 유한한 수여야 합니다")
            polygon = Polygon(self.boundary)
            if not polygon.is_valid or polygon.area <= 1e-9 or polygon.minimum_clearance <= 1e-9:
                raise ValueError("경사면 경계는 면적이 있고 서로 교차하지 않는 다각형이어야 합니다")
        return self

    @property
    def height_range(self) -> tuple[float, float]:
        if self.survey:
            heights = [p[2] for p in self.survey.points]
            return min(heights), max(heights)
        end = self.slope.end_level_m if self.slope else self.level_m
        return min(self.level_m, end), max(self.level_m, end)


class OverheadObstruction(Doc):
    id: str
    kind: str
    footprint: Footprint
    bottom_m: float
    source: Source


class NoGoZone(Doc):
    id: str
    boundary: Ring
    reason: str


class SafetyAsset(Doc):
    id: str
    kind: str
    position: Point


class DxfReference(Doc):
    """WCS coordinates of the local plan origin, in the source drawing's declared units."""
    origin: tuple[FiniteFloat, FiniteFloat]
    unit_code: Literal[1, 2, 4, 5, 6]


class Floor(Doc):
    id: str
    name: str
    elevation_m: FiniteFloat
    spaces: list[Space]
    wall_thickness_m: FiniteFloat | None = Field(default=None, ge=.05, le=.6, exclude_if=lambda v: v is None)
    cad_reference: DxfReference | None = Field(default=None, exclude_if=lambda value: value is None)
    openings: list[Opening] = []
    columns: list[Column] = []
    fixed_objects: list[FixedObject] = []
    floor_zones: list[FloorZone] = []
    overhead_obstructions: list[OverheadObstruction] = []
    no_go_zones: list[NoGoZone] = []
    safety_assets: list[SafetyAsset] = []


class VerticalLink(Doc):
    id: str
    kind: Literal["stairs", "ramp", "elevator"]
    from_floor: str
    to_floor: str
    width_m: float
    step_height_m: float | None = None
    step_count: int | None = None
    source: Source
    from_pos: tuple[FiniteFloat, FiniteFloat] | None = Field(default=None, exclude_if=lambda v: v is None)
    to_pos: tuple[FiniteFloat, FiniteFloat] | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def measured_endpoints(self):
        if self.from_pos is None and self.to_pos is None:
            return self
        if self.from_pos is None or self.to_pos is None or self.from_floor == self.to_floor:
            raise ValueError("층간 통로 양끝의 층과 좌표를 각각 지정하세요")
        if not isfinite(self.width_m) or self.width_m <= 0 or self.kind not in ("stairs", "ramp"):
            raise ValueError("계단·경사로에는 양수인 폭이 필요합니다")
        if self.from_pos == self.to_pos or self.step_count is not None and not 1 <= self.step_count <= 512:
            raise ValueError("서로 다른 끝점을 입력하고 계단 단 수를 1~512 안에서 지정하세요")
        return self


class InventoryItem(Doc):
    kind: str
    size: Size
    count: int


class VenueGeometry(Doc):
    schema_version: str
    units: Literal["m"]
    origin_note: str
    floors: list[Floor] = Field(min_length=1)
    vertical_links: list[VerticalLink] = []
    inventory: list[InventoryItem] = []

    @model_validator(mode="after")
    def unique_floors(self):
        if len({f.id for f in self.floors}) != len(self.floors):
            raise ValueError("층 ID가 중복되었습니다")
        floors = {f.id: f for f in self.floors}
        if len({link.id for link in self.vertical_links}) != len(self.vertical_links):
            raise ValueError("층간 통로 ID가 중복되었습니다")
        for link in self.vertical_links:
            if link.from_pos is not None and (link.from_floor not in floors or link.to_floor not in floors
                    or floors[link.from_floor].elevation_m == floors[link.to_floor].elevation_m):
                raise ValueError("층간 통로 양끝에는 표고가 다른 기존 층을 지정하세요")
        return self

    def on_floor(self, floor_id: str | None) -> VenueGeometry:
        floor = self.floors[0] if floor_id is None else next((f for f in self.floors if f.id == floor_id), None)
        if floor is None:
            raise ValueError(f"도면에 해당 층이 없습니다: {floor_id}")
        if len(self.floors) == 1:
            return self
        return self.model_copy(update={"floors": [floor], "vertical_links": []})


# 배치안 ------------------------------------------------------------------------


class QueueSpec(Doc):
    path: list[Point] = Field(min_length=2)
    spacing_m: float = Field(default=0.6, gt=0.3)
    on_full: Literal["balk", "wait_outside"] = "balk"


class _QueuedService(Doc):
    units: int = Field(default=1, ge=1)
    capacity_per_unit: int = Field(default=1, ge=1)
    service_time_s: Distribution
    turnover_s: Distribution = FixedDist(dist="fixed", value=0.0)
    hours: list[TimeWindow]
    staff_required: int = 0
    access_point: Point
    queue: QueueSpec
    source: Source


class ServersService(_QueuedService):
    mode: Literal["servers"]


class BatchService(_QueuedService):
    mode: Literal["batch"]
    min_start: int = Field(default=1, ge=1)


class OpenService(Doc):
    mode: Literal["open"]
    area: Ring
    density_target_pm2: float = Field(gt=0)
    dwell_time_s: Distribution
    hours: list[TimeWindow]
    staff_required: int = 0
    source: Source


Service = Annotated[ServersService | BatchService | OpenService, Field(discriminator="mode")]


class RepeatPosition(Doc):
    source_id: str
    row: int = Field(ge=1)
    column: int = Field(ge=1)


HexColor = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]
InteriorTheme = Literal["natural", "modern", "lounge", "gallery"]


class FurnitureDesign(Doc):
    style: InteriorTheme | None = Field(default=None, exclude_if=lambda v: v is None)
    color: HexColor | None = Field(default=None, exclude_if=lambda v: v is None)
    material: Literal["oak", "linen", "stone", "concrete", "metal", "leather"] | None = Field(
        default=None, exclude_if=lambda v: v is None)


class LayoutObject(Doc):
    id: str
    type: str
    label: str
    footprint: Footprint
    height_m: float
    support_zone_id: str | None = Field(default=None, exclude_if=lambda v: v is None)
    mount_offset_m: float = Field(default=0, ge=0, allow_inf_nan=False, exclude_if=lambda v: v == 0)
    seat_count: int | None = Field(default=None, ge=0)
    seat_access_edge: int | None = Field(default=None, ge=0, exclude_if=lambda v: v is None)
    blocks_walking: bool = True
    service: Service | None = None
    # 관심 태그(예: 업계, 체험, 먹거리, 굿즈). 참가자 유형의 관심 배수와 맞춰 방문 확률을 조정합니다.
    tags: list[str] = []
    # 3D 모델 시각화 설정: 내장 프리셋 키, 색상(#hex), 사용자 업로드 GLB 자산 ID
    model_preset: str | None = None
    color: str | None = None
    model_asset_id: str | None = None
    furniture_design: FurnitureDesign | None = Field(default=None, exclude_if=lambda v: v is None)
    video_url: VideoURL | None = Field(default=None, exclude_if=lambda v: v is None)
    repeat_position: RepeatPosition | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def check_screen(self) -> LayoutObject:
        if self.video_url and self.type != "screen" and self.model_preset != "screen":
            raise ValueError("영상은 빔프로젝터 스크린에만 연결할 수 있습니다")
        return self


class Shift(Doc):
    start: Clock
    end: Clock


class StaffAssignment(Doc):
    id: str
    role: str
    assigned_object: str | None = None
    zone: Ring | None = None
    position: Point
    shift: Shift


class DoorState(Doc):
    opening_id: str
    passable: bool | None
    use: list[Literal["entry", "exit"]] | None = None


class Zone(Doc):
    """혼잡도를 따로 보고 싶은 영역입니다. 현장에서 인원을 세는 단위이기도 합니다. 겹쳐도 됩니다."""

    id: str = Field(min_length=1, max_length=60)
    label: str = Field(min_length=1, max_length=60)
    polygon: list[Point] = Field(min_length=3, max_length=200)


class ClearanceDimension(Doc):
    id: str = Field(min_length=1, max_length=100)
    label: str = Field(min_length=1, max_length=80)
    object_id: str
    target_kind: Literal["object", "column", "fixed", "boundary"]
    target_id: str


class TourStop(Doc):
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    pos: tuple[FiniteFloat, FiniteFloat]
    heading_deg: float = Field(ge=-180, le=180)
    pitch_deg: float = Field(ge=-80, le=80)


TourRoute = Annotated[list[TourStop], Field(max_length=32)]


class AislePath(Doc):
    id: str = Field(min_length=1, max_length=100)
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    points: list[tuple[FiniteFloat, FiniteFloat]] = Field(min_length=2, max_length=64)

    @model_validator(mode="after")
    def distinct_neighbors(self):
        if any(a == b for a, b in zip(self.points, self.points[1:])):
            raise ValueError("연속한 두 지점은 서로 다른 좌표여야 합니다")
        return self


class SightPoint(Doc):
    object_id: str
    height_m: float = Field(ge=0, allow_inf_nan=False)
    offset_m: tuple[FiniteFloat, FiniteFloat] = (0, 0)


class Sightline(Doc):
    id: str = Field(min_length=1, max_length=100)
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    observer: SightPoint
    target: SightPoint

    @model_validator(mode="after")
    def different_objects(self):
        if self.observer.object_id == self.target.object_id:
            raise ValueError("관람 위치와 목표의 기준 물품을 다르게 선택하세요")
        return self


class LayoutAppearance(Doc):
    wall_color: HexColor
    floor_color: HexColor
    floor_finish: Literal["oak", "stone", "concrete", "grass"]
    light: Literal["day", "warm", "evening"]
    exposure: float = Field(strict=True, ge=0.5, le=1.6, allow_inf_nan=False)
    saturation: float = Field(strict=True, ge=0, le=1.5, allow_inf_nan=False)
    contrast: float = Field(strict=True, ge=0.6, le=1.4, allow_inf_nan=False)


BrightnessPercent = Annotated[int, Field(strict=True, ge=0, le=200)]
ColorTemperature = Annotated[int, Field(strict=True, ge=2200, le=6500)]
Finish = Literal["oak", "walnut", "stone", "concrete", "plaster", "sand"]


class RoomFinishes(Doc):
    floor_finish: Finish | None = Field(default=None, exclude_if=lambda v: v is None)
    wall_finish: Finish | None = Field(default=None, exclude_if=lambda v: v is None)
    ceiling_finish: Finish | None = Field(default=None, exclude_if=lambda v: v is None)


class RoomInterior(RoomFinishes):
    style: InteriorTheme
    brightness_pct: BrightnessPercent
    temperature_k: ColorTemperature


class LayoutDoc(Doc):
    schema_version: str
    floor_id: str | None = Field(default=None, exclude_if=lambda v: v is None)
    appearance: LayoutAppearance | None = Field(default=None, exclude_if=lambda v: v is None)
    # Key by stable space ID. Omit the empty map so older snapshot hashes remain valid.
    room_interiors: dict[str, RoomInterior] = Field(default_factory=dict, exclude_if=lambda v: not v)
    objects: list[LayoutObject] = []
    zones: list[Zone] = []
    staff: list[StaffAssignment] = []
    door_states: list[DoorState] = []
    min_aisle_m: float = Field(default=1.2, gt=0)
    dimensions: list[ClearanceDimension] = Field(default_factory=list)
    tour: TourRoute = Field(default_factory=list)
    aisle_paths: list[AislePath] = Field(default_factory=list, max_length=32, exclude_if=lambda v: not v)
    sightlines: list[Sightline] = Field(default_factory=list, max_length=32, exclude_if=lambda v: not v)

    def without_video_links(self) -> LayoutDoc:
        """서명된 영상 주소는 외부 공유와 보행 시뮬레이션에 필요하지 않다."""
        if not any(item.video_url for item in self.objects):
            return self
        return self.model_copy(update={"objects": [
            item.model_copy(update={"video_url": None}) if item.video_url else item for item in self.objects
        ]})


# 수요 --------------------------------------------------------------------------


class Bin(Doc):
    start: Clock
    end: Clock
    count: int = Field(ge=0)


class Arrival(Doc):
    gate_open: Clock
    official_start: Clock
    mode: Literal["free", "timed"] = "free"
    bins: list[Bin] = Field(min_length=1)
    group_size: dict[str, float]
    reentry_allowed: bool = False
    source: Source


class Departure(Doc):
    mode: Literal["bins"]
    bins: list[Bin] = Field(min_length=1)
    source: Source


class Profile(Doc):
    """참가자 유형(docs/05 B2). 박람회 바이어·일반 관람객·가족처럼 목적과 머무는 시간이 다른 집단입니다."""

    id: str
    share: float = Field(gt=0, le=1)
    speed_mps: Distribution
    visit_probability: dict[str, float]
    revisit_probability: float = 0.0
    rest_probability: float = 0.0
    patience_s: Distribution
    dwell_factor: float = Field(default=1, gt=0, le=4, exclude_if=lambda v: v == 1)
    source: Source
    label: str = ""
    # 머무는 시간(분). 있으면 퇴장 시각 = 도착 + 이 값이고, 없으면 퇴장 구간을 따릅니다.
    stay_min: Distribution | None = None
    # 시설 태그별 관심 배수. 유형 기본 방문 확률에 곱합니다(최대 1). 사용자가 직접 정한 시설 방문 확률에는 곱하지 않습니다.
    interests: dict[str, float] = {}
    # 세션 유형별 참석 배수(세션 참석 비율에 곱함)
    session_interest: dict[str, float] = {}
    # 들을 세션 수 상한. 넘게 고르면 그중 이만큼만 무작위로 남깁니다(부분 참석처럼 한두 세션만 듣는 유형). 없으면 제한 없음
    max_sessions: int | None = Field(default=None, ge=1, exclude_if=lambda v: v is None)
    # 갈 세션이 있으면 그 세션 집결 시각에 맞춰 도착하는 비율
    arrive_for_sessions: float = Field(default=0.0, ge=0, le=1)
    # 게이트가 열린 뒤 30분 안에 오는 비율(굿즈 줄, 자리 잡기). 세션에 맞춰 오는 것보다 먼저 정합니다.
    arrive_at_gate: float = Field(default=0.0, ge=0, le=1, exclude_if=lambda v: v == 0)
    # 일행 크기 분포. 없으면 입장 계획의 group_size를 씁니다.
    group_size: dict[str, float] | None = None
    # 갈 세션이 끝난 뒤 더 머무는 시간(분). 없으면 5–20분 균등. 공연처럼 끝나자마자 나가는 행사는 짧게 둡니다.
    after_session_min: Distribution | None = Field(default=None, exclude_if=lambda v: v is None)
    # 둘러볼 때 걷는 속도(평소 속도 대비). 목적지로 갈 때는 평소 속도로 걷습니다.
    browse_speed_factor: float = Field(default=0.65, gt=0, le=1)


class Itinerary(Doc):
    prefix: list[str] = []
    free_visit: bool = True
    suffix: list[str] = []
    # Only full rehearsals add a timed program after check-in. Keep old input hashes stable.
    event_minutes: int = Field(default_factory=int, ge=0, le=120, strict=True, exclude_if=lambda v: v == 0)
    event_room_id: str | None = Field(default=None, min_length=1, max_length=150, exclude_if=lambda v: v is None)


SessionKind = Literal["keynote", "performance", "workshop", "draw", "ceremony", "other"]
# 세션 유형별로 시작 몇 분 전부터 모이는지(현장 관찰 전 가정값, 보정 대상)
GATHER_DEFAULT_MIN: dict[str, float] = {"keynote": 15, "performance": 20, "workshop": 5, "draw": 10, "ceremony": 15, "other": 10}


class Program(Doc):
    """행사 타임라인의 세션. 무대·회의실 같은 개방형 시설에서 열립니다."""

    object_id: str
    start: Clock
    end: Clock
    attendance: float = Field(ge=0, le=1)
    source: Source
    title: str = ""
    kind: SessionKind = "performance"
    # 시작 몇 분 전부터 모이는지. None이면 유형별 기본값
    gather_min: float | None = Field(default=None, ge=0, le=120)
    # 정원. None이면 시설 영역에 설 수 있는 인원
    capacity: int | None = Field(default=None, gt=0)
    # 정원 초과 시: stand = 주변에 서서 봄, leave = 들어가지 못하고 다른 곳으로
    overflow: Literal["stand", "leave"] = "stand"
    # 끝난 뒤 먹거리·휴게로 가는 참석자 비율
    after_food: float = Field(default=0.0, ge=0, le=1)


class BreakWindow(Doc):
    """점심·휴식 시간. 이 시간에 참가자 일부가 먹거리·휴게 시설을 찾습니다."""

    label: str = "점심"
    start: Clock
    end: Clock
    share: float = Field(ge=0, le=1)
    source: Source = "estimated"


class Discovery(Doc):
    """시야 기반 발견(docs/05 B3). 켜면 부스는 미리 정한 행선지가 아니라, 보였을 때 멈추고 들어갈지 정합니다.

    방문 확률(visit_probability)은 "눈에 띄었을 때 들를 확률"이 됩니다. 정면 3m 부스가 처음 보이면
    stop_base 확률로 멈춰 보고, 멈춘 사람 중 visit_probability / stop_base 비율이 들어갑니다.
    그래서 잘 보이는 곳의 부스는 기존 방문 확률을 거의 그대로 얻고, 가려진 부스는 덜 방문됩니다.
    stop_base가 방문 확률보다 작으면 멈춘 사람이 모두 들어가 방문이 stop_base로 깎이므로, 기본값은
    부스 기본 방문 확률(0.6)보다 크게 둡니다(현장 관찰 전 가정값).
    """

    enabled: bool = True
    view_range_m: float = Field(default=15.0, gt=0, le=60)
    view_angle_deg: float = Field(default=120.0, gt=0, le=360)
    stop_base: float = Field(default=0.8, gt=0, le=1)
    glance_min_s: float = Field(default=3.0, ge=0)
    glance_max_s: float = Field(default=10.0, ge=0)
    # 이 높이 이상인 시설물·기둥이 시야를 가립니다(눈높이).
    eye_height_m: float = Field(default=1.5, gt=0)
    # 볼 곳을 다 본 뒤 근처 통로를 거니는 횟수(사람마다 이 범위에서 정함). 시간 예산(B2) 전 임시 가정값
    browse_legs_min: int = Field(default=4, ge=0)
    browse_legs_max: int = Field(default=10, ge=0)
    types: list[str] = ["booth", "photo_zone"]
    source: Source = "default"


class DemandPlan(Doc):
    schema_version: str
    total_participants: int = Field(gt=0)
    arrival: Arrival
    departure: Departure
    profiles: list[Profile] = Field(min_length=1)
    itinerary: Itinerary = Itinerary()
    programs: list[Program] = []
    breaks: list[BreakWindow] = []
    discovery: Discovery | None = None

    @model_validator(mode="after")
    def _totals_match(self) -> DemandPlan:
        for name, bins in (("arrival", self.arrival.bins), ("departure", self.departure.bins)):
            if sum(b.count for b in bins) != self.total_participants:
                raise ValueError(f"{name} 구간 인원 합이 total_participants와 다릅니다")
        if abs(sum(p.share for p in self.profiles) - 1.0) > 1e-6:
            raise ValueError("프로필 share 합은 1이어야 합니다")
        if abs(sum(self.arrival.group_size.values()) - 1.0) > 1e-6:
            raise ValueError("group_size 확률 합은 1이어야 합니다")
        return self
