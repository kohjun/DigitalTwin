"""Authored, publicly distributable starter spaces. Geometry and layout use the editor's native schema."""

from functools import cache
import io
import math

import ezdxf

from edt_domain.building import BuildingTour, build_tour, building_glb
from edt_domain.mesh import build_glb
from edt_domain.layout_report import validate_layout
from edt_domain.schema import AislePath, CircleFootprint, ClearanceDimension, FixedObject, Floor, FloorSlope, FloorZone, LayoutDoc, LayoutObject, Opening, RectFootprint, Space, Swing, TourStop, VenueGeometry
from edt_domain.walkthrough import WalkthroughDoc, build_walkthrough
from edt_domain.schema import Sightline, SightPoint, SurveyReference, TerrainSurvey, VerticalLink
from edt_domain.terrain import triangulate_survey
from edt_domain.sightlines import SightResult, measure_sightlines
from pydantic import BaseModel, Field

from .event_models import Layout, LayoutRevision
from .models import Venue, VenueVersion
from .floor_plans import FloorBrief, floor_geometry
from .example_trials import PRESETS, ExampleTrial, adjusted_layout, checked_value, reading


class DesignExample(BaseModel):
    name: str
    has_trial: bool = False
    layout: LayoutDoc
    walkthrough: WalkthroughDoc
    floors: list[FloorBrief]
    has_building_tour: bool = False
    sightlines: list[SightResult] = Field(default_factory=list, exclude_if=lambda value: not value)


class ExampleSummary(BaseModel):
    has_trial: bool = False
    has_building_tour: bool = False
    slug: str
    name: str
    venue_type: str
    area_m2: float
    description: str


def footprint(x: float, y: float, w: float, d: float, rotation: float = 0) -> RectFootprint:
    return RectFootprint(shape="rect", center=(x, y), size=(w, d), rotation_deg=rotation)


def terrace_geometry() -> VenueGeometry:
    hall = Space(id="hall", name="가든 홀", kind="hall", boundary=[(0, 0), (9, 0), (9, 8), (0, 8)],
                 ceiling_m=3.6, clear_height_m=3.4, source="drawing")
    garden = Space(id="terrace", name="정원 테라스", kind="outdoor", boundary=[(9.16, 0), (15.16, 0), (15.16, 8), (9.16, 8)],
                   ceiling_m=0, clear_height_m=0, source="drawing")
    doors = [
        Opening(id="entrance", kind="door", space_id="hall", edge_index=0, offset_m=2, width_m=1.8,
                height_m=2.2, connects_to="outside", roles=["main_entrance", "exit"], passable=True, source="drawing"),
        Opening(id="patio", kind="door", space_id="hall", edge_index=1, offset_m=2.4, width_m=3.2,
                height_m=2.5, connects_to="terrace", passable=True, source="drawing"),
    ]
    fence = FixedObject(id="garden_fence", kind="fence", footprint=footprint(15, 4, .12, 7.8),
                        height_m=1.05, mobility="fixed", source="drawing")
    deck = FloorZone(id="terrace-deck", kind="테라스 데크", level_m=0.15, walkable=True,
                     boundary=[(10, 6.2), (11.8, 6.2), (11.8, 7.8), (10, 7.8)], source="drawing")
    floor = Floor(id="ground", name="지상층", elevation_m=0, spaces=[hall, garden], openings=doors,
                  fixed_objects=[fence], floor_zones=[deck])
    return VenueGeometry(schema_version="1.0", units="m", origin_note="홀 남서쪽 모서리", floors=[floor])


def prop(key, label, preset, position, size, h, angle=0, blocks=True, support_zone_id=None):
    seats = {"chair_wood": 1, "banquet_chair": 1, "sofa_3seat": 3, "terrace_bench": 3}.get(preset, 0)
    return LayoutObject(id=key, type="prop", label=label, model_preset=preset, height_m=h, seat_count=seats,
                        blocks_walking=blocks, support_zone_id=support_zone_id, footprint=footprint(*position, *size, angle))


def terrace_layout() -> LayoutDoc:
    items = [prop("sofa", "라운지 소파", "sofa_3seat", (2.3, 6.6), (1.8, .78), .78),
             prop("bench", "테라스 벤치", "terrace_bench", (12.7, 5.8), (1.65, .57), .8),
             prop("plant", "테라스 화분", "plant_tall", (11, 6.8), (.55, .55), 1.55).model_copy(
                 update={"support_zone_id": "terrace-deck"})]
    for i, x in enumerate((3.4, 6.8)):
        items.append(prop(f"table_{i}", "우드 테이블", "table_party", (x, 3.8), (1.6, .8), .75))
        for j, (y, yaw) in enumerate(((3.02, 180), (4.58, 0))):
            items.append(prop(f"chair_{i}_{j}", "우드 체어", "chair_wood", (x, y), (.46, .48), .82, yaw))
    return LayoutDoc(schema_version="1.0", objects=items, tour=[
        TourStop(label="홀 입구", pos=(2.5, 1.1), heading_deg=57, pitch_deg=-4),
        TourStop(label="정원 테라스", pos=(10.5, 3.5), heading_deg=40, pitch_deg=-8),
    ], aisle_paths=[
        AislePath(id="patio_approach", label="홀에서 테라스로", points=[(8.1, 4), (12, 4)]),
    ], dimensions=[
        ClearanceDimension(id="between_tables", label="홀 테이블 사이", object_id="table_0", target_kind="object", target_id="table_1"),
    ])


def hotel_banquet():
    def table(key, name, preset, x, y, diameter, height):
        return LayoutObject(id=key, type="table", label=name, model_preset=preset,
                            footprint=CircleFootprint(shape="circle", center=(x, y), radius_m=diameter / 2),
                            height_m=height, seat_count=0, blocks_walking=True)

    items = []
    for number, (x, y) in enumerate(((2.45, 4.8), (6.25, 5.3)), start=1):
        items.append(table(f"round_{number}", f"연회 원탁 {number}", "banquet_round", x, y, 1.8, .75))
        for seat in range(6):
            angle = math.tau * (seat + .5) / 6
            center = (round(x + 1.22 * math.cos(angle), 3), round(y + 1.22 * math.sin(angle), 3))
            items.append(prop(f"seat_{number}_{seat+1}", f"{number}번 원탁 의자 {seat+1}", "banquet_chair",
                              center, (.46, .50), .88, round(math.degrees(angle) - 90)))
    for number, y in enumerate((2.25, 5.75), start=1):
        items.append(table(f"cocktail_{number}", f"테라스 칵테일 테이블 {number}", "table_high_round", 12.5, y, .7, 1.08))
    return terrace_geometry(), LayoutDoc(schema_version="1.0", objects=items, tour=[
        TourStop(label="연회장 입구", pos=(1.05, 1.65), heading_deg=66, pitch_deg=-14),
        TourStop(label="테라스 리셉션", pos=(10.25, 4), heading_deg=34, pitch_deg=-9),
    ], dimensions=[
        ClearanceDimension(id="round_spacing", label="두 원탁 상판 사이", object_id="round_1", target_kind="object", target_id="round_2"),
    ], aisle_paths=[AislePath(id="service_aisle", label="연회장 중앙 서비스 통로", points=[(4.5, 2.6), (4.5, 6.8)])])


def space(key, name, kind, x, y, width, depth, height):
    return Space(id=key, name=name, kind=kind, boundary=[(x,y), (x+width,y), (x+width,y+depth), (x,y+depth)],
                 ceiling_m=height, clear_height_m=height, source="drawing")


def entrance(owner, width, offset):
    return Opening(id="entrance", kind="door", space_id=owner, edge_index=0, offset_m=offset,
                   width_m=width, height_m=2.2, roles=["main_entrance", "exit"], passable=True,
                   connects_to="outside", source="drawing")


def ground_floor(spaces, openings, floor_zones=None):
    floor = Floor(id="ground", name="지상층", elevation_m=0, spaces=spaces, openings=openings, floor_zones=floor_zones or [])
    return VenueGeometry(schema_version="1.0", units="m", origin_note="부지 남서쪽 모서리", floors=[floor])


def apartment():
    living = space("living", "거실과 식사 공간", "living", 0, 0, 5.4, 5, 2.6)
    bedroom = space("bedroom", "침실", "bedroom", 5.56, 0, 3.6, 5, 2.6)
    doorway = Opening(id="bedroom_door", kind="door", space_id="living", edge_index=1, offset_m=.7,
                      width_m=.88, height_m=2.1, passable=True, connects_to="bedroom", source="drawing",
                      swing=Swing(hinge="start", direction="out_of_space"))
    geometry = ground_floor([living, bedroom], [entrance("living", .95, 1.2), doorway])
    items = [prop("bed", "패브릭 더블 침대", "platform_bed", (7.35, 3.6), (1.65, 2.12), .9),
             prop("sofa", "라운지 소파", "sofa_3seat", (1.5, 4.3), (1.8, .78), .78),
             prop("dining", "우드 테이블", "table_party", (3.65, 2.4), (1.35, .75), .75),
             prop("chair_a", "우드 체어", "chair_wood", (3.65, 1.73), (.46,.48), .82, 180),
             prop("chair_b", "우드 체어", "chair_wood", (3.65, 3.07), (.46,.48), .82),
             prop("plant", "테라스 화분", "plant_tall", (4.8, 4.4), (.55,.55), 1.55)]
    return geometry, LayoutDoc(schema_version="1.0", objects=items)


def gymnasium():
    gym = space("gym", "실내 연습 체육관", "gym", 0, 0, 16, 22, 7)
    geometry = ground_floor([gym], [entrance("gym", 2.2, 1.5)])
    items = [prop("court", "다목적 연습 코트", "practice_court", (8,11), (10,16), .018, blocks=False),
             prop("hoop_a", "남측 이동식 농구대", "portable_hoop", (8,1.95), (1.55,1.88), 3.825, 180),
             prop("hoop_b", "북측 이동식 농구대", "portable_hoop", (8,20.05), (1.55,1.88), 3.825)]
    for i, y in enumerate((7, 11, 15)):
        items.append(prop(f"bench_{i}", "선수 벤치", "terrace_bench", (14.45,y), (1.65,.57), .8, 90))
    items.append(prop("scoreboard", "이동식 점수판", "portable_scoreboard", (13.65,11), (1.38,.58), 1.6, 90))
    target = SightPoint(object_id="court", height_m=.15)
    lines = [Sightline(id="center_view", label="중앙 벤치 가운데 자리", observer=SightPoint(object_id="bench_1", height_m=1.15), target=target),
             Sightline(id="north_view", label="북측 벤치 끝자리", observer=SightPoint(object_id="bench_2", offset_m=(.55,0), height_m=1.15), target=target)]
    return geometry, LayoutDoc(schema_version="1.0", objects=items, sightlines=lines)


def garden_market():
    plaza = space("plaza", "정원 장터", "outdoor", 0, 0, 16, 12, 0)
    geometry = ground_floor([plaza], [entrance("plaza", 3, 6.5)])
    items = []
    for i, x in enumerate((3.2, 8, 12.8)):
        items.append(prop(f"stall_{i}", "차양 마켓 가판대", "market_stall", (x,9.6), (2.4,1.38), 2.55))
    for i, x in enumerate((3, 13)):
        items.append(prop(f"bench_{i}", "테라스 벤치", "terrace_bench", (x,4), (1.65,.57), .8))
        items.append(prop(f"plant_{i}", "테라스 화분", "plant_tall", (x,2.3), (.55,.55), 1.55))
    return geometry, LayoutDoc(schema_version="1.0", objects=items)


def garden_slope():
    garden = space("garden", "정원 산책로", "outdoor", 0, 0, 16, 8, 0)
    ramp = FloorZone(id="garden_ramp", kind="정원 경사로", boundary=[(4, 0), (10, 0), (10, 8), (4, 8)],
                     level_m=0, slope=FloorSlope(heading_deg=0, end_level_m=.6), walkable=True, source="drawing")
    deck = FloorZone(id="upper_deck", kind="전망 데크", boundary=[(10, 0), (16, 0), (16, 8), (10, 8)],
                     level_m=.6, walkable=True, source="drawing")
    geometry = ground_floor([garden], [entrance("garden", 2, 1.5)], [ramp, deck])
    items = [prop("ramp_planter", "산책로 화분", "plant_tall", (7, 6), (.5, .5), 1.55, support_zone_id=ramp.id),
             prop("west_bench", "입구 벤치", "terrace_bench", (2.3, 5.8), (1.65, .57), .8),
             prop("shade_plant", "입구 화분", "plant_tall", (1.0, 6.3), (.7, .7), 1.8),
             prop("view_bench", "전망 벤치", "terrace_bench", (12.7, 6.2), (1.65, .57), .8, support_zone_id=deck.id),
             prop("tea_table", "테라스 테이블", "table_party", (13.2, 1.8), (1.2, .7), .73, support_zone_id=deck.id),
             prop("tea_chair", "테라스 체어", "chair_wood", (13.2, .95), (.46, .48), .82, 180, support_zone_id=deck.id),
             prop("east_plant", "데크 화분", "plant_tall", (15.0, 6.2), (.65, .65), 1.7, support_zone_id=deck.id)]
    return geometry, LayoutDoc(schema_version="1.0", objects=items, tour=[
        TourStop(label="산책로 입구", pos=(2.5, 3.2), heading_deg=0, pitch_deg=-8),
        TourStop(label="전망 데크", pos=(11.2, 3.2), heading_deg=45, pitch_deg=-10)])


def hillside_garden():
    lawn = space("lawn", "언덕 정원", "outdoor", 0, 0, 16, 12, 0)
    boundary = [(0,0), (16,0), (16,12), (0,12)]
    points = [(0,0,0), (16,0,.12), (16,12,.52), (0,12,0), (2,6,0), (5,6,-.28),
              (8,6,.32), (11,6,1.20), (14,6,.54), (11,9,1.20), (5,9,-.16), (8,2,.12)]
    terrain = TerrainSurvey(points=points, faces=triangulate_survey(boundary, points))
    zone = FloorZone(id="hillside", kind="언덕 측량면", boundary=boundary, level_m=0, survey=terrain,
                     walkable=True, source="drawing")
    geometry = ground_floor([lawn], [entrance("lawn", 3, 4.5)], [zone])
    items = [prop("map", "정원 안내판", "trail_map", (2.0, 3.3), (1.22,.40), 1.69, 18, support_zone_id=zone.id),
             prop("crest_bench", "능선 벤치", "terrace_bench", (11,8), (1.65,.57), .80, 90, support_zone_id=zone.id),
             prop("east_bench", "동쪽 벤치", "terrace_bench", (13.8,9.4), (1.65,.57), .80, 25, support_zone_id=zone.id)]
    for i, (x,y) in enumerate([(3.4,8.2),(4.3,9.5),(5.9,9.1),(12.8,2.9),(13.8,3.7)]):
        items.append(prop(f"planter_{i}", "산책로 화분", "plant_tall", (x,y), (.6,.6), 1.55, support_zone_id=zone.id))
    return geometry, LayoutDoc(schema_version="1.0", objects=items, tour=[
        TourStop(label="산책로 입구", pos=(2,6), heading_deg=0, pitch_deg=-6),
        TourStop(label="정원 능선", pos=(11,6), heading_deg=155, pitch_deg=-11)])


def roof_house():
    home, downstairs = apartment()
    lower = home.floors[0]
    entry = space("entry_landing", "계단 아래 마당", "outdoor", 0, -2, 2.5, 2, 0)
    lower = lower.model_copy(update={"spaces": [*lower.spaces, entry], "openings": [
        lower.openings[0].model_copy(update={"id": "living_entry", "connects_to": entry.id, "roles": []}),
        *lower.openings[1:], entrance(entry.id, 1.4, .45)]})
    upper_landing = space("upper_landing", "계단 위 참", "outdoor", 7, -2, 2.16, 2, 0)
    stair_hall = space("landing", "옥상 출입실", "hall", 0, 0, 2.4, 5, 2.6)
    deck = space("roof_deck", "옥상 정원", "outdoor", 2.56, 0, 6.6, 5, 0)
    door = Opening(id="garden_door", kind="door", space_id="landing", edge_index=1, offset_m=1.1,
                   width_m=1.2, height_m=2.1, connects_to="roof_deck", passable=True, source="drawing")
    rails = [FixedObject(id=key, kind="fence", footprint=footprint(x, y, w, d), height_m=1.1,
                         mobility="fixed", source="drawing")
             for key, x, y, w, d in [("east_rail", 9.1, 2.5, .12, 5), ("north_rail", 5.8, 4.94, 6.48, .12),
                                     ("south_rail", 4.78, .06, 4.44, .12), ("landing_east_rail", 9.10, -1, .12, 2),
                                     ("landing_south_rail", 8.08, -1.94, 2.16, .12)]]
    roof = Floor(id="roof", name="옥상 정원", elevation_m=3.6, spaces=[stair_hall, deck, upper_landing],
                 openings=[entrance("landing", 1, .6), door], fixed_objects=rails)
    stair = VerticalLink(id="garden_stair", kind="stairs", from_floor=lower.id, to_floor=roof.id, width_m=1.3,
                         from_pos=(2.5, -1), to_pos=(7, -1), step_count=20, source="drawing")
    arrival = TourStop(label="외부 계단 입구", pos=(1.45, -1), heading_deg=0, pitch_deg=5)
    return (home.model_copy(update={"floors": [lower, roof], "vertical_links": [stair]}),
            downstairs.model_copy(update={"tour": [arrival, *downstairs.tour]}))


def roof_layout():
    items = [prop("garden_bench", "정원 벤치", "terrace_bench", (5.8, 4.25), (1.65, .57), .8),
             prop("garden_table", "야외 티 테이블", "table_party", (6.2, 2.2), (1.2, .7), .73),
             prop("garden_seat", "테라스 체어", "chair_wood", (6.2, 1.4), (.46, .48), .82, 180),
             prop("landing_plant", "계단참 식재", "plant_tall", (8.71, -1.0), (.50, .50), 1.8)]
    for i, (x, y) in enumerate(((3.6, 4.1), (8.35, 4.1), (8.35, .85))):
        items.append(prop(f"roof_plant_{i}", "정원 화분", "plant_tall", (x, y), (.55, .55), 1.4))
    return LayoutDoc(schema_version="1.0", floor_id="roof", objects=items, tour=[
        TourStop(label="정원 테라스 입구", pos=(3.14, .68), heading_deg=37, pitch_deg=-15),
        TourStop(label="정원 벤치 앞", pos=(4.1, 2.75), heading_deg=42, pitch_deg=-22)])


EXAMPLES = {item.slug: item for item in [
    ExampleSummary(slug="hall-terrace", name="가든 홀과 테라스", venue_type="mixed", area_m2=120,
                   description="연회 테이블과 테라스 벤치를 배치하고 실내외를 연결하는 문을 걸어서 통과합니다."),
    ExampleSummary(slug="hotel-banquet", name="호텔 연회와 테라스 리셉션", venue_type="mixed", area_m2=120,
                   description="12석 연회 원탁과 테라스 칵테일 테이블을 배치하고 중앙 서비스 통로의 폭을 확인합니다."),
    ExampleSummary(slug="two-room-home", name="거실과 침실이 있는 주택", venue_type="residential", area_m2=45,
                   description="침대와 식탁의 실측 치수를 바꾸며 침실 출입구와 거실 통로를 확인합니다."),
    ExampleSummary(slug="roof-house", name="옥상 정원이 있는 주택", venue_type="residential", area_m2=99.32,
                   description="거실 앞 마당에서 외부 계단 20단을 올라 표고 3.60m의 옥상 정원과 전망 벤치를 둘러봅니다."),
    ExampleSummary(slug="practice-gym", name="실내 연습 체육관", venue_type="sport", area_m2=352,
                   description="선수 벤치에서 코트 중앙을 확인하고, 이동식 점수판의 위치를 바꿔 가려지는 자리를 비교합니다."),
    ExampleSummary(slug="garden-market", name="야외 정원 장터", venue_type="outdoor", area_m2=192,
                   description="차양 가판대와 휴식 좌석을 배치해 출입구부터 각 점포까지의 통로를 비교합니다."),
    ExampleSummary(slug="garden-slope", name="경사 산책로와 전망 데크", venue_type="outdoor", area_m2=128,
                   description="수평 길이 6m의 정원 경사로를 따라 60cm 높은 전망 데크까지 걸으며 집기의 설치 높이를 확인합니다."),
    ExampleSummary(slug="hillside-garden", name="능선과 낮은 뜰이 있는 정원", venue_type="outdoor", area_m2=192,
                   description="12개 지점의 높이로 만든 정원입니다. 낮은 뜰에서 능선까지 걷고 전망 벤치의 설치 높이를 확인합니다."),
]}


@cache
def example_documents(slug):
    if slug == "hall-terrace":
        return terrace_geometry(), terrace_layout()
    return {"hotel-banquet": hotel_banquet, "two-room-home": apartment, "roof-house": roof_house,
            "practice-gym": gymnasium, "garden-market": garden_market, "garden-slope": garden_slope,
            "hillside-garden": hillside_garden}[slug]()


def has_building_tour(slug: str) -> bool:
    return any(link.from_pos for link in example_documents(slug)[0].vertical_links)


@cache
def public_example(slug="hall-terrace", floor_id: str | None = None, trial_cm: int | None = None) -> DesignExample:
    geometry, layout = example_documents(slug)
    selected = floor_geometry(geometry, floor_id)
    if slug == "roof-house" and floor_id == "roof":
        layout = roof_layout()
    if trial_cm is not None:
        layout = adjusted_layout(slug, trial_cm, selected, layout)
    walk = build_walkthrough(selected, layout)
    return DesignExample(name=EXAMPLES[slug].name, layout=layout, walkthrough=walk, has_trial=slug in PRESETS,
                         sightlines=measure_sightlines(selected.floors[0], layout, walk.closed_doors),
                         has_building_tour=has_building_tour(slug),
                         floors=[FloorBrief.model_validate(f, from_attributes=True) for f in geometry.floors])


@cache
def _trial_data(slug: str, value: int):
    geometry, base = example_documents(slug)
    doc = adjusted_layout(slug, value, geometry, base)
    return doc, validate_layout(geometry, doc, require_portals=False)


def public_trial(slug: str, trial_cm: int | None) -> ExampleTrial:
    value = checked_value(slug, trial_cm)
    control = PRESETS[slug].control
    layout, report = _trial_data(slug, value)
    _, original = _trial_data(slug, control.initial_cm)
    geometry, _ = example_documents(slug)
    return ExampleTrial(name=EXAMPLES[slug].name, adjustment=PRESETS[slug].adjustment,
                        floor=geometry.floors[0], layout=layout, report=report,
                        control=control, value_cm=value, reading=reading(control, report), initial_reading=reading(control, original))


@cache
def hall_source_dxf() -> bytes:
    """An authored 12 × 8 m hall drawn in centimetres, at a nonzero CAD world origin."""
    cad = ezdxf.new("R2010", units=ezdxf.units.CM)
    for layer, color in (("A-WALL", 7), ("A-DOOR", 3), ("COLUMN", 8), ("TEXT", 7), ("PLAN-BOUNDARY", 8)):
        cad.layers.new(layer, dxfattribs={"color": color})
    cad.layers.get("PLAN-BOUNDARY").off()
    cad.styles.new("GROUNDPLAN", dxfattribs={"font": "malgun.ttf"})
    model = cad.modelspace()
    x, y = 3250, -812
    corners = [(x, y), (x + 1200, y), (x + 1200, y + 800), (x, y + 800)]
    model.add_lwpolyline(corners, close=True, dxfattribs={"layer": "PLAN-BOUNDARY"})
    wall = [(x + 360, y), *corners[1:], corners[0], (x + 200, y)]
    for a, b in zip(wall, wall[1:]):
        model.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    door = cad.blocks.new("SINGLE-DOOR-160")
    door.units = ezdxf.units.CM
    door.add_line((0, 0), (0, 160))
    door.add_arc((0, 0), 160, 0, 90)
    model.add_blockref(door.name, (x + 200, y), dxfattribs={"layer": "A-DOOR"})
    model.add_lwpolyline([(x+890, y+530), (x+930, y+530), (x+930, y+570), (x+890, y+570)],
                         close=True, dxfattribs={"layer": "COLUMN"})
    for label, position, height in [("연회 홀", (x+540, y+400), 18), ("주출입구", (x+220, y+25), 7)]:
        model.add_text(label, dxfattribs={"insert": position, "height": height, "style": "GROUNDPLAN", "layer": "TEXT"})
    cad.set_modelspace_vport(height=1500, center=(x + 600, y + 400))
    data = io.StringIO()
    cad.write(data)
    return data.getvalue().encode("utf-8")


@cache
def public_model(slug="hall-terrace", floor_id: str | None = None) -> bytes:
    return build_glb(floor_geometry(example_documents(slug)[0], floor_id))


@cache
def public_building(slug):
    geometry, _ = example_documents(slug)
    return build_tour(geometry, {f.id: public_example(slug, f.id).layout for f in geometry.floors})


@cache
def public_building_model(slug):
    return building_glb(example_documents(slug)[0])


def new_project(slug, trial_cm: int | None = None) -> tuple[Venue, VenueVersion, list[Layout]]:
    example = public_example(slug, trial_cm=trial_cm)
    meta = EXAMPLES[slug]
    venue = Venue(name=example.name, venue_type=meta.venue_type, declared_area_m2=meta.area_m2, floor_count=len(example.floors))
    version = VenueVersion(number=1, geometry=example_documents(slug)[0].model_dump(mode="json"), editor={})
    if slug == "hillside-garden":
        # A synthetic grid origin for the team's downloadable practice survey.
        ref = SurveyReference(crs="EPSG:5179", anchor=(1000000, 2000000), local_m=(0, 0), rotation_deg=0)
        version.editor = {"survey_reference": ref.model_dump(mode="json")}
    venue.versions.append(version)
    layouts = []
    for floor in example.floors:
        doc = public_example(slug, floor.id, trial_cm).layout
        layout = Layout(venue_version=version, name=f"{floor.name} 배치안 A" if len(example.floors) > 1 else "배치안 A")
        layout.revisions.append(LayoutRevision(number=0, doc=doc.model_dump(mode="json"), commands=[], actor={"kind": "user"}))
        layouts.append(layout)
    return venue, version, layouts
