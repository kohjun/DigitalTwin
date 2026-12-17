"""Recalibration always starts from the same immutable visual estimate."""

import uuid

import pytest
from edt_api.place_drafts import PlaceDraft
from edt_api.place_reconstruction import Evidence, OpeningEstimate, Snapshot
from edt_api.place_resize import room_scale
from edt_api.place_sources import Credit
from edt_api.places import PlaceProject, PlaceSketch
from edt_domain.schema import LayoutObject, Opening, RectFootprint
from fastapi import HTTPException
from pydantic import ValidationError


def _scene(kind="photo"):
    place = PlaceDraft(name="창가 테이블", category="cafe", width_m=10, depth_m=8)
    geometry, doc = place.generate()
    window = Opening(id="photo-window", kind="window", edge_index=1, space_id="main",
                     offset_m=2, width_m=2, height_m=2, sill_m=.7,
                     passable=False, source="estimated", photo_candidate=True)
    floor = geometry.floors[0]
    floor = floor.model_copy(update={"openings": [*floor.openings, window]})
    geometry = geometry.model_copy(update={"floors": [floor]})
    table = LayoutObject(id="table", type="table", label="탁자", height_m=.75,
                         footprint=RectFootprint(shape="rect", center=(2, 4), size=(1.2, .75)))
    rug = LayoutObject(id="decor_woven_rug_0", type="prop", label="러그", model_preset="woven_rug",
                       height_m=.018, blocks_walking=False,
                       footprint=RectFootprint(shape="rect", center=(2, 4), size=(2, 1.2)))
    curtain = LayoutObject(id="decor_linen_curtain_1", type="prop", label="커튼", model_preset="linen_curtain",
                           height_m=2.7, mount_offset_m=.08, blocks_walking=False,
                           footprint=RectFootprint(shape="rect", center=(9.905, 3), size=(2.2, .16), rotation_deg=270))
    doc = doc.model_copy(update={"objects": [table, rug, curtain]})
    evidence = Evidence(status="applied", sources=[Credit(kind=kind, title="창가", author="QA", license="자체 제작")],
                        openings=[OpeningEstimate(kind="window", side="right", width_m=2, height_m=2, sill_m=.7, views=2)],
                        decor=["woven_rug", "linen_curtain"])
    return Snapshot(place=place, geometry=geometry, doc=doc, evidence=evidence)


@pytest.mark.parametrize("width,depth,w,d", [(12, None, 12, 9.6), (None, 12, 15, 12), (12, 16, 12, 16),
                                             (10, None, 10, 8), (80, 80, 80, 80)])
def test_measure_a_room_axis_or_both(width, depth, w, d):
    original = _scene("video")
    before = original.model_dump_json()
    body = PlaceSketch(place=original.place, measured_width_m=width, measured_depth_m=depth)
    geometry, doc, report = body.materialize(original)
    assert not report.blocked
    evidence = body.evidence(original)
    assert (evidence.room_width_m, evidence.room_depth_m) == (w, d)
    assert (evidence.measured_width_m, evidence.measured_depth_m) == (width, depth)
    assert not evidence.scaled and evidence.sources == original.evidence.sources
    floor = geometry.floors[0]
    assert floor.spaces[0].boundary[2] == (w, d)
    assert floor.spaces[0].source == "estimated"
    entry, window = floor.openings
    assert entry.width_m == 1.5 and entry.offset_m == w/2-.75
    assert doc.tour[0].pos == doc.aisle_paths[0].points[0] == (w/2, 1.)
    assert doc.aisle_paths[0].points[-1] == pytest.approx((w/2, original.doc.aisle_paths[0].points[-1][1]*d/8))
    assert window.photo_candidate and not window.passable
    assert window.width_m == evidence.openings[0].width_m == d/4
    assert window.offset_m == d/4
    table, rug, curtain = (o.footprint for o in doc.objects)
    assert table.size == (1.2, .75)
    assert table.center == rug.center == pytest.approx((w/5, d/2))
    assert rug.size == pytest.approx((w/5, d*.15))
    assert curtain.size == pytest.approx((window.width_m+.2, .16))
    assert curtain.center == pytest.approx((w-.095, window.offset_m+window.width_m/2))
    assert original.model_dump_json() == before


def test_styled_wall_mounts_keep_their_setbacks_when_only_one_dimension_grows():
    original = _scene()
    floor = original.geometry.floors[0]
    main = floor.spaces[0].model_copy(update={"boundary": [(0, 0), (6, 0), (6, 8), (0, 8)]})
    annex = main.model_copy(update={"id": "annex", "boundary": [(6, 0), (10, 0), (10, 8), (6, 8)]})
    door, window = floor.openings
    floor = floor.model_copy(update={"spaces": [main, annex],
                                     "openings": [door, window.model_copy(update={"space_id": "annex"})]})
    geometry = original.geometry.model_copy(update={"floors": [floor]})
    cases = [
        (0, "framed_art", (2, .0395), 180, (.86, .055), (4, .0395)),
        (0, "wall_sconce", (.097, 5), 90, (.2, .17), (.097, 5)),
        (1, "cove_light", (6.172, 4), 90, (1.65, .12), (12.172, 4)),
        (1, "linen_curtain", (9.87, 3), 270, (2.2, .16), (19.87, 3)),
    ]
    items = [LayoutObject(id=f"style_{room}_lounge_{i}", type="prop", label=preset, model_preset=preset,
                          footprint=RectFootprint(shape="rect", center=center, size=size, rotation_deg=angle),
                          height_m=.3, mount_offset_m=1.5, blocks_walking=False)
             for i, (room, preset, center, angle, size, _) in enumerate(cases)]
    doc = original.doc.model_copy(update={"objects": items})
    snapshot = original.model_copy(update={"geometry": geometry, "doc": doc})
    _, resized = room_scale(snapshot, 20, 8).resize(snapshot)
    for obj, (_, _, _, angle, size, expected) in zip(resized.objects, cases, strict=True):
        assert obj.footprint.center == pytest.approx(expected)
        assert obj.footprint.rotation_deg == angle and obj.footprint.size == size
    _, deeper = room_scale(snapshot, 10, 12).resize(snapshot)
    assert deeper.objects[0].footprint.center == (2, .0395)
    assert deeper.objects[-1].footprint.center == (9.87, 4.5)
    assert deeper.objects[-1].footprint.size == (3.2, .16)


def test_styled_wall_light_follows_a_diagonal_when_the_room_aspect_changes():
    original = _scene()
    floor = original.geometry.floors[0]
    space = floor.spaces[0].model_copy(update={"boundary": [(0, 0), (10, 0), (10, 4), (6, 8), (0, 8)]})
    floor = floor.model_copy(update={"spaces": [space], "openings": floor.openings[:1]})
    geometry = original.geometry.model_copy(update={"floors": [floor]})
    inset = .072 / (2 ** .5)
    fp = RectFootprint(shape="rect", center=(8-inset, 6-inset), size=(1.65, .12), rotation_deg=315)
    rail = LayoutObject(id="style_0_gallery_1", type="prop", label="간접등", model_preset="cove_light",
                        footprint=fp, height_m=.12, mount_offset_m=2.56, blocks_walking=False)
    doc = original.doc.model_copy(update={"objects": [rail]})
    snapshot = original.model_copy(update={"geometry": geometry, "doc": doc})
    _, resized = room_scale(snapshot, 20, 12).resize(snapshot)
    fixture = resized.objects[0].footprint
    assert fixture.center == pytest.approx((16-.072*.6, 9-.072*.8))
    assert fixture.rotation_deg == pytest.approx(323.130102)
    assert fixture.size == fp.size


def test_move_and_exclusion_are_applied_in_new_coordinates():
    snapshot = _scene()
    request = PlaceProject(place=snapshot.place, request_id=uuid.uuid4(), measured_width_m=13,
                           moves=[{"id": "table", "center": [11., 4.]}], omitted_decor=["woven_rug"])
    geometry, doc, _ = request.materialize(snapshot)
    assert geometry.floors[0].spaces[0].boundary[2] == (13., 10.4)
    assert doc.objects[0].footprint.center == (11., 4.)
    assert all(o.model_preset != "woven_rug" for o in doc.objects)
    assert request.evidence(snapshot).omitted_decor == ["woven_rug"]
    assert PlaceProject.model_validate(request.model_dump(mode="json")).materialize(snapshot)[1] == doc
    original = PlaceSketch(place=snapshot.place)
    assert "measured_width_m" not in original.model_dump()
    assert "measured_depth_m" not in original.model_dump()
    assert original.materialize(snapshot)[:2] == (snapshot.geometry, snapshot.doc)


def test_shrink_repairs_small_collision_but_preserves_original_on_impossible_fit():
    original = _scene()
    first = original.doc.objects[0]
    second = first.model_copy(update={"id": "two", "footprint": first.footprint.model_copy(update={"center": (3.25, 4)})})
    snapshot = original.model_copy(update={"doc": original.doc.model_copy(update={"objects": [first, second]})})
    body = PlaceSketch(place=snapshot.place, measured_width_m=9)
    _, result, report = body.materialize(snapshot)
    assert not report.blocked and len(result.objects) == 2
    assert result.objects[1].footprint.center[0] > 3.25*.9
    with pytest.raises(HTTPException) as error:
        PlaceSketch(place=snapshot.place, measured_width_m=4, measured_depth_m=4).materialize(snapshot)
    assert error.value.status_code == 422
    assert snapshot.doc.objects[1].footprint.center == (3.25, 4)


def test_require_indoor_visual_estimate_and_bounded_inferred_size():
    source = _scene()
    official = source.place.model_copy(update={"source_label": "공개 실사용 규격"})
    for snapshot in (None, _scene("plan"), source.model_copy(update={"place": official}),
                     source.model_copy(update={"evidence": Evidence(status="missing")})):
        with pytest.raises(HTTPException) as error:
            PlaceSketch(place=source.place, measured_width_m=12).materialize(snapshot)
        assert error.value.status_code == 422
    with pytest.raises(HTTPException) as error:
        PlaceSketch(place=source.place, measured_depth_m=80).materialize(source)
    assert error.value.status_code == 422
    for value in (3.99, 80.01, float("nan"), float("inf"), True, "10"):
        with pytest.raises(ValidationError):
            PlaceSketch(place=source.place, measured_width_m=value)
