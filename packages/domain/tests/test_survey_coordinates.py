import pytest

from edt_domain.schema import SiteSurveyDraft, SurveyDraft, SurveyReference
from edt_domain.survey_coordinates import SiteGrid, preview_site, preview_survey, survey_csv


@pytest.mark.parametrize(("crs", "longitude", "east", "north"), [
    ("EPSG:5179", 127.5, 1000000, 2000000), ("EPSG:5186", 127, 200000, 600000),
])
def test_projection_origin_and_rotated_tie_point(crs, longitude, east, north):
    ref = SurveyReference(crs=crs, anchor=(east, north), local_m=(-5, 3), rotation_deg=90)
    grid = SiteGrid(ref)
    assert grid.to_local((longitude, 38), "EPSG:4326") == pytest.approx((-5, 3), abs=1e-7)
    assert grid.to_local((east + 10, north + 4), crs) == pytest.approx((-1, -7))
    assert grid.from_local((-1, -7), crs) == pytest.approx((east + 10, north + 4), abs=1e-7)
    assert grid.from_local((-5, 3), "EPSG:4326") == pytest.approx((longitude, 38), abs=1e-9)


def test_corner_matching_and_project_height_round_trip():
    ref = SurveyReference(crs="EPSG:4326", anchor=(127.5, 38), local_m=(0, 0), rotation_deg=0)
    frame = {"crs": "EPSG:5179", "reference": ref}
    boundary = [(0, 0), (10, 0), (0, 8)]
    raw = [(1000000.009, 2000000, 0), (1000010, 2000000, 2), (1000000, 2000008, -.2)]
    preview = preview_survey(SurveyDraft(boundary=boundary, points=raw, frame=frame))
    assert [p[:2] for p in preview.points] == boundary
    assert preview.max_corner_adjustment_m == pytest.approx(.009)
    csv = survey_csv(preview.points, ref, "EPSG:4326", 12.5).splitlines()
    assert csv[0] == "lon,lat,z"
    stations = [tuple(map(float, line.split(","))) for line in csv[1:]]
    assert stations[0] == (127.5, 38, 12.5)
    result = preview_survey(SurveyDraft(boundary=boundary, points=stations, frame={**frame, "crs": "EPSG:4326"}))
    assert result.points[-1] == (0, 8, 12.3)
    for invalid in [[*raw, (1000000.01, 2000000, 1)], [(1000000.021, 2000000, 0), *raw[1:]]]:
        with pytest.raises(ValueError, match="모서리 1"):
            preview_survey(SurveyDraft(boundary=boundary, points=invalid, frame=frame))
    with pytest.raises(ValueError, match="좌표"):
        SiteGrid(ref).to_local((38, 127.5), "EPSG:4326")


@pytest.mark.parametrize("boundary", [[(0,0),(16,0),(16,12),(0,12)], [(1,1),(8,4),(2,11)]])
def test_gps_export_reimports_stations_along_boundary_edges(boundary):
    ref = SurveyReference(crs="EPSG:5179", anchor=(1000000,2000000), local_m=(0,0), rotation_deg=38)
    midpoint = tuple((a+b)/2 for a,b in zip(boundary[0], boundary[1]))
    points = [(*p, i/10) for i,p in enumerate([*boundary, midpoint])]
    rows = survey_csv(points, ref, "EPSG:4326", 0).splitlines()[1:]
    draft = SurveyDraft(boundary=boundary, points=[tuple(map(float, row.split(","))) for row in rows],
                        frame={"reference": ref, "crs": "EPSG:4326"})
    survey = preview_survey(draft)
    assert survey.points[-1] == pytest.approx(points[-1], abs=.00005)
    assert survey.max_edge_adjustment_m < .00005


def test_new_site_uses_field_perimeter_order_and_exports_it_separately_from_interior_points():
    pts = [(7, 9, .3), (0, 0, 0), (0, 14, .2), (10, 14, .3), (10, 8, .4), (18, 8, .3), (18, 0, .1)]
    draft = SiteSurveyDraft(points=pts, boundary_indices=[1,2,3,4,5,6])
    site = preview_site(draft)
    assert site.area_m2 == 204
    assert site.boundary == [(0,0),(18,0),(18,8),(10,8),(10,14),(0,14)]
    assert site.survey.points == pts
    rows = survey_csv(site.survey.points, None, "local", 5, site.boundary).splitlines()
    assert rows[0] == "role,x,y,z"
    assert [r.split(",")[0] for r in rows[1:]] == ["boundary"]*6 + ["interior"]
    assert rows[-1].endswith(",5.300000000")
    for indices in ([1,2,7], [1,1,2], [1,3,6,2]):
        with pytest.raises(ValueError, match="경계"):
            preview_site(draft.model_copy(update={"boundary_indices":indices}))
    with pytest.raises(ValueError, match="경계 밖"):
        preview_site(draft.model_copy(update={"points":[(16,12,.3), *pts[1:]]}))
