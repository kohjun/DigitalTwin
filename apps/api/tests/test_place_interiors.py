import math

import pytest
from edt_api.main import create_app
from edt_api.place_actions import DraftAction, apply_action
from edt_api.place_drafts import PlaceDraft
from edt_api.place_interiors import style_room
from edt_api.place_plan import Plan, PlanItem
from edt_api.place_reconstruction import Evidence, Reconstructions, Snapshot
from edt_api.place_scene import compose
from edt_api.settings import Settings
from edt_domain.geometry import door_frame, footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.schema import LayoutObject, Opening, OverheadObstruction, RectFootprint
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from shapely.geometry import Polygon


def draft(category="cafe", plan=None):
    place = PlaceDraft(name="테스트 매장", category=category, width_m=10, depth_m=8)
    if plan:
        place, geometry, doc, _ = compose(place, plan, None)
    else:
        geometry, doc = place.generate()
    return Snapshot(place=place, geometry=geometry, doc=doc, evidence=Evidence(status="missing"))


def with_floor(snapshot, **fields):
    floor = snapshot.geometry.floors[0].model_copy(update=fields)
    return snapshot.model_copy(update={"geometry": snapshot.geometry.model_copy(update={"floors": [floor]})})


def generated(snapshot, index=0):
    return [o for o in snapshot.doc.objects if o.id.startswith(f"style_{index}_")]


def customize(source, room="main", **settings):
    return apply_action(source, DraftAction(op="customize", space_id=room, **settings))


def test_individual_overrides_preserve_placement_and_reset_independently():
    base = draft()
    styled = style_room(base, "main", "modern", brightness_pct=0, temperature_k=3550)
    assert all("furniture_design" not in obj for obj in styled.doc.model_dump()["objects"])
    chairs = [o.id for o in styled.doc.objects if o.model_preset == "chair_wood"]
    finishes = {"wall_finish": "sand", "floor_finish": "stone", "ceiling_finish": "walnut"}
    changes = {chairs[0]: {"style": "natural", "color": "#aEbCed", "material": "leather"},
               chairs[1]: {"material": "metal"}}
    edited = customize(styled, finishes=finishes, furniture=changes)
    assert edited.doc.room_interiors["main"].model_dump() == {
        "style": "modern", "brightness_pct": 0, "temperature_k": 3550, **finishes,
    }
    assert edited.geometry == styled.geometry
    for obj, original in zip(edited.doc.objects, styled.doc.objects, strict=True):
        if obj.id in changes:
            assert obj.furniture_design.model_dump() == changes[obj.id]
            assert obj.model_copy(update={"furniture_design": None}) == original
        else:
            assert obj == original
    assert Snapshot.model_validate_json(edited.model_dump_json()) == edited
    assert style_room(edited, "main", "modern") == edited
    dim = apply_action(edited, DraftAction(op="lighting", brightness_pct=40))
    assert dim.doc.room_interiors["main"].floor_finish == "stone"
    assert dim.doc.objects == edited.doc.objects
    switched = style_room(edited, "main", "gallery")
    assert switched.doc.room_interiors["main"].model_dump() == {
        "style": "gallery", "temperature_k": 5000, "brightness_pct": 120,
    }
    assert switched.doc.objects[:len(base.doc.objects)] == edited.doc.objects[:len(base.doc.objects)]
    assert style_room(switched, "main", "none") == base
    one = customize(edited, finishes={"wall_finish": "sand"}, furniture={chairs[0]: {}})
    assert one == customize(styled, finishes={"wall_finish": "sand"}, furniture={chairs[1]: changes[chairs[1]]})
    assert customize(one, finishes={}, furniture={chairs[1]: {}}) == styled


def test_individual_overrides_require_a_styled_indoor_room_and_eligible_objects():
    base = draft()
    with pytest.raises(HTTPException, match="스타일"):
        customize(base, finishes={"wall_finish": "plaster"})
    with pytest.raises(HTTPException, match="실내"):
        customize(draft("outdoor"), finishes={"wall_finish": "plaster"})
    styled = style_room(base, "main", "natural")
    legacy = styled.model_copy(update={"doc": styled.doc.model_copy(update={"room_interiors": {}})})
    assert customize(legacy, finishes={"ceiling_finish": "oak"}) == customize(
        styled, finishes={"ceiling_finish": "oak"})
    with pytest.raises(HTTPException, match="선택"):
        apply_action(styled, DraftAction(op="customize", finishes={}))
    for fields in ({}, {"furniture": {}}, {"finishes": {}, "brightness_pct": 0},
                   {"finishes": {}, "interior_style": "gallery"}):
        with pytest.raises(HTTPException, match="지정"):
            customize(styled, **fields)
    chair = next(o for o in styled.doc.objects if o.model_preset == "chair_wood")
    asset = chair.model_copy(update={"id": "asset", "model_asset_id": "private"})
    snapshot = styled.model_copy(update={"doc": styled.doc.model_copy(update={"objects": [*styled.doc.objects, asset]})})
    raw = snapshot.model_dump_json()
    for invalid in ("missing", asset.id, generated(styled)[0].id):
        with pytest.raises(HTTPException, match="기본 가구"):
            customize(snapshot, furniture={chair.id: {"material": "linen"}, invalid: {"style": "gallery"}})
    assert snapshot.model_dump_json() == raw


@pytest.mark.parametrize("change", [
    {"finishes": {"floor_finish": "grass"}}, {"finishes": {"wall_finish": "wood"}},
    {"finishes": {"ceiling_finish": "glass"}}, {"finishes": {"light": "day"}},
    {"furniture": {"a": {"color": "red"}}}, {"furniture": {"a": {"color": "#12345678"}}},
    {"furniture": {"a": {"material": "glass"}}}, {"furniture": {"a": {"style": "none"}}},
    {"furniture": {"a": {"height_m": 4}}},
])
def test_customizations_reject_unknown_finishes_designs_and_geometry(change):
    with pytest.raises(ValidationError):
        DraftAction(op="customize", space_id="main", **change)


def test_interior_preview_matches_apply_without_storing_or_rendering(tmp_path, monkeypatch):
    source = draft()
    art = next(o for o in generated(style_room(source, "main", "modern")) if o.model_preset == "framed_art")
    photo = art.model_copy(update={"id": "decor_framed_art_0"})
    source = source.model_copy(update={
        "doc": source.doc.model_copy(update={"objects": [*source.doc.objects, photo]}),
        "evidence": Evidence(status="applied", decor=["framed_art"]),
    })
    store = Reconstructions(tmp_path)
    key = store._remember(source)
    body = {
        "sketch": {"place": source.place.model_dump(), "reconstruction_id": key, "omitted_decor": ["framed_art"]},
        "action": {"op": "style", "space_id": "main", "interior_style": "natural", "brightness_pct": 0},
        "keepout": [[(0, 0), (3, 0), (3, 5), (0, 5)]],
    }
    url = "/v1/places/interior-preview"

    def unexpected(*args, **kwargs):
        pytest.fail("An interior preview must not cache a snapshot or rebuild geometry")

    app = create_app(Settings(database_url="postgresql+psycopg://localhost:1/unavailable",
                              storage_dir=tmp_path, workspace_required=True))
    try:
        with TestClient(app) as client:
            with monkeypatch.context() as patch:
                patch.setattr(Reconstructions, "_remember", unexpected)
                patch.setattr("edt_api.places.build_glb", unexpected)
                response = client.post(url, json=body).raise_for_status()
                assert "no-store" in response.headers["cache-control"]
                preview = response.json()
                assert all(o["id"] != photo.id for o in preview["doc"]["objects"])
                assert preview["doc"]["room_interiors"]["main"]["brightness_pct"] == 0
                for action in ({"op": "lighting", "temperature_k": 3200}, {"op": "add", "kind": "plant"}):
                    assert client.post(url, json={**body, "action": action}).status_code == 422
                blocked = [[(0, 0), (10, 0), (10, 8), (0, 8)]]
                assert client.post(url, json={**body, "keepout": blocked}).status_code == 422
            assert store.load(key, source.place) == source
            applied = client.post("/v1/places/actions", json=body).raise_for_status().json()
            assert preview == {"doc": applied["doc"], "report": applied["report"]}
    finally:
        app.state.engine.dispose()


@pytest.mark.parametrize(("name", "lamp", "accent", "brightness", "temperature"), [
    ("natural", "pendant_lamp", "woven_rug", 100, 3200), ("lounge", "pendant_lamp", "wall_sconce", 75, 2700),
    ("modern", "flush_light", "framed_art", 100, 4200), ("gallery", "flush_light", "framed_art", 120, 5000),
])
def test_style_action_adds_lights_and_decor_reversibly(name, lamp, accent, brightness, temperature):
    source = draft()
    raw = source.model_dump_json()
    assert "room_interiors" not in source.doc.model_dump()
    request = DraftAction(op="style", interior_style=name)
    result = apply_action(source, request)
    assert result.doc.room_interiors["main"].model_dump() == {
        "style": name, "brightness_pct": brightness, "temperature_k": temperature,
    }
    objects = generated(result)
    assert all(o.id.startswith("style_0_"+name+"_") and o.color for o in objects)
    assert {lamp, accent, "cove_light"} <= {o.model_preset for o in objects}
    if name == "gallery":
        assert sum(o.model_preset == "framed_art" for o in objects) == 3
    for item in objects:
        if item.model_preset == lamp:
            assert item.mount_offset_m >= 2.1
            assert 2.99 < item.mount_offset_m+item.height_m <= 3
            if lamp == "pendant_lamp":
                assert any(item.footprint.center == o.footprint.center for o in source.doc.objects)
        if item.model_preset == "cove_light":
            assert item.mount_offset_m + item.height_m == pytest.approx(2.68)
            fp = item.footprint
            angle = math.radians(fp.rotation_deg)
            ahead = (fp.center[0]+math.sin(angle), fp.center[1]-math.cos(angle))
            assert 0 < ahead[0] < 10 and 0 < ahead[1] < 8
    report = validate_layout(result.geometry, result.doc)
    assert not report.blocked
    assert report.seat_access.reachable == validate_layout(source.geometry, source.doc).seat_access.reachable
    assert apply_action(result, request) == result
    restored = Snapshot.model_validate_json(result.model_dump_json())
    assert style_room(restored, "main", "none") == source
    assert source.model_dump_json() == raw


def test_changes_are_scoped_to_one_room_and_clear_shared_door_from_both_sides():
    source = draft(plan=Plan(
        boundary=[(0, 0), (10, 0), (10, 8), (0, 8)], edge_index=0, offset_m=1.5,
        door_width_m=1.2, scaled=True, door_detected=True, columns=[(2, 6, .5, .5)],
        items=[PlanItem("table", 2, 4, 0), PlanItem("sofa", 8, 4, 0)],
        rooms=[[(0, 0), (5, 0), (5, 8), (0, 8)], [(5, 0), (10, 0), (10, 8), (5, 8)]],
        connections=[(0, 1, 1, 3.4, 1.2)]))
    floor = source.geometry.floors[0]
    first, second = floor.spaces
    with pytest.raises(HTTPException, match="선택"):
        apply_action(source, DraftAction(op="style", interior_style="lounge"))
    left = style_room(source, first.id, "modern")
    both = style_room(left, second.id, "natural")
    table, sofa = source.doc.objects[:2]
    with pytest.raises(HTTPException, match="기본 가구"):
        customize(both, first.id, furniture={sofa.id: {"color": "#763250"}})
    right = customize(both, second.id, finishes={"wall_finish": "oak"}, furniture={sofa.id: {"style": "natural"}})
    pair = customize(right, first.id, finishes={"floor_finish": "sand"}, furniture={table.id: {"style": "gallery"}})
    assert style_room(pair, first.id, "none") == style_room(right, first.id, "none")
    assert style_room(both, first.id, "modern") == both
    dimmed = apply_action(both, DraftAction(op="lighting", space_id=first.id, brightness_pct=0))
    assert dimmed.doc.objects == both.doc.objects
    assert dimmed.doc.room_interiors[first.id].brightness_pct == 0
    assert dimmed.doc.room_interiors[second.id] == both.doc.room_interiors[second.id]
    assert style_room(dimmed, first.id, "none").doc.room_interiors == {second.id: both.doc.room_interiors[second.id]}
    changed = style_room(dimmed, first.id, "gallery")
    assert changed.doc.room_interiors[first.id].brightness_pct == 120
    assert generated(changed, 1) == generated(both, 1)
    assert all(o.id.startswith("style_0_gallery_") for o in generated(changed))
    assert style_room(both, second.id, "none") == left
    assert changed.doc.objects[:len(source.doc.objects)] == source.doc.objects
    for index, room in enumerate(floor.spaces):
        assert generated(changed, index)
        for item in generated(changed, index):
            footprint = footprint_polygon(item.footprint)
            assert Polygon(room.boundary).covers(footprint)
            assert not footprint.intersects(footprint_polygon(floor.columns[0].footprint))
            for door in floor.openings:
                owner = next(s for s in floor.spaces if s.id == door.space_id)
                frame = door_frame(owner.boundary, door)
                assert not footprint.intersects(frame.strip(-1, 1))


def test_light_controls_only_change_the_active_settings_and_survive_layout_edits():
    base = draft()
    initial = apply_action(base, DraftAction(op="style", interior_style="modern", brightness_pct=80))
    tuned = apply_action(initial, DraftAction(op="style", interior_style="modern", temperature_k=2200))
    assert tuned.doc.room_interiors["main"].model_dump() == {
        "style": "modern", "brightness_pct": 80, "temperature_k": 2200,
    }
    assert initial.doc.room_interiors["main"].temperature_k == 4200
    off = apply_action(tuned, DraftAction(op="lighting", brightness_pct=0, temperature_k=6500))
    assert off.doc.objects == tuned.doc.objects == initial.doc.objects
    assert off.doc.room_interiors["main"].brightness_pct == 0
    assert off.doc.room_interiors["main"].temperature_k == 6500
    assert apply_action(off, DraftAction(op="style", interior_style="modern")) == off
    assert apply_action(off, DraftAction(op="lighting", brightness_pct=80, temperature_k=2200)) == tuned
    restored = Snapshot.model_validate_json(off.model_dump_json())
    edited = apply_action(restored, DraftAction(op="add", kind="plant"))
    assert edited.doc.room_interiors == off.doc.room_interiors
    alternative = apply_action(restored, DraftAction(op="alternative", style="social"))
    assert alternative.doc.objects != off.doc.objects
    assert alternative.doc.room_interiors == off.doc.room_interiors
    assert style_room(restored, "main", "none") == base


def test_legacy_styles_can_be_dimmed_without_replacing_generated_items():
    original = style_room(draft(), "main", "lounge")
    legacy = original.model_copy(update={"doc": original.doc.model_copy(update={"room_interiors": {}})})
    result = apply_action(legacy, DraftAction(op="lighting", brightness_pct=200))
    assert result.doc.objects == legacy.doc.objects
    assert result.doc.room_interiors["main"].model_dump() == {
        "style": "lounge", "brightness_pct": 200, "temperature_k": 2700,
    }


def test_lighting_requires_a_style_and_explicit_controls():
    base = draft()
    with pytest.raises(HTTPException, match="스타일"):
        apply_action(base, DraftAction(op="lighting", brightness_pct=20))
    with pytest.raises(HTTPException, match="밝기"):
        apply_action(base, DraftAction(op="lighting"))
    with pytest.raises(HTTPException, match="밝기"):
        apply_action(base, DraftAction(op="lighting", interior_style="modern", brightness_pct=50))


@pytest.mark.parametrize("change", [
    {"brightness_pct": -1}, {"brightness_pct": 201}, {"brightness_pct": True},
    {"temperature_k": 2199}, {"temperature_k": 6501}, {"temperature_k": 3200.1},
])
def test_invalid_light_controls_are_rejected_at_the_api_boundary(change):
    with pytest.raises(ValidationError):
        DraftAction(op="lighting", **change)


def test_windows_beams_and_stair_landings_limit_placement():
    source = draft()
    floor = source.geometry.floors[0]
    window = Opening(id="glass", kind="window", space_id="main", edge_index=2, offset_m=4, width_m=2,
                     sill_m=.7, height_m=1.6, source="drawing", passable=False)
    beam = OverheadObstruction(id="beam", kind="beam", bottom_m=2.5, source="drawing",
                               footprint=RectFootprint(shape="rect", center=(5, 6.35), size=(1.2, 1.2)))
    source = with_floor(source, openings=[*floor.openings, window], overhead_obstructions=[beam])
    reserve = [(0, 0), (3, 0), (3, 5), (0, 5)]
    result = style_room(source, "main", "natural", [reserve])
    assert any(o.model_preset == "linen_curtain" for o in generated(result))
    for item in generated(result):
        fp = footprint_polygon(item.footprint)
        assert not fp.intersects(Polygon(reserve))
        assert not fp.intersects(footprint_polygon(beam.footprint))
        pane = door_frame(floor.spaces[0].boundary, window).strip(-.32, .1)
        assert fp.intersects(pane) == (item.model_preset == "linen_curtain")


def test_low_ceilings_and_hidden_or_original_decor():
    source = draft()
    room = source.geometry.floors[0].spaces[0]
    low = with_floor(source, spaces=[room.model_copy(update={"clear_height_m": 2.4})])
    result = style_room(low, "main", "lounge")
    assert {"flush_light", "cove_light"} <= {o.model_preset for o in generated(result)}
    assert all(o.mount_offset_m+o.height_m <= 2.4 for o in generated(result))
    photo = LayoutObject(id="decor_framed_art_0", type="prop", label="사진 액자", height_m=.8,
                         model_preset="framed_art", mount_offset_m=1.1, blocks_walking=False,
                         footprint=RectFootprint(shape="rect", center=(5, 7.95), size=(1, .05)))
    original = source.doc.model_copy(update={"objects": [*source.doc.objects, photo]})
    evidence = Evidence(status="applied", decor=["pendant_lamp", "framed_art"], omitted_decor=["pendant_lamp"])
    source = source.model_copy(update={"doc": original, "evidence": evidence})
    styled = style_room(source, "main", "natural")
    assert "flush_light" in {o.model_preset for o in generated(styled)}
    assert not any(o.model_preset == "pendant_lamp" for o in generated(styled))
    assert photo in styled.doc.objects
    assert style_room(styled, "main", "none") == source


def test_concave_boundary_does_not_put_lights_in_an_unbuilt_corner():
    source = draft()
    floor = source.geometry.floors[0]
    boundary = [(0, 0), (10, 0), (10, 3), (6, 3), (6, 8), (0, 8)]
    room = floor.spaces[0].model_copy(update={"boundary": boundary})
    source = with_floor(source, spaces=[room])
    source = source.model_copy(update={"doc": source.doc.model_copy(update={"objects": []})})
    styled = style_room(source, "main", "gallery")
    assert {"flush_light", "cove_light", "framed_art"} <= {o.model_preset for o in generated(styled)}
    assert all(Polygon(boundary).covers(footprint_polygon(o.footprint)) for o in generated(styled))


def test_impossible_requests_preserve_the_existing_style():
    styled = style_room(draft(), "main", "natural")
    before = styled.model_dump_json()
    with pytest.raises(HTTPException, match="자리"):
        style_room(styled, "main", "modern", [[(0, 0), (10, 0), (10, 8), (0, 8)]])
    with pytest.raises(HTTPException, match="경계"):
        style_room(styled, "main", "natural", [[(0, 0), (2, 2), (0, 2), (2, 0)]])
    with pytest.raises(HTTPException, match="실내"):
        style_room(styled, "unknown", "lounge")
    with pytest.raises(HTTPException, match="실내"):
        style_room(draft("outdoor"), "main", "natural")
    assert styled.model_dump_json() == before
