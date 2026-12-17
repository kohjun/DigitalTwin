"""Community entries are optional frozen documents, never live workspace references."""

from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from edt_api.collections import OWN, PUBLIC
from fastapi.testclient import TestClient

from apps.api.tests.test_events import booth, send
from apps.api.tests.test_rehearsal_sharing import register, save_drafts
from apps.api.tests.test_venues import ready_version

INFO = {"title": "정원 독서 모임", "author": "달", "purpose": "북토크", "category": "cafe"}
LOCATION = {"place": "늘봄빌딩", "branch": "서울점", "floor": "1층"}


@pytest.fixture
def teams(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as user, TestClient(app) as guest:
        register(owner, "collection-author")
        register(user, "collection-visitor")
        yield owner, user, guest


def _source(owner):
    _, version = ready_version(owner)
    layout = owner.post("/v1/venue-versions/" + version["id"] + "/design-layouts",
                        json={"name": "private-team-label"}).raise_for_status().json()["id"]
    chair = booth("private_object", [8, 3])
    chair["object"].update(type="prop", model_preset="banquet_chair", seat_count=1, height_m=.84,
                           label="private-team-chair", tags=["private-tag"])
    chair["object"]["footprint"]["size"] = [.48, .5]
    send(owner, layout, 0, [chair]).raise_for_status()
    return {"layout_id": layout, "revision": 1}


def _publish(owner, ref, **location):
    preview = owner.post(OWN + "/preview", json=ref).raise_for_status().json()
    payload = {**ref, **INFO, **LOCATION, **location, "preview_id": preview["preview_id"]}
    assert owner.post(OWN, json={**payload, "preview_id": "0" * 64}).status_code == 409
    result = owner.post(OWN, json=payload).raise_for_status().json()
    assert owner.post(OWN, json=payload).json() == result
    return result["id"]


def test_visibility_location_ranking_and_withdrawal(teams):
    owner, user, guest = teams
    ref = _source(owner)
    assert guest.get(OWN).status_code == 401
    assert user.post(OWN + "/preview", json=ref).status_code == 404
    entries = guest.get(PUBLIC).raise_for_status().json()
    assert {e["id"] for e in entries} == {"cafe", "party", "banquet"}
    assert guest.get(PUBLIC, params={"q": "private"}).json() == []
    key = _publish(owner, ref)
    second = _publish(owner, _source(owner), floor="2층")
    third = _publish(owner, _source(owner), branch="동쪽점")
    target = PUBLIC + "/" + key
    private = OWN + "/" + key
    response = guest.get(target).raise_for_status()
    assert "no-store" in response.headers["cache-control"]
    for secret in ("private", ref["layout_id"], "collection-author", "workspace_id", "member_id", "preview_id"):
        assert secret not in response.text
    data = response.json()
    item = data["item"]
    check = {"ids": [key]}
    assert guest.post(PUBLIC + "/availability", json=check).json() == {key: item["place_key"]}
    assert item["author"] == "달" and item["revision"] == 1 and item["seats"] == 1
    assert item["mine"] is False and owner.get(target).json()["item"]["mine"]
    assert data["related"][0]["purpose"] == "북토크"
    assert len({e["place_key"] for e in guest.get(PUBLIC, params={"q": "늘봄 북토크"}).json()}) == 3
    assert guest.get(PUBLIC, params={"place_key": item["place_key"]}).json() == [item]
    assert guest.put(target + "/reaction", json={"liked": True}).status_code == 401
    assert user.delete(private).status_code == 404
    for _ in range(2):
        assert user.put(target + "/reaction", json={"liked": True, "saved": True}).json() == {
            "liked": True, "saved": True, "likes": 1}
    assert guest.get(target).json()["item"]["likes"] == 1
    assert not guest.get(target).json()["item"]["saved"]
    assert user.get(PUBLIC, params={"saved": True}).json()[0]["id"] == key
    assert user.patch(private, json=LOCATION).status_code == 404
    assert user.post(target + "/reports", json={"message": "같은 건물의 2층입니다."}).status_code == 204
    row = next(r for r in owner.get(OWN).json() if r["id"] == key)
    assert row["notes"][0]["kind"] == "duplicate"
    assert "같은 건물" not in guest.get(target).text
    assert owner.patch(private, json={**LOCATION, "floor": "2F"}).status_code == 204
    decision = private + "/notes/" + row["notes"][0]["id"] + "/accept"
    owner.post(decision).raise_for_status()
    assert guest.get(target).json()["item"]["place_key"] == guest.get(PUBLIC + "/" + second).json()["item"]["place_key"]
    assert guest.get(PUBLIC, params={"place_key": item["place_key"]}).json() == []
    assert owner.delete(private).status_code == 204
    assert guest.post(PUBLIC + "/availability", json=check).json() == {}
    assert guest.get(target).status_code == 404
    assert key not in guest.get(PUBLIC, params={"q": "늘봄"}).text
    assert key not in guest.get(PUBLIC + "/" + third).text
    assert user.get(PUBLIC, params={"liked": True}).json() == []
    assert user.get(PUBLIC, params={"saved": True}).json() == []
    assert user.post(target + "/copy", json={"request_id": str(uuid4())}).status_code == 404


def test_independent_copy_and_suggestion_approval(teams):
    owner, user, guest = teams
    ref = _source(owner)
    key = _publish(owner, ref)
    target, review = PUBLIC + "/" + key, OWN + "/" + key + "/notes/"
    copy = {"request_id": str(uuid4())}
    assert guest.post(target + "/copy", json=copy).status_code == 401
    with ThreadPoolExecutor(max_workers=2) as pool:
        copies = list(pool.map(lambda _: user.post(target + "/copy", json=copy).raise_for_status().json(), range(2)))
    assert copies[0] == copies[1]
    assert user.post(PUBLIC + "/party/copy", json=copy).status_code == 409
    copy_id = copies[0]["layout_id"]
    assert owner.get("/v1/layouts/" + copy_id).status_code == 404
    send(user, copy_id, 0, [{"op": "move_object", "id": "item_1", "center": [6, 3]}]).raise_for_status()
    source_url = "/v1/layouts/" + ref["layout_id"]
    assert owner.get(source_url).json()["layout"]["revision"] == 1
    body = {"message": "의자를 오른쪽으로", "change": {"object_id": "item_1", "dx_m": .4}}
    assert owner.post(target + "/suggestions", json=body).status_code == 403
    assert user.post(target + "/suggestions", json={**body, "change": {"object_id": "private_object", "dx_m": 1}}).status_code == 422
    for i in range(3):
        user.post(target + "/suggestions", json={**body, "message": str(i)}).raise_for_status()
    a, b, c = [review + n["id"] for n in owner.get(OWN).json()[0]["notes"]]
    assert user.post(a + "/accept").status_code == 404
    assert owner.post(a + "/reject").json()["revision"] is None
    assert owner.post(a + "/accept").status_code == 409
    for _ in range(2):
        assert owner.post(b + "/accept").raise_for_status().json()["revision"] == 2
    assert owner.post(c + "/accept").status_code == 409
    assert owner.get(source_url).json()["layout"]["doc"]["objects"][0]["footprint"]["center"] == [8.4, 3]
    assert guest.get(target).json()["item"]["layout"]["objects"][0]["footprint"]["center"] == [8, 3]
    owner.delete(OWN + "/" + key).raise_for_status()
    assert user.get("/v1/layouts/" + copy_id).json()["layout"]["doc"]["objects"][0]["footprint"]["center"] == [6, 3]


def test_conversation_privacy_viewer_and_example_copy(teams):
    owner, user, guest = teams
    a, b = save_drafts(owner)
    key = _publish(owner, a)
    doc = guest.get(PUBLIC + "/" + key).raise_for_status()
    for secret in (a["layout_id"], b["layout_id"], "비공개 대화", "private-map-code", "reconstruction_id"):
        assert secret not in doc.text
    for slug in ("cafe", "party", "banquet"):
        saved = user.post(PUBLIC + "/" + slug + "/copy", json={"request_id": str(uuid4())}).raise_for_status().json()
        ctx = user.get("/v1/layouts/" + saved["layout_id"]).raise_for_status().json()
        assert ctx["layout"]["revision"] == 0 and not ctx["layout"]["report"]["blocked"]
    invite = owner.post("/v1/account/invitations", json={"role": "viewer"}).raise_for_status().json()
    user.post("/v1/account/invitations/accept", json={"token": invite["token"]}).raise_for_status()
    assert user.post(PUBLIC + "/cafe/copy", json={"request_id": str(uuid4())}).status_code == 403
    assert user.post(OWN + "/preview", json=b).status_code == 403
    assert user.delete(OWN + "/" + key).status_code == 403
    assert user.get(OWN).status_code == 403
