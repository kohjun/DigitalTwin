import pytest
from shapely.geometry import Point

from edt_domain.geometry import support_height, surface_above, surface_level
from edt_domain.schema import CircleFootprint, FloorZone, RectFootprint, TerrainSurvey
from edt_domain.terrain import triangulate_survey


def surveyed(boundary, points):
    survey = TerrainSurvey(points=points, faces=triangulate_survey(boundary, points))
    return FloorZone(
        id="lawn", kind="정원", boundary=boundary, level_m=0, survey=survey, walkable=True, source="measured"
    )


def test_support_and_clearance_across_several_faces():
    boundary = [(0, 0), (2, 0), (2, 2), (0, 2)]
    zone = surveyed(boundary, [(*p, 0) for p in boundary] + [(1, 1, 1)])
    assert zone.height_range == (0, 1)
    assert surface_level(zone, (0.7, 0.5)) == pytest.approx(0.5)
    assert surface_above(zone, 0.5).area == pytest.approx(1)
    assert support_height(
        zone, CircleFootprint(shape="circle", center=(0.5, 0.5), radius_m=0.2)
    ) == pytest.approx(0.5 + 0.2 / 2**0.5)
    assert support_height(
        zone, RectFootprint(shape="rect", center=(0.5, 0.5), size=(0.2, 0.2), rotation_deg=45)
    ) == pytest.approx(0.5 + 0.1 / 2**0.5)
    assert support_height(zone, RectFootprint(shape="rect", center=(0.9, 1), size=(0.3, 0.3))) == 1
    # Previously published triangle connectivity survives a JSON round trip.
    assert FloorZone.model_validate_json(zone.model_dump_json()) == zone


def test_concave_survey_boundary_and_integrity():
    boundary = [(0, 0), (6, 0), (6, 1), (2, 1), (2, 5), (0, 5)]
    points = [(x, y, x / 10 - y / 10) for x, y in [*boundary, (1, 2), (2, 3), (3, 0), (4, 0.6)]]
    zone = surveyed(boundary, points)
    assert surface_level(zone, (1, 4)) == pytest.approx(-0.3)
    assert not surface_above(zone, -2).covers(Point(4, 3))
    with pytest.raises(ValueError, match="경계 밖"):
        triangulate_survey(boundary, [*points, (4, 3, 4)])
    with pytest.raises(ValueError, match="중복"):
        triangulate_survey(boundary, [*points, (1, 2, 1)])
    with pytest.raises(ValueError, match="모서리"):
        triangulate_survey(boundary, points[1:])
    data = zone.model_dump()
    data["survey"]["faces"].pop()
    with pytest.raises(ValueError, match="측량"):
        FloorZone.model_validate(data)
