import math

import pytest
from pydantic import ValidationError
from shapely.affinity import rotate
from shapely.geometry import GeometryCollection, LineString, Polygon, box

from edt_domain.aisle_paths import measure_paths
from edt_domain.schema import AislePath


def measure(region, points, minimum=1.2):
    path = AislePath(id="guest", label="고객 동선", points=points)
    return measure_paths([path], region, minimum)[0]


def test_width_is_independent_of_lateral_position_and_rotation():
    room = box(0, 0, 10, 2)
    for offset in (.1, 1, 1.8):
        route = LineString([(1, offset), (9, offset)])
        points = list(rotate(route, 31, origin=(0, 0)).coords)
        result = measure(rotate(room, 31, origin=(0, 0)), points, minimum=2)
        assert result.width_m == 2 and result.meets_minimum
        assert math.dist(result.left, result.right) == pytest.approx(2)


def test_small_taper_and_opposing_corner_tips_are_not_skipped():
    lower = Polygon([(4.999, 0), (5, 1.75), (5.001, 0)])
    upper = box(5, 3, 7, 5)
    result = measure(box(0, 0, 10, 5).difference(lower.union(upper)), [(1, 2), (9, 2)], minimum=1.5)
    assert result.width_m == 1.25 and result.meets_minimum is False
    assert result.at == pytest.approx((5, 2))
    assert result.along_m == 4


def test_two_obstacles_narrow_the_section_only_at_a_single_station():
    region = box(0, 0, 10, 5).difference(box(3, 0, 5, 1).union(box(5, 3, 7, 5)))
    result = measure(region, [(1, 2), (9, 2)])
    assert result.width_m == 2 and result.at == (5, 2)


def test_blocked_turn_reports_first_contact_in_travel_order():
    room = box(0, 0, 10, 6).difference(box(5, 2, 7, 4))
    forward = measure(room, [(1, 1), (2, 3), (8, 3)])
    reverse = measure(room, [(8, 3), (2, 3), (1, 1)])
    assert forward.status == reverse.status == "blocked" and forward.width_m is None
    assert forward.at == (5, 3) and forward.along_m == pytest.approx(math.sqrt(5) + 3)
    assert reverse.at == (7, 3) and reverse.along_m == 1
    assert measure(room, [(5, 2), (8, 3)]).along_m == 0
    assert measure(None, [(1, 1), (2, 2)]).status == "unavailable"


def test_bends_use_each_legs_normal_and_distance_from_first_point():
    region = box(0, 0, 10, 3).union(box(8, 0, 10, 9))
    result = measure(region, [(1, 1), (9, 1), (9, 8)])
    assert result.width_m == 2 and result.at[0] == 9
    assert result.along_m > 8 and result.left[1] == pytest.approx(result.right[1])


def test_clipping_remnants_are_not_walkable_surfaces():
    remnant = LineString([(3, 1), (5, 1)])
    region = GeometryCollection([box(0, 0, 3, 2), remnant])
    assert measure(region, [(1, 1), (2, 1)]).width_m == 2
    assert measure(region, [(1, 1), (4, 1)]).at == (3, 1)
    assert measure(remnant, [(3, 1), (4, 1)]).status == "unavailable"


@pytest.mark.parametrize("points", [[(1, 1)], [(1, 1), (1, 1)], [(0, 0), (float("inf"), 1)]])
def test_invalid_polyline_is_rejected(points):
    with pytest.raises(ValidationError):
        AislePath(id="a", label="통로", points=points)
