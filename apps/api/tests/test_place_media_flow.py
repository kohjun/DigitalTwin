"""Guest discovery, reconstruction and replay. No team DB, network or inference models."""

import json
import uuid
from types import SimpleNamespace

import pytest
from edt_api import place_commons, place_korea, place_plan, place_reconstruction, place_vision
from edt_api.main import create_app
from edt_api.place_sources import Credit, Material
from edt_api.place_vision import Detection, Scene
from edt_api.settings import Settings
from fastapi.testclient import TestClient

SITE = {"name": "연습용 전시장", "category": "hall", "address": "서울특별시 강남구 연습로 12", "floor_label": "2층"}
DRAFT = {**SITE, "width_m": 18, "depth_m": 12}
PHOTO = {"file": "image.jpg", "kind": "photo", "title": "실내 사진", "author": "테스트 작가",
         "license": "공개 모델 제작 허가", "approved_for_public_model": True}


def _unexpected(*args, **kwargs):
    pytest.fail("Unexpected discovery or analysis")


@pytest.fixture
def client(monkeypatch, tmp_path):
    (tmp_path / "media").mkdir()
    monkeypatch.setenv("EDT_PLACE_MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setenv("EDT_PLACE_COMMONS", "0")
    monkeypatch.delenv("EDT_TOUR_API_KEY", raising=False)
    monkeypatch.delenv("EDT_PLACE_CSV", raising=False)
    monkeypatch.setenv("EDT_PLACE_INDEX", str(tmp_path / "absent.sqlite3"))
    monkeypatch.setattr(place_commons, "find_media", _unexpected)
    monkeypatch.setattr(place_vision, "analyze", _unexpected)
    app = create_app(Settings(database_url="postgresql+psycopg://localhost:1/unavailable",
                              workspace_required=True, storage_dir=tmp_path / "previews"))
    try:
        with TestClient(app) as guest:
            yield guest
    finally:
        app.state.engine.dispose()


def _publish(tmp_path, *records):
    (tmp_path / "media/public.json").write_text(json.dumps(records, ensure_ascii=False), encoding="utf-8")


def _post(client, action, body):
    response = client.post("/v1/places/" + action, json=body).raise_for_status()
    assert "no-store" in response.headers["cache-control"]
    return response.json()


def _fallback(model, status):
    assert not model.get("reconstruction_id")
    assert model["evidence"]["status"] == status and not model["evidence"]["sources"]
    assert model["doc"]["objects"] and not model["report"]["blocked"]
    assert model["floor"]["spaces"][0]["source"] == "estimated"


def test_naver_share_shows_published_site_at_same_address_only(client, tmp_path):
    entry = {**SITE, "sources": [PHOTO]}
    _publish(tmp_path, {**entry, "address": SITE["address"] + "3"},
             {**entry, "address": SITE["address"] + "-1"},
             {**entry, "address": "서울특별시 강남구 연습로 1", "floor_label": "22층"},
             {**entry, "floor_label": "3층"},
             {**entry, "address": "서울특별시 중구 연습로 12"}, entry)
    query = "[네이버 지도]\n연습용 전시장\n서울 강남구 연습로 12 2층\nhttps://map.naver.com/p/entry/place/12345"
    result = _post(client, "search", {"query": query})
    assert result["address"] == "서울 강남구 연습로 12 2층"
    option, = result["matches"]
    assert option["address"] == SITE["address"] and option["floor_label"] == "2층"


@pytest.mark.parametrize("link", [
    "https://map.naver.com/p/entry/place/77889",
    "https://www.google.com/maps/search/?api=1&query_place_id=AA_77889",
    "https://maps.google.com/?q=place_id:AA_77889",
])
def test_partner_link_resolves_without_name_and_does_not_mix_providers(client, tmp_path, link):
    source = {**SITE, "naver_place_id": "77889", "google_place_id": "AA_77889", "sources": [PHOTO]}
    _publish(tmp_path, source, {**source, "name": "다른 식당", "naver_place_id": "123", "google_place_id": "77889"})
    match, = _post(client, "search", {"query": link})["matches"]
    assert match["name"] == SITE["name"] and match["address"] == SITE["address"]
    assert "naver_place_id" not in match and "google_place_id" not in match
    assert not _post(client, "search", {"query": link.replace("77889", "77880")})["matches"]


def test_missing_interior_and_partial_provider_recovery(client, monkeypatch):
    monkeypatch.setenv("EDT_PLACE_COMMONS", "1")
    monkeypatch.setenv("EDT_TOUR_API_KEY", "unused-local-fixture")

    def offline(*args):
        raise TimeoutError

    monkeypatch.setattr(place_commons, "find_media", offline)
    cafe = Credit(kind="photo", title="실내", author="테스트", license="공개 승인")
    monkeypatch.setattr(place_korea, "find_media", lambda place: [Material(cafe, b"korea", ".jpg")])
    items = [Detection("plant", .1, .3, .9, "#334433")]
    monkeypatch.setattr(place_vision, "analyze", lambda *_: Scene(items, 1, "#555555", "#aaaaaa"))
    _fallback(_post(client, "reconstruct", DRAFT), "unusable")
    items.append(Detection("chair", .25, .5, .88, "#cc7744"))
    result = _post(client, "reconstruct", DRAFT)
    assert result["evidence"]["status"] == "applied"
    assert result["evidence"]["partial"] and result["evidence"]["observed"] == 2
    assert result["evidence"]["sources"] == [cafe.model_dump()]


def test_unapproved_files_do_not_publish_or_hide_other_places(client, tmp_path):
    media = tmp_path / "media"
    (media / "image.jpg").write_bytes(b"unapproved")
    records = []
    for index, value in enumerate((False, None, 1, 1.0, "true")):
        source = {**PHOTO, "approved_for_public_model": value}
        if value is None:
            del source["approved_for_public_model"]
        records.append({**SITE, "floor_label": f"{index + 3}층", "sources": [source]})
    _publish(tmp_path, *records, {**SITE, "sources": [{**PHOTO, "file": "approved.jpg"}]})
    approved, = _post(client, "search", {"query": SITE["name"]})["matches"]
    assert approved["floor_label"] == SITE["floor_label"]
    for record in records:
        _fallback(_post(client, "reconstruct", {**DRAFT, "floor_label": record["floor_label"]}), "skipped")


def test_local_material_requires_exact_site_floor_and_contained_path(client, tmp_path):
    (tmp_path / "media/image.jpg").write_bytes(b"wrong site")
    (tmp_path / "private.jpg").write_bytes(b"private")
    _publish(tmp_path, {**SITE, "sources": [PHOTO]})
    for change in ({"name": "다른 전시장"}, {"address": SITE["address"] + "3"},
                   {"floor_label": ""}, {"floor_label": "지하2층"}):
        _fallback(_post(client, "reconstruct", {**DRAFT, **change}), "skipped")
    _publish(tmp_path, {**SITE, "sources": [{**PHOTO, "file": "../private.jpg"}]})
    _fallback(_post(client, "reconstruct", DRAFT), "unavailable")
    assert client.post("/v1/places/reconstruct", json={**DRAFT, "sources": [PHOTO]}).status_code == 422


def test_builtin_hall_guest_can_reopen_without_a_media_catalog(client, monkeypatch):
    option, = _post(client, "search", {"query": "DreyfussLab 예제 홀"})["matches"]
    assert option["name"] == "DreyfussLab 예제 홀"
    assert option["source_label"] == "DreyfussLab 자체 제작 도면 예제"
    for alias in ("그라운드플랜 예제 홀", "DreyfussLab 예제 홀 DXF", "예제 홀"):
        assert _post(client, "search", {"query": alias})["matches"] == [option]
    model = _post(client, "reconstruct", {**option, "width_m": 18, "depth_m": 12})
    evidence = model["evidence"]
    assert evidence["scaled"] and evidence["observed"] == 0 and evidence["door_detected"]
    assert model["doc"]["objects"] and not model["report"]["blocked"]
    assert model["doc"]["tour"][0]["pos"] == [2.8, 1]
    source, = evidence["sources"]
    assert source["kind"] == "plan" and source["author"] == "DreyfussLab"
    monkeypatch.setattr(place_reconstruction, "discover", _unexpected)
    sketch = {"place": model["place"], "reconstruction_id": model["reconstruction_id"]}
    assert _post(client, "preview", sketch) == model
    missing = {**sketch, "reconstruction_id": "0" * 64}
    assert client.post("/v1/places/preview", json=missing).status_code == 409
    later = place_reconstruction.time.time() + 8 * 86400
    monkeypatch.setattr(place_reconstruction, "time", SimpleNamespace(time=lambda: later))
    assert client.post("/v1/places/preview", json=sketch).status_code == 409
    restored = _post(client, "preview", {"place": model["place"]})
    assert not restored.get("evidence") and not restored["floor"]["columns"]


def test_column_on_the_entrance_walkway_prevents_an_invalid_guest_tour(client, monkeypatch):
    plan = place_plan.Plan(boundary=[(0, 0), (12, 0), (12, 8), (0, 8)], edge_index=0,
                           offset_m=2, door_width_m=1.6, scaled=True, door_detected=True,
                           items=[], columns=[(2.8, 1., .4, .4)])
    monkeypatch.setattr(place_plan, "analyze_plan", lambda *args: plan)
    model = _post(client, "reconstruct", {"name": "그라운드플랜 예제 홀", "category": "hall",
                                         "width_m": 18, "depth_m": 12})
    _fallback(model, "unusable")
    assert model["doc"]["tour"] and not model["floor"]["columns"]


def test_guest_combines_authorized_dxf_and_best_view_then_replays_without_discovery(client, tmp_path, monkeypatch):
    media = tmp_path / "media"
    (media / "plan.dxf").write_bytes(client.get("/v1/examples/plans/hall-cm.dxf").raise_for_status().content)
    (media / "clip.mp4").write_bytes(b"video")
    (media / "image.jpg").write_bytes(b"photo")
    (media / "copy.jpg").write_bytes(b"photo")
    (media / "other.jpg").write_bytes(b"other floor")
    (media / "private.jpg").write_bytes(b"private image")
    _publish(tmp_path, {**SITE, "floor_label": "1층", "sources": [{**PHOTO, "file": "other.jpg"}]},
             {**SITE, "sources": [
                 {**PHOTO, "file": "plan.dxf", "kind": "plan", "title": "홀 원본 도면"},
                 PHOTO, {**PHOTO, "file": "copy.jpg"},
                 {**PHOTO, "file": "private.jpg", "approved_for_public_model": False},
                 {**PHOTO, "file": "clip.mp4", "kind": "video", "title": "홀 영상"},
             ]})
    calls = []

    def detect(payload, suffix):
        calls.append((payload, suffix))
        if suffix == ".mp4":
            return Scene([Detection("table", .2, .6, .9, "#aabbcc")], 4, "#ffeedd", "#c0ffee", 2.)
        return Scene([Detection("chair", .7, .5, .6, "#123456")], 1, "#999999", "#111111")

    monkeypatch.setattr(place_vision, "analyze", detect)
    options = _post(client, "search", {"query": SITE["name"]})["matches"]
    assert {item["floor_label"] for item in options} == {"1층", "2층"}
    option = next(o for o in options if o["floor_label"] == "2층")
    original = _post(client, "reconstruct", {**option, "width_m": 18, "depth_m": 12})
    assert sorted(calls) == [(b"photo", ".jpg"), (b"video", ".mp4")]
    evidence, floor = original["evidence"], original["floor"]
    assert evidence["status"] == "applied" and evidence["scaled"] and evidence["door_detected"]
    assert evidence["reviewed"] == 3 and evidence["frames"] == 5 and evidence["observed"] == 1
    assert {s["title"] for s in evidence["sources"]} == {"홀 원본 도면", "홀 영상"}
    assert all("file" not in item and "payload" not in item for item in evidence["sources"])
    assert (original["place"]["width_m"], original["place"]["depth_m"]) == (12, 8)
    assert floor["name"] == "2층" and floor["spaces"][0]["source"] == "estimated"
    entrance, = floor["openings"]
    assert (entrance["edge_index"], entrance["offset_m"], entrance["width_m"]) == (0, 2, 1.6)
    column, = floor["columns"]
    assert column["footprint"]["center"] == [9.1, 5.5] and column["footprint"]["size"] == [.4, .4]
    assert original["doc"]["appearance"]["wall_color"] == "#ffeedd"
    table, = original["doc"]["objects"]
    assert table["type"] == "table" and table["color"] == "#aabbcc"
    assert not original["report"]["blocked"] and original["glb_url"].startswith("data:model/gltf-binary;")

    monkeypatch.setattr(place_reconstruction, "discover", _unexpected)
    sketch = {"place": original["place"], "reconstruction_id": original["reconstruction_id"]}
    assert sketch["reconstruction_id"]
    move = {"id": table["id"], "center": [4, 5]}
    adjusted = _post(client, "preview", {**sketch, "moves": [move]})
    assert adjusted["doc"]["objects"][0]["footprint"]["center"] == [4, 5]
    assert adjusted["evidence"] == evidence and adjusted["floor"] == floor
    collision = {**move, "center": column["footprint"]["center"]}
    assert client.post("/v1/places/preview", json={**sketch, "moves": [collision]}).status_code == 422
    for change in ({"floor_label": "1층"}, {"width_m": 18}, {"address": "다른 지점"}):
        altered = {**sketch, "place": {**original["place"], **change}}
        assert client.post("/v1/places/preview", json=altered).status_code == 409
    assert _post(client, "preview", sketch) == original
    project = {**sketch, "request_id": str(uuid.uuid4())}
    assert client.post("/v1/studio/place-projects", json=project).status_code == 401


def test_open_photo_missing_rights_outage_and_retry(client, monkeypatch):
    monkeypatch.setenv("EDT_PLACE_COMMONS", "1")
    results = []

    def search(name, address, floor):
        assert (name, address, floor) == (SITE["name"], SITE["address"], SITE["floor_label"])
        return results

    def outage(*args):
        raise TimeoutError

    monkeypatch.setattr(place_commons, "find_media", outage)
    _fallback(_post(client, "reconstruct", DRAFT), "unavailable")
    monkeypatch.setattr(place_commons, "find_media", search)
    _fallback(_post(client, "reconstruct", DRAFT), "missing")
    link = "https://commons.wikimedia.org/wiki/File:fixture.jpg"
    license_url = "https://creativecommons.org/licenses/by/4.0/"
    results.append(place_commons.Media("photo", "fixture.jpg", link, "작가", "CC BY 4.0", "", b"data", ".jpg"))
    _fallback(_post(client, "reconstruct", DRAFT), "missing")
    results.append(place_commons.Media("photo", "fixture.jpg", link, "작가", "CC BY 4.0",
                                       license_url, b"data", ".jpg"))
    monkeypatch.setattr(place_vision, "analyze", outage)
    _fallback(_post(client, "reconstruct", DRAFT), "unusable")

    def detect(payload, suffix):
        assert (payload, suffix) == (b"data", ".jpg")
        return Scene([Detection("sofa", .25, .6, .8, "#996633")], 1, "#eeeeee", "#ddccbb", 1.)

    monkeypatch.setattr(place_vision, "analyze", detect)
    model = _post(client, "reconstruct", DRAFT)
    assert model["evidence"]["aspect_estimated"] and not model["evidence"]["scaled"]
    assert model["place"]["width_m"] == model["place"]["depth_m"]
    assert model["doc"]["objects"][0]["model_preset"] == "sofa_3seat"
    credit, = model["evidence"]["sources"]
    assert credit["url"] == link and credit["license_url"] == license_url and credit["author"] == "작가"
