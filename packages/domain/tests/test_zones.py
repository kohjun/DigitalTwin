"""구역 편집 명령, 구역 검증(L-11), 구역 순위 판정, 구역 집계."""

import json
from pathlib import Path

import pytest
from edt_domain.commands import AddZone, CommandError, DeleteZone, UpdateZone, apply_commands
from edt_domain.compiler import compile_space
from edt_domain.layout_report import validate_layout
from edt_domain.observations import Observation, ObservationSet
from edt_domain.results import aggregate_zones
from edt_domain.schema import LayoutDoc, VenueGeometry, Zone
from edt_domain.validation import chance_of_match, evaluate
from edt_domain.zones import resolve_zones

CASE = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


@pytest.fixture
def venue():
    return VenueGeometry.model_validate(json.loads((CASE / "venue.json").read_text(encoding="utf-8")))


def rect(zone_id, x0, y0, x1, y1, label=None):
    return Zone(id=zone_id, label=label or zone_id, polygon=[(x0, y0), (x1, y0), (x1, y1), (x0, y1)])


def add(zone):
    return AddZone(op="add_zone", zone=zone)


def test_zone_commands_add_rename_reshape_and_delete():
    doc = apply_commands(LayoutDoc(schema_version="1.0"), [add(rect("z1", 1, 1, 5, 5, "입구 앞"))])
    assert doc.zones[0].label == "입구 앞"
    doc = apply_commands(doc, [UpdateZone(op="update_zone", id="z1", label="무대 앞", polygon=[(2, 2), (6, 2), (6, 6), (2, 6)])])
    assert doc.zones[0].label == "무대 앞"
    assert doc.zones[0].polygon[0] == (2, 2)
    doc = apply_commands(doc, [DeleteZone(op="delete_zone", id="z1")])
    assert doc.zones == []


@pytest.mark.parametrize(
    ("polygon", "message"),
    [
        ([(0, 0), (2, 2), (2, 0), (0, 2)], "교차"),
        ([(0, 0), (0.5, 0), (0.5, 0.5), (0, 0.5)], "이상"),
    ],
)
def test_bad_zone_shapes_are_rejected(polygon, message):
    with pytest.raises(CommandError, match=message):
        apply_commands(LayoutDoc(schema_version="1.0"), [add(Zone(id="z", label="z", polygon=polygon))])


def test_duplicate_or_missing_zones_are_rejected():
    doc = apply_commands(LayoutDoc(schema_version="1.0"), [add(rect("z1", 1, 1, 5, 5))])
    with pytest.raises(CommandError, match="이미"):
        apply_commands(doc, [add(rect("z1", 1, 1, 3, 3))])
    with pytest.raises(CommandError, match="찾을 수"):
        apply_commands(doc, [DeleteZone(op="delete_zone", id="nope")])


def test_l11_warns_about_zones_outside_the_walkable_area(venue):
    doc = apply_commands(LayoutDoc(schema_version="1.0"), [add(rect("inside", 2, 2, 6, 6)), add(rect("outside", -20, -20, -10, -10))])
    issues = [i for i in validate_layout(venue, doc).issues if i.code == "L-11"]
    assert [i.ref for i in issues] == ["outside"]
    assert all(i.severity == "warning" for i in issues)


def test_spaces_are_the_default_zones(venue):
    empty = LayoutDoc(schema_version="1.0")
    walkable = compile_space(venue, empty).walkable
    zones = resolve_zones(venue, empty, walkable)
    assert {z.id for z in zones} == {s.id for s in venue.floors[0].spaces}
    assert all(z.from_space for z in zones)
    custom = apply_commands(empty, [add(rect("z1", 2, 2, 6, 6))])
    assert [z.id for z in resolve_zones(venue, custom, walkable)] == ["z1"]
    assert resolve_zones(venue, custom, walkable)[0].area_m2 == pytest.approx(16, abs=0.5)


def zone_row(peak):
    return {"label": "z", "area_m2": 10.0, "from_space": False, "peak_count": peak * 10, "peak_density_pm2": peak, "peak_time_s": 600, "mean_count": 1.0, "crowded_s": 0}


def test_zones_are_aggregated_and_sorted_by_peak_density():
    runs = [{"zones": {"a": zone_row(0.2), "b": zone_row(1.5)}}, {"zones": {"a": zone_row(0.4), "b": zone_row(1.1)}}]
    zones = aggregate_zones(runs)
    assert list(zones) == ["b", "a"]
    assert zones["b"]["peak_density_pm2"]["mean"] == pytest.approx(1.3)


def band(v):
    return {"mean": v, "p10": v, "p90": v}


def zone_aggregate(peaks: dict[str, float]):
    """구역마다 13:35에 peaks 명이 있다고 예측한 집계입니다. 면적은 모두 10㎡입니다."""
    return {
        "objects": {},
        "global": {},
        "zones": {z: {"label": z.upper(), "area_m2": 10.0} for z in peaks},
        "series": {"origin": "13:30", "step_s": 300, "entered": [band(0), band(0)], "queues": {}, "zones": {z: [band(0), band(v)] for z, v in peaks.items()}},
    }


def counts(values: dict[str, int]):
    return ObservationSet(observations=[Observation(kind="zone_count", target_ref=z, t_start="13:35", value=v) for z, v in values.items()])


def top_zones(report):
    return next(c for c in report.criteria if c.key == "top_zones")


def test_top_zones_match_when_the_busiest_zones_agree():
    aggregate = zone_aggregate({"a": 10, "b": 8, "c": 6, "d": 1, "e": 0.5, "f": 0.2})
    report = evaluate(aggregate, counts({"a": 12, "b": 4, "c": 9, "d": 2, "e": 1, "f": 0}))
    criterion = top_zones(report)
    assert criterion.verdict == "pass"
    assert criterion.value == 3
    assert [z.zone_id for z in report.zones][:3] == ["a", "c", "b"]
    assert report.zones[0].actual_peak_density_pm2 == pytest.approx(1.2)
    assert {p.kind for p in report.points} == {"zone_count"}
    assert "50%" in criterion.detail


def test_top_zones_fail_when_the_ranking_differs():
    aggregate = zone_aggregate({"a": 10, "b": 8, "c": 6, "d": 1, "e": 0.5, "f": 0.2})
    assert top_zones(evaluate(aggregate, counts({"a": 1, "b": 2, "c": 9, "d": 8, "e": 7, "f": 0}))).verdict == "fail"


def test_top_zones_need_six_measured_zones():
    aggregate = zone_aggregate({"a": 10, "b": 8, "c": 6, "d": 1, "e": 1})
    criterion = top_zones(evaluate(aggregate, counts({"a": 3, "b": 2, "c": 1, "d": 1, "e": 0})))
    assert criterion.verdict == "not_evaluated"
    assert "6곳" in criterion.detail


def test_chance_of_a_top_three_match():
    # 4곳이면 상위 3곳 두 목록은 언제나 2곳 이상 겹칩니다.
    assert chance_of_match(4) == 1.0
    assert chance_of_match(5) == pytest.approx(0.7)
    assert chance_of_match(6) == pytest.approx(0.5)
    assert chance_of_match(8) == pytest.approx(16 / 56)


def test_zone_count_needs_a_time():
    with pytest.raises(ValueError, match="측정 시각"):
        Observation(kind="zone_count", target_ref="a", value=3)
