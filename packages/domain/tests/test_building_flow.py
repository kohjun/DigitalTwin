import math

import pytest
from edt_domain.building import build_tour
from edt_domain.building_flow import BuildingFlowGroup, BuildingFlowScenario, simulate_building_flow
from edt_domain.compiler import compile_space
from edt_domain.mesh import build_glb
from edt_domain.quality import MeasurementInput, assess
from edt_domain.schema import (
    DoorState,
    Floor,
    LayoutDoc,
    LayoutObject,
    Opening,
    RectFootprint,
    Space,
    VenueGeometry,
    VerticalLink,
)
from pydantic import ValidationError
from shapely.geometry import LineString, Point, box


def building(width=1.3, layouts=None, extra_links=(), xy=lambda x,y: (x,y)):
    floors = []
    for index, name in enumerate(("ground", "terrace", "roof")):
        x = index * 12
        site = Space(id=name, name=name, kind="outdoor", source="drawing", ceiling_m=0, clear_height_m=0,
                     boundary=[xy(x,0), xy(x+8,0), xy(x+8,6), xy(x,6)])
        floors.append(Floor(id=name, name=name, elevation_m=index*3, spaces=[site]))
    links = [
        VerticalLink(id="stair", kind="stairs", from_floor="ground", to_floor="terrace",
                     width_m=width, source="drawing", from_pos=xy(8,3), to_pos=xy(12,3), step_count=16),
        VerticalLink(id="ramp", kind="ramp", from_floor="terrace", to_floor="roof",
                     width_m=width, source="drawing", from_pos=xy(20,3), to_pos=xy(24,3)),
    ]
    venue = VenueGeometry(schema_version="1.0", units="m", origin_note="", floors=floors,
                          vertical_links=[*links, *extra_links])
    return build_tour(venue, layouts or {})


def group(**changes):
    return BuildingFlowGroup(**({"from_floor": "ground", "to_floor": "terrace", "from_pos": (8,3),
                                "to_pos": (12,3), "count": 1} | changes))


def run(tour, *groups, **speeds):
    return simulate_building_flow(tour, BuildingFlowScenario(groups=list(groups), **speeds))


def census(report):
    assert all(sum(getattr(s,key) for key in ("pending","walking","waiting","crossing","completed","unreachable"))
               == report.total for s in report.timeline)
    assert all(min(s.pending,s.walking,s.waiting,s.crossing,s.completed,s.unreachable) >= 0 for s in report.timeline)
    assert report.peak_queue == max(s.waiting for s in report.timeline)
    assert report.timeline[-1].completed == report.completed
    assert report.timeline[-1].unreachable == report.unreachable


def survey_xy(angle):
    cos = math.cos(math.radians(angle))
    sin = math.sin(math.radians(angle))
    return lambda x, y: (100.123456789 + x*cos - y*sin, 20.712345678 + x*sin + y*cos)


@pytest.mark.parametrize("angle", [1, 13, 33, 45, 71, 137])
def test_oblique_survey_keeps_measured_landings_and_physical_clearance(angle):
    xy = survey_xy(angle)
    tour = building(xy=xy)
    trip = group(from_pos=xy(7,3), to_pos=xy(13,3))
    result, = run(tour, trip).groups
    assert result.completed == 1
    assert result.route_m == pytest.approx(7, abs=.001)
    assert result.legs[1].points == [xy(8,3), xy(12,3)]
    cabinet = LayoutObject(id="partition", label="진열장", type="prop", height_m=2, blocks_walking=True,
                           footprint=RectFootprint(shape="rect", center=xy(16,3), size=(1,4.8), rotation_deg=angle))
    tour = building(xy=xy, layouts={"terrace": LayoutDoc(schema_version="1.0", floor_id="terrace", objects=[cabinet])})
    blocked = run(tour, group(from_pos=xy(7,3), to_floor="roof", to_pos=xy(25,3)))
    assert blocked.unreachable == 1


def test_diagonal_indoor_door_opening_and_closed_panel_survive_grid_cleanup():
    xy = survey_xy(71)
    halls = [Space(id=key, name=key, kind="hall", source="measured", ceiling_m=3, clear_height_m=3,
                   boundary=[xy(x,0), xy(x+4,0), xy(x+4,6), xy(x,6)]) for x, key in [(0,"front"),(4.16,"rear")]]
    door = Opening(id="inside", kind="door", space_id="front", edge_index=1, connects_to="rear", offset_m=2.4,
                   width_m=1.2, height_m=2.1, passable=True, source="measured")
    entry = door.model_copy(update={"id":"arrival", "edge_index":3, "connects_to":"outside", "roles":["main_entrance"]})
    exit_door = door.model_copy(update={"id":"exit", "space_id":"rear", "connects_to":"outside", "roles":["exit"]})
    venue = VenueGeometry(schema_version="1.0", units="m", origin_note="", floors=[
        Floor(id="ground", name="ground", elevation_m=0, spaces=halls, openings=[door,entry,exit_door])])
    open_plan = compile_space(venue)
    closed_plan = compile_space(venue, LayoutDoc(schema_version="1.0", door_states=[DoorState(opening_id=door.id, passable=False)]))
    front, rear = Point(xy(2,3)), Point(xy(6,3))
    assert open_plan.ok
    assert open_plan.walkable.covers(front) and open_plan.walkable.covers(rear)
    assert open_plan.clear.covers(LineString([xy(2,3), xy(6,3)]))
    arrivals, = [p for p in open_plan.portals if p.is_entry]
    exits, = [p for p in open_plan.portals if p.is_exit]
    assert arrivals.spawn_points and exits.exit_zones
    assert all(open_plan.clear.covers(Point(pos)) for pos in arrivals.spawn_points)
    assert all(open_plan.clear.covers(zone.representative_point()) for zone in exits.exit_zones)
    assert closed_plan.walkable.covers(front) != closed_plan.walkable.covers(rear)
    assert len(closed_plan.closed_doors) == 1
    dimensions = [MeasurementInput(target_ref=f"space/{hall.id}/edge/{edge}", measured_m=size)
                  for hall in halls for edge, size in enumerate((4,6))]
    quality, issues = assess(venue, dimensions)
    assert quality.tier == "basic" and not issues
    assert build_glb(venue).startswith(b"glTF")


def test_two_measured_flights_connect_three_floors_in_time_and_space():
    report = run(building(), group(to_floor="roof", from_pos=(4,3), to_pos=(28,3), count=2, start_s=3, end_s=15),
                 walk_speed_m_s=2, stairs_speed_m_s=1, ramp_speed_m_s=.5)
    result, = report.groups
    assert result.links == ["stair", "ramp"]
    assert [leg.length_m for leg in result.legs] == pytest.approx([4,5,8,5,4])
    assert [leg.points for leg in result.legs] == [[(4,3),(8,3)],[(8,3),(12,3)],[(12,3),(20,3)],
                                                  [(20,3),(24,3)],[(24,3),(28,3)]]
    assert result.route_m == pytest.approx(26)
    assert report.finish_s == pytest.approx(15+16/2+5+10)
    assert report.groups[0].wait_mean_s == 0
    assert [flight.entered for flight in report.links] == [2,2]
    assert report.timeline[0].pending == 2
    assert report.timeline[-1].pending == 0
    census(report)


def test_opposite_directions_share_the_flight_until_a_lane_clears():
    outward = group(count=2)
    back = group(from_floor="terrace", to_floor="ground", from_pos=(12,3), to_pos=(8,3), count=2)
    narrow = run(building(width=1.3), outward, back, stairs_speed_m_s=1, headway_s=1)
    # Both groups arrive together. On a single lane, release walkers alternately,
    # waiting for the preceding 5 m traverse to finish before each reversal.
    assert narrow.links[0].lanes == 1
    assert narrow.finish_s == 20
    assert narrow.links[0].peak_queue == narrow.peak_queue == 3
    assert narrow.links[0].max_wait_s == 15
    assert [g.wait_mean_s for g in narrow.groups] == [5,10]
    wide = run(building(width=1.4), outward, back, stairs_speed_m_s=1, headway_s=1)
    assert wide.links[0].lanes == 2
    assert wide.peak_queue == 2
    assert wide.finish_s == 6
    assert wide.groups[0].wait_mean_s == wide.groups[1].wait_mean_s == .5
    census(narrow)
    census(wide)


def test_layout_obstacles_shape_the_saved_route_and_unreachable_demand_stays_in_its_census():
    # A measured display covering the direct approach forces a turn on the terrace.
    fixture = LayoutObject(id="exhibit", label="전시대", type="prop", height_m=2, blocks_walking=True,
                           footprint=RectFootprint(shape="rect", center=(16,3), size=(2,2)))
    layout = LayoutDoc(schema_version="1.0", floor_id="terrace", objects=[fixture])
    tour = building(layouts={"terrace": layout})
    through = group(to_floor="roof", to_pos=(24,3))
    blocked = group(to_pos=(16,3), count=5, start_s=7, end_s=11)
    report = run(tour, through, blocked)
    route, unreachable = report.groups
    terrace_leg = next(leg for leg in route.legs if leg.from_floor == leg.to_floor == "terrace")
    assert terrace_leg.length_m > 8 and len(terrace_leg.points) > 2
    assert LineString(terrace_leg.points).distance(box(15,2,17,4)) >= .35-1e-7
    assert report.completed == 1 and report.unreachable == 5
    assert unreachable.reason and unreachable.finish_s is None
    assert unreachable.route_m == 0 and unreachable.legs == []
    assert report.links[0].entered == 1
    assert report == run(tour, through, blocked)
    census(report)
    all_blocked = run(tour, blocked)
    assert all_blocked.finish_s is None and all_blocked.completed == 0
    census(all_blocked)


def test_clearance_rejects_a_passage_narrower_than_a_walker():
    # Furniture leaves 0.60 m on either side, though the floor geometry stays connected.
    cabinet = LayoutObject(id="partition", label="진열장", type="prop", height_m=2,
                           footprint=RectFootprint(shape="rect", center=(16,3), size=(1,4.8)), blocks_walking=True)
    tour = building(layouts={"terrace": LayoutDoc(schema_version="1.0", floor_id="terrace", objects=[cabinet])})
    report = run(tour, group(to_floor="roof", to_pos=(24,3)))
    assert report.groups[0].reason and report.unreachable == 1
    assert all(link.entered == 0 for link in report.links)


def test_point_halfway_along_flight_is_not_a_horizontal_floor_origin():
    report = run(building(), group(from_pos=(9,3)))
    assert report.unreachable == 1 and report.links[0].entered == 0
    assert report.groups[0].reason


def test_alternate_flight_uses_the_measured_approach_and_requested_speeds():
    alternative = VerticalLink(id="side_ramp", kind="ramp", from_floor="ground", to_floor="terrace", width_m=1,
                               source="drawing", from_pos=(8,5), to_pos=(12,5))
    tour = building(extra_links=[alternative])
    # Groups walking directly onto the stairs face a longer floor approach to
    # the ramp. Only the scenario with slower stair travel should choose it.
    start = group(from_pos=(7,3), to_pos=(13,3))
    direct = run(tour, start, stairs_speed_m_s=1, ramp_speed_m_s=1)
    diverted = run(tour, start, stairs_speed_m_s=.2, ramp_speed_m_s=1)
    assert direct.groups[0].links == ["stair"]
    assert diverted.groups[0].links == ["side_ramp"]
    assert direct.groups[0].route_m < diverted.groups[0].route_m
    assert diverted.finish_s < 5/.2


def test_large_chart_keeps_exact_maximum_and_input_is_bounded():
    test_tour = building()
    report = run(test_tour, group(count=250), stairs_speed_m_s=1)
    assert report.peak_queue == 249
    assert len(report.timeline) <= 182
    assert report.timeline[0].waiting == 249
    census(report)
    with pytest.raises(ValidationError):
        BuildingFlowScenario(groups=[group(count=1000)] * 3)
    for bad in ({"end_s": -1}, {"start_s": 4, "end_s": 3}, {"from_pos": (math.nan, 0)}, {"count": True}):
        with pytest.raises(ValidationError):
            group(**bad)
    with pytest.raises(ValueError, match="층을 찾을"):
        run(test_tour, group(to_floor="missing"))
