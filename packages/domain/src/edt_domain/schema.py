"""공간·행사 문서 규격. docs/03-data-model.md를 코드로 옮긴 유일한 원본입니다."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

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


class FloorZone(Doc):
    id: str
    kind: str
    boundary: Ring
    level_m: float
    walkable: bool
    source: Source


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


class Floor(Doc):
    id: str
    name: str
    elevation_m: float
    spaces: list[Space]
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


class LayoutObject(Doc):
    id: str
    type: str
    label: str
    footprint: Footprint
    height_m: float
    blocks_walking: bool = True
    service: Service | None = None
    # 관심 태그(예: 업계, 체험, 먹거리, 굿즈). 참가자 유형의 관심 배수와 맞춰 방문 확률을 조정합니다.
    tags: list[str] = []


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
    passable: bool
    use: list[Literal["entry", "exit"]] | None = None


class Zone(Doc):
    """혼잡도를 따로 보고 싶은 영역입니다. 현장에서 인원을 세는 단위이기도 합니다. 겹쳐도 됩니다."""

    id: str = Field(min_length=1, max_length=60)
    label: str = Field(min_length=1, max_length=60)
    polygon: list[Point] = Field(min_length=3, max_length=200)


class LayoutDoc(Doc):
    schema_version: str
    objects: list[LayoutObject] = []
    zones: list[Zone] = []
    staff: list[StaffAssignment] = []
    door_states: list[DoorState] = []
    min_aisle_m: float = Field(default=1.2, gt=0)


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
    source: Source
    label: str = ""
    # 머무는 시간(분). 있으면 퇴장 시각 = 도착 + 이 값이고, 없으면 퇴장 구간을 따릅니다.
    stay_min: Distribution | None = None
    # 시설 태그별 관심 배수. 유형 기본 방문 확률에 곱합니다(최대 1). 사용자가 직접 정한 시설 방문 확률에는 곱하지 않습니다.
    interests: dict[str, float] = {}
    # 세션 유형별 참석 배수(세션 참석 비율에 곱함)
    session_interest: dict[str, float] = {}
    # 들을 세션 수 상한. 넘게 고르면 그중 이만큼만 무작위로 남깁니다(부분 참석처럼 한두 세션만 듣는 유형). 없으면 제한 없음
    max_sessions: int | None = Field(default=None, ge=1)
    # 갈 세션이 있으면 그 세션 집결 시각에 맞춰 도착하는 비율
    arrive_for_sessions: float = Field(default=0.0, ge=0, le=1)
    # 게이트가 열린 뒤 30분 안에 오는 비율(굿즈 줄, 자리 잡기). 세션에 맞춰 오는 것보다 먼저 정합니다.
    arrive_at_gate: float = Field(default=0.0, ge=0, le=1)
    # 일행 크기 분포. 없으면 입장 계획의 group_size를 씁니다.
    group_size: dict[str, float] | None = None
    # 갈 세션이 끝난 뒤 더 머무는 시간(분). 없으면 5–20분 균등. 공연처럼 끝나자마자 나가는 행사는 짧게 둡니다.
    after_session_min: Distribution | None = None
    # 둘러볼 때 걷는 속도(평소 속도 대비). 목적지로 갈 때는 평소 속도로 걷습니다.
    browse_speed_factor: float = Field(default=0.65, gt=0, le=1)


class Itinerary(Doc):
    prefix: list[str] = []
    free_visit: bool = True
    suffix: list[str] = []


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
