"""Only the server-generated scene, including guest adjustments, can be saved."""
import sqlite3
import uuid
from random import Random

import numpy as np
import pytest
from edt_api import place_reconstruction, place_vision
from edt_api.place_decor import Accent
from edt_api.place_drafts import PlaceDraft
from edt_api.place_plan import Plan
from edt_api.place_reconstruction import Discovery, Reconstructions
from edt_api.place_scene import compose
from edt_api.place_sources import Credit, Material
from edt_api.place_structure import Span, Structure
from edt_domain.layout_report import validate_layout
from fastapi.testclient import TestClient


def test_edit_hide_restore_save_and_reopen_decor(workspace_app, monkeypatch):
    app, _ = workspace_app
    draft = {"name": "조명 사례", "category": "cafe", "width_m": 10, "depth_m": 8}
    photo = Material(Credit(title="실내", kind="photo", author="QA", license="자체 촬영"), b"one", ".jpg")
    accents = (Accent("wall_sconce", .36, .46, "#eec78c", .004),
               Accent("pendant_lamp", .27, .15, "#b68a65", .015),
               Accent("pendant_lamp", .56, .18, "#b6a590", .012))
    scene = place_vision.Scene([place_vision.Detection("table", .25, .51, .9, "#998877"),
                               place_vision.Detection("plant", .78, .35, .9, "#255829")],
                               1, "#bbaa99", "#efdcc0", structure=Structure(1, decor=accents))
    monkeypatch.setattr(place_reconstruction, "discover", lambda _: Discovery([photo]))
    monkeypatch.setattr(place_vision, "analyze", lambda *_: scene)
    with TestClient(app) as client:
        first = client.post("/v1/places/reconstruct", json=draft).raise_for_status().json()
        assert first["evidence"]["decor"] == ["pendant_lamp", "pendant_lamp", "wall_sconce"]
        assert "omitted_decor" not in first["evidence"]
        objects = first["doc"]["objects"]
        assert any(o["model_preset"] == "plant_indoor" and o["blocks_walking"] for o in objects)
        lamp = next(o for o in objects if o["model_preset"] == "pendant_lamp")
        x, y = lamp["footprint"]["center"]
        edit = {"place": first["place"], "reconstruction_id": first["reconstruction_id"],
                "moves": [{"id": lamp["id"], "center": [x+.1, y]}]}
        monkeypatch.setattr(place_reconstruction, "discover", lambda _: pytest.fail("snapshot must be reused"))
        preview = "/v1/places/preview"
        hide = {**edit, "omitted_decor": ["pendant_lamp"]}
        hidden = client.post(preview, json=hide).raise_for_status().json()
        assert hidden["doc"]["objects"] == [o for o in objects if o["model_preset"] != "pendant_lamp"]
        assert hidden["evidence"]["omitted_decor"] == ["pendant_lamp"]
        restored = client.post(preview, json=edit).raise_for_status().json()
        moved = next(o for o in restored["doc"]["objects"] if o["id"] == lamp["id"])
        assert moved["footprint"]["center"] == [x+.1, y]
        reset = client.post(preview, json={**edit, "moves": []}).raise_for_status().json()
        assert reset["doc"] == first["doc"]
        for invalid in (["plant_indoor"], ["linen_curtain"], ["wall_sconce", "wall_sconce"]):
            assert client.post(preview, json={**edit, "omitted_decor": invalid}).status_code == 422
        assert client.post(preview, json={"place": draft, "omitted_decor": ["pendant_lamp"]}).status_code == 422
        client.post("/v1/account/register", json={
            "workspace_name": "장식 검수", "email": "decor@example.test", "password": "media-local-test-456",
        }).raise_for_status()
        save = "/v1/studio/place-projects"
        request = {**hide, "request_id": str(uuid.uuid4())}
        saved = client.post(save, json=request).raise_for_status().json()
        assert client.post(save, json={**request, "omitted_decor": []}).status_code == 409
        assert client.post(save, json=request).raise_for_status().json() == saved
        reopened = client.get("/v1/layouts/" + saved["layout_id"]).raise_for_status().json()
        assert reopened["layout"]["doc"] == hidden["doc"]
        assert reopened["place_evidence"] == hidden["evidence"]


def test_search_reconstruct_adjust_save_and_reopen_without_provider(workspace_app, monkeypatch, tmp_path):
    app, _ = workspace_app
    place = {"name": "가상 촬영지", "category": "cafe", "width_m": 10, "depth_m": 8, "floor_label": "1층"}
    public = Credit(title="검수 영상", kind="video", author="QA", license="자체 촬영")
    video = Material(public, b"anonymous test", ".mp4")
    scene = place_vision.Scene([
        place_vision.Detection("table", .25, .5, .94, "#998877"),
        place_vision.Detection("chair", .25, .28, .92, "#493933"),
    ], 4, "#c8ae98", "#aa6644")
    monkeypatch.setattr(place_reconstruction, "discover", lambda draft: Discovery([video, video]))
    monkeypatch.setattr(place_vision, "analyze", lambda data, ext: scene)
    with TestClient(app) as client:
        before = client.post("/v1/places/reconstruct", json=place).raise_for_status().json()
        assert before["evidence"]["sources"] == [public.model_dump()]
        assert before["evidence"]["observed"] == 2
        assert before["evidence"]["frames"] == 4 and before["evidence"]["reviewed"] == 1
        assert before["evidence"]["duplicates"] == 1 and before["evidence"]["candidates"] == 2
        assert before["doc"]["appearance"]["floor_color"] == "#aa6644"
        assert before["doc"]["objects"][1]["footprint"]["rotation_deg"] == 180
        key = before["reconstruction_id"]
        assert key
        monkeypatch.setattr(place_reconstruction, "discover", lambda draft: 1/0)
        first = before["doc"]["objects"][0]
        x, y = first["footprint"]["center"]
        sketch = {"place": before["place"], "reconstruction_id": key,
                  "moves": [{"id": first["id"], "center": [x+.1, y]}]}
        preview = "/v1/places/preview"
        modified = client.post(preview, json=sketch).raise_for_status().json()
        assert modified["doc"]["objects"][0]["footprint"]["center"] == [x+.1, y]
        for change in ({"name": "다른 지점"}, {"floor_label": "2층"}, {"width_m": 11}):
            assert client.post(preview, json={**sketch, "place": {**place, **change}}).status_code == 409
        assert client.post(preview, json={**sketch, "reconstruction_id": "../../bad"}).status_code == 422
        assert client.post(preview, json={**sketch, "evidence": {}}).status_code == 422
        assert client.post(preview, json={**sketch, "reconstruction_id": "0"*64}).status_code == 409
        client.post("/v1/account/register", json={
            "workspace_name": "검수", "email": "media@example.test", "password": "media-local-test-456",
        }).raise_for_status()
        save = "/v1/studio/place-projects"
        request = {**sketch, "request_id": str(uuid.uuid4())}
        result = client.post(save, json=request).raise_for_status().json()
        with sqlite3.connect(tmp_path / "place-previews.sqlite3") as db:
            db.execute("UPDATE previews SET created=0")
        assert client.post(preview, json=sketch).status_code == 409
        assert client.post(save, json=request).raise_for_status().json() == result
        path = "/v1/layouts/" + result["layout_id"]
        layout = client.get(path).raise_for_status().json()
        assert layout["layout"]["doc"] == modified["doc"]
        assert layout["place_evidence"] == before["evidence"]
        assert layout["venue_tier"] is None
        assert client.get(path + "/revisions/0/walkthrough").raise_for_status().json()["walkthrough"]["spawn"]
        assert client.post(save, json={**request, "request_id": str(uuid.uuid4())}).status_code == 409


def test_snapshot_cannot_be_reused_for_another_branch(monkeypatch, tmp_path):
    store = Reconstructions(tmp_path)
    draft = PlaceDraft(name="별마당도서관 코엑스점", category="reading", width_m=10, depth_m=8)
    sources = [Material(Credit(kind="photo", title="열람실", author="QA", license="자체 제작"), b"photo", ".jpg")]
    items = [place_vision.Detection("chair", (n+1)/10, .2, .8, "#553322") for n in range(9)]
    items.append(place_vision.Detection("bookcase", .15, .92, .65, "#806848"))
    view = place_vision.Scene(items, 1, "#c0b8aa", "#9b8068")
    monkeypatch.setattr(place_reconstruction, "discover", lambda _: Discovery(sources))
    monkeypatch.setattr(place_vision, "analyze", lambda data, ext: view)
    model, key = store.build(draft)
    assert model.evidence.observed == 10 and len(model.doc.objects) > 10
    assert store.load(key, draft) == model
    assert store.load(key, draft.model_copy(update={"address":"다른 지역"})) is None
    with sqlite3.connect(store.path) as db:
        db.execute("UPDATE previews SET body='{}'")
    assert store.load(key, draft) is None


def test_blocked_camera_is_not_accepted_as_a_reconstruction():
    place = PlaceDraft(name="기둥 예제", category="hall", width_m=12, depth_m=8)
    plan = Plan([(0,0), (12,0), (12,8), (0,8)], 0, 2, 1.6, True, True, [], [(2.8,1,.4,.4)])
    with pytest.raises(ValueError, match="기둥"):
        compose(place, plan, None)


def test_photo_chairs_leave_room_to_approach_the_seat_behind_them():
    place = PlaceDraft(name="사진 카페", category="cafe", width_m=10, depth_m=8)
    scene = place_vision.Scene([
        place_vision.Detection("chair", .22, y, .9, "#704411") for y in (.2, .31, .42, .53)
    ], 1, "#ffffff", "#aaaaaa")
    _, geometry, doc, observed = compose(place, None, scene)
    assert observed == 4
    assert validate_layout(geometry, doc).seat_access.reachable == 4
    assert all(obj.footprint.center[0] < 4 for obj in doc.objects)


def test_dining_table_scale_uses_same_depth_chairs_only():
    draft = PlaceDraft(name="테이블 크기 연습", category="restaurant", width_m=12, depth_m=9)
    table = place_vision.Detection("table", .3, .5, .8, "#aabbcc", (.2, .4, .4, .7))
    dining = [place_vision.Detection("chair", .22, .48, .9, "#776655", (.16, .28, .28, .75))]
    for i, expected in enumerate((.8, 1.6)):
        scene = place_vision.Scene([table] + dining[i:], 1, "#eeddcc", "#aa8855")
        _, _, doc, _ = compose(draft, None, scene)
        assert doc.objects[0].footprint.size[0] == expected


def test_inferred_dining_pair_is_separate_from_observed_furniture():
    draft = PlaceDraft(name="카페 촬영점", category="cafe", width_m=12, depth_m=9)
    items = [place_vision.Detection("table", .78, .4, .9, "#ba8956"),
             place_vision.Detection("counter_hint", .2, .15, .5, "#555555")]
    items.extend(place_vision.Detection("chair", x, .72, .9, "#887766")
                 for x in (.15, .21, .72, .78))
    scene = place_vision.Scene(items, 1, "#ffeedd", "#aaaaaa")
    _, geometry, doc, observed = compose(draft, None, scene)
    assert observed == 5
    assert any(obj.id == "inferred_counter" for obj in doc.objects)
    assert any(obj.id.startswith("inferred_table_") for obj in doc.objects)
    assert validate_layout(geometry, doc).seat_access.reachable == 4


def test_registered_sources_survive_preview_and_team_save(workspace_app, tmp_path, monkeypatch):
    app, _ = workspace_app
    pixels = np.frombuffer(Random(25).randbytes(320 * 760), dtype=np.uint8).reshape(320, 760)
    files = [Material(Credit(kind="photo", title=f"공개 촬영 {i}", author="QA", license="직접 제작"),
                      bytes([i]), ".jpg") for i in range(3)]

    def camera(payload, suffix):
        i = payload[0]
        view = pixels[:, 160*i:160*i+400] if i != 2 else np.zeros((320, 400), dtype=np.uint8)
        x = .66 - .4*i if i < 2 else .2
        item = place_vision.Detection("chair", x, .45, .8, "#987654", (x-.05, .36, x+.05, .76))
        span = Span("window", (x-.1, .18, x+.1, .58), 2, .8, .5, .23, .08)
        return place_vision.Scene([item], 1, "#cccccc", "#bbaa99", gray=view, structure=Structure(1, (span,)))

    monkeypatch.setattr(place_reconstruction, "discover", lambda _: Discovery(files))
    monkeypatch.setattr(place_vision, "analyze", camera)
    place = {"name": "다중 촬영점", "category": "restaurant", "width_m": 12, "depth_m": 9}
    with TestClient(app) as client:
        before = client.post("/v1/places/reconstruct", json=place).raise_for_status().json()
        info = before["evidence"]
        assert info["frames"] == 3 and info["views"] == 2 and info["landmarks"] >= 24
        assert info["repeated"] == 1 and info["observed"] == 1
        assert info["surface_views"] == 2 and len(info["openings"]) == 1
        assert info["openings"][0]["views"] == 2 and info["openings"][0]["side"] == "rear"
        assert before["floor"]["openings"][1]["photo_candidate"]
        assert [s["title"] for s in info["sources"]] == ["공개 촬영 0", "공개 촬영 1"]
        assert "gray" not in str(before)
        sketch = {"place": before["place"], "reconstruction_id": before["reconstruction_id"]}
        replay = client.post("/v1/places/preview", json=sketch).raise_for_status().json()
        assert replay["evidence"] == info
        assert replay["floor"]["openings"] == before["floor"]["openings"]
        client.post("/v1/account/register", json={
            "workspace_name": "다중 검수", "email": "fusion@example.test", "password": "fusion-local-test-456",
        }).raise_for_status()
        request = {**sketch, "request_id": str(uuid.uuid4())}
        layout = client.post("/v1/studio/place-projects", json=request).raise_for_status().json()
        with sqlite3.connect(tmp_path / "place-previews.sqlite3") as db:
            db.execute("DELETE FROM previews")
        reopened = client.get("/v1/layouts/" + layout["layout_id"]).raise_for_status().json()
        assert reopened["place_evidence"] == info and reopened["layout"]["doc"] == replay["doc"]
        assert reopened["venue_geometry"]["floors"][0]["openings"] == before["floor"]["openings"]
