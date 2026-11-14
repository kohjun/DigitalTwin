import io
import json
from pathlib import Path

import numpy as np
import pytest
import trimesh
from edt_domain.compiler import compile_space
from edt_domain.mesh import build_glb
from edt_domain.quality import (
    Calibration,
    Confirmations,
    EditorState,
    MeasurementInput,
    assess,
    resolve_target,
)
from edt_domain.schema import Floor, VenueGeometry

CASE = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


@pytest.fixture
def venue():
    return VenueGeometry.model_validate(json.loads((CASE / "venue.json").read_text(encoding="utf-8")))


def measure(ref, value):
    return MeasurementInput(target_ref=ref, measured_m=value)


BASIC = [measure("space/sp_hall/edge/0", 20.0), measure("space/sp_hall/edge/1", 15.0)]
STANDARD = [
    *BASIC,
    measure("space/sp_hall/ceiling", 5.0),
    measure("space/sp_lobby/ceiling", 2.7),
    measure("opening/op_street/width", 2.0),
    measure("opening/op_main/width", 2.0),
    measure("opening/op_exit_e/width", 2.0),
    measure("span/1,6,1,9", 3.0),
]


def test_no_measurements_means_no_tier(venue):
    assert assess(venue, [])[0].tier is None


def test_two_axes_and_entrance_reach_basic(venue):
    assert assess(venue, BASIC)[0].tier == "basic"


def test_parallel_edges_alone_do_not_count_as_both_axes(venue):
    parallel = [measure("space/sp_hall/edge/0", 20.0), measure("space/sp_hall/edge/2", 20.0)]
    assert assess(venue, parallel)[0].tier is None


def test_outer_dimensions_across_the_hall_count_as_both_axes(venue):
    # 도면 전체 치수: 벽(0.2m) 바깥면 사이 20.4m x 15.4m
    outer = [measure("span/-0.2,-0.2,20.2,-0.2", 20.4), measure("span/20.2,-0.2,20.2,15.2", 15.4)]
    report, issues = assess(venue, outer)
    assert report.tier == "basic"
    assert issues == []


def test_spans_that_do_not_frame_the_hall_are_not_axes(venue):
    corridor = measure("span/1,6,1,9", 3.0)  # 일부 구간
    with_lobby = measure("span/-4.2,-0.2,20.2,-0.2", 24.4)  # 옆 실(로비)까지 덮음
    far_away = measure("span/0,-5,20,-5", 20.0)  # 공간에서 5m 떨어진 선
    height = measure("span/20.2,-0.2,20.2,15.2", 15.4)
    for wrong in (corridor, with_lobby, far_away):
        assert assess(venue, [wrong, height])[0].tier is None


def test_complete_inputs_reach_standard(venue):
    editor = EditorState(confirmations=Confirmations(fixtures_reviewed=True))
    report, issues = assess(venue, STANDARD, editor)
    assert report.tier == "standard"
    assert issues == []


def test_host_must_confirm_fixtures_for_standard(venue):
    assert assess(venue, STANDARD)[0].tier == "basic"


def test_residual_over_tolerance_blocks_standard(venue):
    editor = EditorState(confirmations=Confirmations(fixtures_reviewed=True))
    wrong = [m if m.target_ref != "opening/op_main/width" else measure(m.target_ref, 1.8) for m in STANDARD]
    report, issues = assess(venue, wrong, editor)
    assert report.tier == "basic"
    assert [i.code for i in issues] == ["G-04"]


def test_tolerance_is_larger_of_5cm_and_one_percent(venue):
    within_percent = assess(venue, [measure("space/sp_hall/edge/0", 20.15)])[0].residuals[0]
    over_percent = assess(venue, [measure("space/sp_hall/edge/0", 20.25)])[0].residuals[0]
    within_5cm = assess(venue, [measure("opening/op_main/width", 2.04)])[0].residuals[0]
    assert (within_percent.ok, over_percent.ok, within_5cm.ok) == (True, False, True)


def test_unknown_target_is_reported_not_crashed(venue):
    assert resolve_target(venue, "opening/nope/width") is None
    assert assess(venue, [measure("opening/nope/width", 1.0)])[0].residuals[0].ok is False


def test_skewed_plan_photo_warns():
    editor = EditorState(
        calibrations=[
            Calibration(p1=(0, 0), p2=(1000, 0), real_m=10.0),
            Calibration(p1=(0, 0), p2=(0, 1000), real_m=10.5),
        ]
    )
    empty = VenueGeometry(
        schema_version="1.0", units="m", origin_note="", floors=[Floor(id="f", name="1F", elevation_m=0, spaces=[])]
    )
    assert "G-05" in [i.code for i in assess(empty, [], editor)[1]]
    assert compile_space(empty).errors[0].code == "G-01"


def test_glb_has_expected_size_and_y_up_axes(venue):
    scene = trimesh.load(io.BytesIO(build_glb(venue)), file_type="glb")
    assert {"floor", "walls", "columns", "ceiling"} <= set(scene.geometry)
    low, high = scene.bounds
    # 메인 홀 20x15m, 벽 0.2m, 로비가 서쪽으로 -4.2m까지, 천장 5.05m.
    assert low[0] == pytest.approx(-4.2, abs=0.01)
    assert high[0] == pytest.approx(20.2, abs=0.01)
    assert high[1] == pytest.approx(5.05, abs=0.01)
    assert low[2] == pytest.approx(-15.2, abs=0.01)
    assert high[2] == pytest.approx(0.2, abs=0.01)


def test_glb_leaves_a_gap_where_the_door_is(venue):
    scene = trimesh.load(io.BytesIO(build_glb(venue)), file_type="glb")
    walls = scene.geometry["walls"]
    origin = np.array([[10.0, 1.0, -7.0]])
    # 동쪽 출구(y 6-8m, 높이 2.2m) 정면으로 쏘면 벽에 맞지 않아야 하고, 그 옆은 맞아야 합니다.
    hit_door = walls.ray.intersects_any(origin, np.array([[1.0, 0.0, 0.0]]))[0]
    hit_wall = walls.ray.intersects_any(np.array([[10.0, 1.0, -11.0]]), np.array([[1.0, 0.0, 0.0]]))[0]
    assert not hit_door
    assert hit_wall
