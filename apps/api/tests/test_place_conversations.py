"""Project conversations survive preview expiry and stay private to their design team."""
import base64
import hashlib
import json
import math
import sqlite3
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime, timedelta
from io import BytesIO

from edt_api import design_editions, place_connections
from edt_api.design_examples import hall_source_dxf
from edt_api.models import DesignEdition
from edt_api.workspace_models import EditionLink
from edt_api.workspaces import scoped_engine
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.api.tests.test_edition_glb import edition_glb

SAVE = "/v1/studio/place-conversations"
LIBRARY = "/v1/studio/projects"
PLACE = {"name": "작업실", "category": "studio", "width_m": 14, "depth_m": 12}
LOGIN = {"email": "owner@example.test", "password": "conversation-workspace-test"}
PRIVATE = "비공개 대화 https://naver.me/private-map-code"


def uid():
    return str(uuid.uuid4())


def register(client, email=LOGIN["email"]):
    account = client.post("/v1/account/register", json={
        **LOGIN, "email": email, "workspace_name": "공간 기획팀",
    }).raise_for_status().json()
    return account["active"]


def sketch(preview):
    return {field: preview[field] for field in ("place", "reconstruction_id")}


def draft(*sketches):
    choices = [{"key": uid(), "title": f"배치 {i}", "sketch": item} for i, item in enumerate(sketches)]
    selected = choices[-1]["key"]
    return {
        "name": "북토크 준비", "request_id": uid(), "expected_version": 0, "selected": selected,
        "choices": choices,
        "messages": [{"role": "user", "text": PRIVATE, "choice_key": selected},
                     {"role": "agent", "text": "이 배치로 준비했어요.", "choice_key": selected}],
    }


def update(project):
    return {
        "venue_id": project["venue_id"], "request_id": uid(), "expected_version": project["version"],
        "selected": project["selected"], "messages": project["messages"], "keep_messages": project["keep_messages"],
        "choices": [{**{k: c[k] for k in ("key", "layout_id", "revision", "title")},
                     "sketch": sketch(c["preview"])} for c in project["choices"]],
    }


def save(client, body):
    response = client.post(SAVE, json=body).raise_for_status()
    assert "no-store" in response.headers["cache-control"]
    return response.json()


def reopen(client, receipt):
    response = client.get(f"{SAVE}/{receipt['venue_id']}").raise_for_status()
    assert "no-store" in response.headers["cache-control"]
    project = response.json()
    assert project["venue_id"] == receipt["venue_id"]
    return project


def add_plant(client, source):
    return client.post("/v1/places/actions", json={
        "sketch": source, "action": {"op": "add", "kind": "plant"},
    }).raise_for_status().json()


def expire_previews(tmp_path):
    with closing(sqlite3.connect(tmp_path / "place-previews.sqlite3")) as db, db:
        db.execute("DELETE FROM previews")


def test_connected_uploads_survive_expiry_and_are_private_to_one_choice(workspace_app, tmp_path):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as mobile, TestClient(app) as outsider:
        upper = owner.post("/v1/places/import", data={"name": "위층 전시관"},
                           files={"plans": ("private-level.dxf", hall_source_dxf())}).raise_for_status().json()
        register(owner)
        register(outsider, "other@example.test")
        mobile.post("/v1/account/login", json=LOGIN).raise_for_status()
        source = {"place": PLACE}
        body = draft(source, source)
        reference = [[[0, 0], [8, 0], [8, 12], [0, 12]]]
        aligned = owner.post("/v1/places/align-level", json={"sketch": sketch(upper),
                              "reference": reference}).raise_for_status().json()
        assert aligned["turn"] == 90
        upper = add_plant(owner, sketch(aligned["preview"]))
        outside = {"door": next(d["id"] for d in upper["floor"]["openings"] if d["connects_to"] == "outside"),
                   "depth": 4, "width": 6, "kind": "terrace",
                   "items": [{"id": "yard-plant", "kind": "plant", "angle": 0, "center": [1, 3]}]}
        level = {"name": "2층", "sketch": sketch(upper), "rise": 3.2, "bottom": [1, 2], "top": [4, 1],
                 "axis": [1, 0], "run": 3, "width": 1, "kind": "turn", "yard": outside}
        yard = {"door": "entrance", "depth": 3, "width": 5}
        body["choices"][0]["connections"] = {"levels": [level], "yard": yard}
        saved = save(owner, body)
        expire_previews(tmp_path)
        assert save(owner, body) == saved
        opened = reopen(mobile, saved)
        first, second = opened["choices"]
        assert "connections" not in second
        assert first["connections"]["yard"] == yard
        linked, = first["connections"]["levels"]
        assert linked["floor"] == upper["floor"] and linked["doc"] == upper["doc"]
        assert linked["sketch"]["reconstruction_id"].startswith("w-")
        assert all(linked[k] == value for k, value in level.items() if k != "sketch")
        result = mobile.post("/v1/places/preview", json=linked["sketch"]).raise_for_status().json()
        assert result["floor"] == upper["floor"] and result["doc"] == upper["doc"]
        assert "위층 전시관" not in owner.get("/v1/layouts/" + first["layout_id"]).raise_for_status().text
        assert "위층 전시관" not in owner.get(LIBRARY).raise_for_status().text
        forged = draft(source)
        forged["choices"][0]["connections"] = {"levels": [{**level, "sketch": linked["sketch"]}]}
        assert outsider.post(SAVE, json=forged).status_code == 409
        assert outsider.get(LIBRARY).raise_for_status().json() == []
        assert save(owner, forged)["version"] == 1

        # Older clients omit connection data. Even after all previews expire a
        # rename must preserve that floor, while an explicit null removes it.
        change = update(opened)
        for choice in change["choices"]:
            del choice["sketch"]
        change["choices"][0]["title"] = "다층형"
        expire_previews(tmp_path)
        renamed = save(owner, change)
        change["choices"][0]["connections"] = None
        assert owner.post(SAVE, json=change).status_code == 409
        restored = reopen(owner, renamed)
        assert restored["choices"][0]["connections"] == first["connections"]
        change.update(request_id=uid(), expected_version=renamed["version"])
        removed = reopen(owner, save(owner, change))
        assert "connections" not in removed["choices"][0]


def test_invalid_floor_connections_do_not_create_a_project(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as client:
        register(client)
        body = draft({"place": PLACE})
        level = {"name": "2층", "sketch": {"place": PLACE}, "rise": 3.2, "bottom": [1, 2], "top": [4, 1],
                 "axis": [1, 0], "run": 3, "width": 1}
        for invalid in [{"axis": [0, 0]}, {"axis": [1, 1]}, {"bottom": [-10001, 0]}, {"rise": 1},
                        {"run": 16}, {"width": .5}, {"floor": {}}, {"doc": {}}, {"name": " "}]:
            body["choices"][0]["connections"] = {"levels": [{**level, **invalid}]}
            assert client.post(SAVE, json=body).status_code == 422
        for invalid in [{"levels": [level] * 8}, {"levels": [], "yard": {"door": "unknown", "width": 3, "depth": 3}},
                        {"levels": [], "yard": {"door": "entrance", "width": 3, "depth": 0}}]:
            body["choices"][0]["connections"] = invalid
            assert client.post(SAVE, json=body).status_code == 422
        assert client.get(LIBRARY).raise_for_status().json() == []


def test_interior_style_survives_save_walk_and_switch(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as desktop, TestClient(app) as mobile:
        base = add_plant(desktop, {"place": PLACE})
        key = base["floor"]["spaces"][0]["id"]

        def style(client, source, theme):
            response = client.post("/v1/places/actions", json={
                "sketch": sketch(source), "action": {"op": "style", "space_id": key, "interior_style": theme},
            }).raise_for_status()
            return response.json()

        natural = style(desktop, base, "natural")
        assert len(natural["doc"]["objects"]) > len(base["doc"]["objects"])
        assert style(desktop, natural, "natural")["reconstruction_id"] == natural["reconstruction_id"]
        dimmed = desktop.post("/v1/places/actions", json={
            "sketch": sketch(natural),
            "action": {"op": "lighting", "space_id": key, "brightness_pct": 0, "temperature_k": 4100},
        }).raise_for_status().json()
        assert dimmed["reconstruction_id"] != natural["reconstruction_id"]
        assert dimmed["doc"]["objects"] == natural["doc"]["objects"]
        assert dimmed["doc"]["room_interiors"][key] == {
            "style": "natural", "brightness_pct": 0, "temperature_k": 4100,
        }
        register(desktop)
        receipt = save(desktop, draft(sketch(base), sketch(natural), sketch(dimmed)))
        mobile.post("/v1/account/login", json=LOGIN).raise_for_status()
        original, styled, edited = reopen(mobile, receipt)["choices"]
        assert original["preview"]["doc"] == base["doc"]
        assert styled["preview"]["doc"] == natural["doc"]
        assert edited["preview"]["doc"] == dimmed["doc"]
        restored = mobile.post("/v1/places/preview", json=sketch(styled["preview"])).raise_for_status().json()
        assert restored["doc"] == natural["doc"]
        gallery = style(mobile, edited["preview"], "gallery")
        assert gallery["doc"]["room_interiors"][key]["temperature_k"] == 5000
        assert not any(o["id"].startswith("style_0_natural_") for o in gallery["doc"]["objects"])
        assert any(o["id"].startswith("style_0_gallery_") for o in gallery["doc"]["objects"])
        mobile.post("/v1/places/walkthrough", json=sketch(gallery)).raise_for_status()
        assert style(mobile, gallery, "none")["doc"] == base["doc"]


def test_individual_finishes_survive_expiry_and_restore_on_another_device(workspace_app, tmp_path):
    app, _ = workspace_app
    with TestClient(app) as desktop, TestClient(app) as mobile:
        styled = desktop.post("/v1/places/actions", json={
            "sketch": {"place": {**PLACE, "category": "cafe"}},
            "action": {"op": "style", "interior_style": "modern", "temperature_k": 3300},
        }).raise_for_status().json()
        chair = next(o["id"] for o in styled["doc"]["objects"] if o["model_preset"] == "chair_wood")
        room = styled["floor"]["spaces"][0]["id"]
        action = {
            "op": "customize", "space_id": room,
            "finishes": {"wall_finish": "sand", "floor_finish": "oak", "ceiling_finish": "walnut"},
            "furniture": {chair: {"color": "#9a564d", "style": "lounge", "material": "leather"}},
        }
        edited = desktop.post("/v1/places/actions", json={
            "sketch": sketch(styled), "action": action,
        }).raise_for_status().json()
        assert edited["reconstruction_id"] != styled["reconstruction_id"]
        assert edited["report"] == styled["report"]
        assert edited["doc"]["room_interiors"][room] == {
            **styled["doc"]["room_interiors"][room], **action["finishes"],
        }
        target = next(o for o in edited["doc"]["objects"] if o["id"] == chair)
        assert target["furniture_design"] == action["furniture"][chair]
        register(desktop)
        receipt = save(desktop, draft(sketch(styled), sketch(edited)))
        expire_previews(tmp_path)
        mobile.post("/v1/account/login", json=LOGIN).raise_for_status()
        original, custom = reopen(mobile, receipt)["choices"]
        assert original["preview"]["doc"] == styled["doc"]
        assert custom["preview"]["doc"] == edited["doc"]
        mobile.post("/v1/places/walkthrough", json=sketch(custom["preview"])).raise_for_status()
        reset = mobile.post("/v1/places/actions", json={
            "sketch": sketch(custom["preview"]),
            "action": {"op": "customize", "space_id": room, "finishes": {}, "furniture": {chair: {}}},
        }).raise_for_status().json()
        assert reset["doc"] == styled["doc"]


def test_final_design_is_independent_of_active_choice_and_survives_legacy_saves(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as desktop, TestClient(app) as mobile:
        register(desktop)
        mobile.post("/v1/account/login", json=LOGIN).raise_for_status()
        body = draft({"place": PLACE}, {"place": PLACE})
        first, second = body["choices"]
        first["design_final"] = second["design_final"] = True
        assert desktop.post(SAVE, json=body).status_code == 422
        assert desktop.get(LIBRARY).raise_for_status().json() == []
        second["design_final"] = False
        receipt = save(desktop, body)
        assert save(desktop, body) == receipt
        opened = reopen(mobile, receipt)
        assert opened["selected"] == second["key"]
        assert [c["design_final"] for c in opened["choices"]] == [True, False]

        # A client predating the field can still reorder and rename options without changing the final design.
        legacy = update(opened)
        legacy["choices"].reverse()
        legacy["choices"][0]["title"] = "시안 B"
        for item in legacy["choices"]:
            del item["sketch"]
        reorganized = reopen(desktop, save(mobile, legacy))
        assert [c["key"] for c in reorganized["choices"] if c["design_final"]] == [first["key"]]

        switch = update(reorganized)
        switch["choices"][0]["design_final"] = True
        chosen = reopen(mobile, save(desktop, switch))
        assert [c["key"] for c in chosen["choices"] if c["design_final"]] == [second["key"]]
        clear = update(chosen)
        for item in clear["choices"]:
            item["design_final"] = False
        cleared = save(mobile, clear)
        original = reopen(desktop, cleared)
        assert all(not c["design_final"] and c["revision"] == 0 for c in original["choices"])
        del clear["choices"][0]["design_final"]
        del clear["choices"][1]["design_final"]
        assert mobile.post(SAVE, json=clear).status_code == 409


def test_guest_options_saved_then_resumed_and_edited_on_another_device(workspace_app, tmp_path):
    app, _ = workspace_app
    with TestClient(app) as desktop, TestClient(app) as mobile, TestClient(app) as visitor:
        base = desktop.post("/v1/places/import", data={"name": "행사장", "category": "hall"},
                            files={"plans": ("private-plan.dxf", hall_source_dxf())}).raise_for_status().json()
        alternatives = desktop.post("/v1/places/alternatives", json=sketch(base)).raise_for_status().json()
        models = [base, alternatives[0]["preview"], alternatives[1]["preview"]]
        assert base["evidence"]["coverage"]["unseen"] and base["floor"]["columns"]
        body = draft(*(sketch(m) for m in models))
        assert desktop.post(SAVE, json=body).status_code == 401
        body["expected_workspace_id"] = register(desktop)
        saved = save(desktop, body)
        assert saved["version"] == 1 and saved["selected"] == body["selected"]
        assert len({c["layout_id"] for c in saved["choices"]}) == 3
        expire_previews(tmp_path)
        assert save(desktop, body) == saved
        assert desktop.post(SAVE, json={**body, "messages": []}).status_code == 409
        project, = desktop.get(LIBRARY).raise_for_status().json()
        assert project["name"] == body["name"] and len(project["layouts"]) == 3
        assert {item["id"] for item in project["layouts"]} == {c["layout_id"] for c in saved["choices"]}
        summary = project["conversation"]
        assert summary["count"] == 3 and summary["message_count"] == 2
        assert summary["selected_layout_id"] == saved["choices"][-1]["layout_id"]

        mobile.post("/v1/account/login", json=LOGIN).raise_for_status()
        opened = reopen(mobile, saved)
        assert opened["name"] == body["name"] and opened["selected"] == body["selected"]
        assert [m["text"] for m in opened["messages"]] == [m["text"] for m in body["messages"]]
        assert all(m["choice_key"] == body["selected"] for m in opened["messages"])
        assert opened["keep_messages"] and all(m["revision"] == 0 for m in opened["messages"])
        for option, source, choice in zip(opened["choices"], models, body["choices"], strict=True):
            assert option["title"] == choice["title"] and option["key"] == choice["key"]
            assert option["revision"] == 0
            for field in ("floor", "doc", "evidence", "report"):
                assert option["preview"][field] == source[field]
            walk = mobile.post("/v1/places/walkthrough", json=sketch(option["preview"])).raise_for_status()
            assert walk.json()["walkthrough"]["polygons"]

        chosen = opened["choices"][-1]
        url = "/v1/layouts/" + chosen["layout_id"]
        issued = mobile.post(url + "/shares", json={"revision": 0}).raise_for_status().json()
        public = "/v1/shared/" + issued["token"]
        frozen = visitor.get(public).raise_for_status()
        assert PRIVATE not in frozen.text and "private-map-code" not in frozen.text
        assert "private-plan.dxf" not in frozen.text and "reconstruction_id" not in frozen.text
        assert visitor.get(f"{SAVE}/{saved['venue_id']}").status_code == 401
        assert "private-map-code" not in mobile.get(url).raise_for_status().text
        assert "private-map-code" not in mobile.get(LIBRARY).raise_for_status().text

        pending = update(opened)
        modified = add_plant(mobile, pending["choices"][-1]["sketch"])
        pending["choices"][-1].update(title="화분 추가안", sketch=sketch(modified))
        pending["messages"].append({"role": "user", "text": "화분 추가", "choice_key": opened["selected"]})
        changed = save(mobile, pending)
        assert changed["version"] == saved["version"] + 1
        assert [c["revision"] for c in changed["choices"]] == [0, 0, 1]
        expire_previews(tmp_path)
        assert save(mobile, pending) == changed
        assert desktop.post(SAVE, json=update(opened)).status_code == 409
        latest = reopen(desktop, changed)
        assert latest["version"] == changed["version"]
        assert latest["messages"][-1]["text"] == "화분 추가"
        assert [m["revision"] for m in latest["messages"]] == [0, 0, 1]
        assert latest["choices"][-1]["title"] == "화분 추가안"
        for option, expected in zip(latest["choices"], [*models[:-1], modified], strict=True):
            for field in ("floor", "doc", "evidence"):
                assert option["preview"][field] == expected[field]
        assert desktop.get(url).raise_for_status().json()["layout"]["doc"] == modified["doc"]
        assert visitor.get(public).raise_for_status().json() == frozen.json()

        clearing = {**update(latest), "messages": [], "keep_messages": False, "selected": latest["choices"][0]["key"]}
        for item in clearing["choices"]:
            del item["sketch"]
        expire_previews(tmp_path)
        cleared = save(desktop, clearing)
        empty = reopen(mobile, cleared)
        assert not empty["keep_messages"] and empty["messages"] == []
        assert empty["selected"] == latest["choices"][0]["key"]
        assert [c["revision"] for c in empty["choices"]] == [0, 0, 1]
        project, = mobile.get(LIBRARY).raise_for_status().json()
        assert project["conversation"]["message_count"] == 0
        assert project["conversation"]["selected_layout_id"] == saved["choices"][0]["layout_id"]
        assert save(mobile, pending) == changed  # An old retry does not bring back deleted messages.
        assert reopen(desktop, cleared)["messages"] == []


def test_legacy_place_uses_latest_editor_version_and_rejects_stale_write(workspace_app, tmp_path):
    app, _ = workspace_app
    with TestClient(app) as owner:
        register(owner)
        original = add_plant(owner, {"place": PLACE})
        legacy = owner.post("/v1/studio/place-projects", json={
            **sketch(original), "request_id": uid(),
        }).raise_for_status().json()
        expire_previews(tmp_path)
        opened = reopen(owner, legacy)
        entry, = opened["choices"]
        project, = owner.get(LIBRARY).raise_for_status().json()
        assert project["conversation"]["version"] == 0
        assert opened["version"] == 0 and opened["messages"] == []
        assert entry["layout_id"] == legacy["layout_id"] and entry["key"] == opened["selected"]
        assert entry["preview"]["doc"] == original["doc"]

        revision = owner.post(f"/v1/layouts/{legacy['layout_id']}/commands", json={
            "base_revision": 0,
            "commands": [{"op": "delete_object", "id": original["doc"]["objects"][-1]["id"]}],
        }).raise_for_status().json()
        assert owner.post(SAVE, json=update(opened)).status_code == 409
        refreshed = reopen(owner, legacy)
        current, = refreshed["choices"]
        assert current["revision"] == 1 and current["preview"]["doc"] == revision["doc"]
        request = update(refreshed)
        request["messages"] = [{"role": "user", "text": "이 안에서 계속하기"}]
        receipt = save(owner, request)
        assert receipt["venue_id"] == legacy["venue_id"]
        assert reopen(owner, receipt)["messages"][0]["text"] == "이 안에서 계속하기"
        assert len(owner.get(LIBRARY).json()) == 1


def test_append_choice_then_recover_a_conflicting_edit_as_a_separate_project(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner:
        register(owner)
        initial = reopen(owner, save(owner, draft({"place": PLACE})))
        baseline, = initial["choices"]
        edited = add_plant(owner, sketch(baseline["preview"]))
        pending = update(initial)
        pending["choices"][0]["sketch"] = sketch(edited)

        concurrent = update(initial)
        original, = concurrent["choices"]
        del original["sketch"]
        alternative = owner.post("/v1/places/alternatives", json=sketch(baseline["preview"])).json()[0]
        added = {"key": uid(), "title": "추가한 배치", "sketch": sketch(alternative["preview"])}
        concurrent["choices"].append(added)
        concurrent["selected"] = added["key"]
        latest = save(owner, concurrent)
        assert owner.post(SAVE, json=pending).status_code == 409

        duplicate = save(owner, {**draft(sketch(edited)), "name": "수정 사본"})
        assert duplicate["venue_id"] != initial["venue_id"]
        assert reopen(owner, duplicate)["choices"][0]["preview"]["doc"] == edited["doc"]
        resumed = reopen(owner, latest)
        assert resumed["selected"] == added["key"]
        first, second = resumed["choices"]
        assert first["layout_id"] == baseline["layout_id"] and first["revision"] == 0
        assert first["preview"]["doc"] == baseline["preview"]["doc"]
        assert second["preview"]["doc"] == alternative["preview"]["doc"]
        assert len(owner.get(LIBRARY).raise_for_status().json()) == 2


def test_conversation_scope_and_private_preview_handles(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as other, TestClient(app) as guest:
        workspace = register(owner)
        outsider = register(other, "other@example.test")
        request = draft({"place": PLACE})
        assert owner.post(SAVE, json={**request, "expected_workspace_id": outsider}).status_code == 409
        saved = save(owner, {**request, "expected_workspace_id": workspace})
        path = f"{SAVE}/{saved['venue_id']}"
        opened = reopen(owner, saved)
        private = sketch(opened["choices"][0]["preview"])
        preview = {"sketch": private, "action": {"op": "style", "interior_style": "modern"}}
        assert owner.post("/v1/places/interior-preview", json=preview).status_code == 200
        assert owner.post("/v1/places/preview", json=private).status_code == 200
        assert other.get(path).status_code == 404
        assert other.post(SAVE, json=update(opened)).status_code == 404
        assert other.get(LIBRARY).json() == []
        for client, expected in ((guest, 401), (other, 409)):
            assert client.post("/v1/places/interior-preview", json=preview).status_code == expected
            for path_suffix in ("preview", "alternatives", "walkthrough"):
                assert client.post("/v1/places/" + path_suffix, json=private).status_code == expected
        independent = save(other, request)
        assert independent["venue_id"] != saved["venue_id"]
        assert other.get(path).status_code == 404
        token = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()["token"]
        other.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
        project, = other.get(LIBRARY).raise_for_status().json()
        assert "conversation" not in project
        assert other.get(path).status_code == 403
        assert other.post("/v1/places/preview", json=private).status_code == 403
        assert other.post("/v1/places/interior-preview", json=preview).status_code == 403
        assert other.post(SAVE, json=update(opened)).status_code == 403
        assert other.post(SAVE, json=request).status_code == 403
        assert reopen(owner, saved)["version"] == saved["version"]


def test_invalid_mixed_or_missing_options_never_partially_commit(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner:
        register(owner)
        source = {"place": PLACE}
        alternate = sketch(add_plant(owner, source))
        body = draft(source, alternate)
        first, second = body["choices"]
        assert owner.post(SAVE, json={**body, "selected": uid()}).status_code == 422
        assert owner.post(SAVE, json={**body, "choices": [first, first]}).status_code == 422
        assert owner.post(SAVE, json={**body, "keep_messages": False}).status_code == 422
        invalid_ref = [{"role": "agent", "text": "없는 배치", "choice_key": uid()}]
        assert owner.post(SAVE, json={**body, "messages": invalid_ref}).status_code == 422
        too_many = [second, *[{**first, "key": uid()} for _ in range(12)]]
        too_long = [{"role": "user", "text": "가" * 5001}]
        assert owner.post(SAVE, json={**body, "choices": too_many}).status_code == 422
        assert owner.post(SAVE, json={**body, "messages": too_long}).status_code == 422
        assert owner.post(SAVE, json={**body, "messages": [body["messages"][0]] * 301}).status_code == 422
        expired = {**second, "sketch": {**source, "reconstruction_id": "0" * 64}}
        assert owner.post(SAVE, json={**body, "choices": [first, expired]}).status_code == 409
        different = {**second, "sketch": {"place": {**PLACE, "width_m": 9}}}
        assert owner.post(SAVE, json={**body, "choices": [first, different]}).status_code == 422
        assert owner.get(LIBRARY).json() == []
        saved = save(owner, body)
        pending = update(reopen(owner, saved))
        pending["choices"] = pending["choices"][1:]
        assert owner.post(SAVE, json=pending).status_code == 409
        original = reopen(owner, saved)
        assert original["version"] == saved["version"] and len(original["choices"]) == 2


def _edition(project, choice):
    def floor(view, name, yard=None):
        items = []
        for obj in view["doc"]["objects"]:
            fp = obj["footprint"]
            size = fp.get("size") or [fp["radius_m"] * 2] * 2
            dimensions = " × ".join(str(math.floor(v * 1000 + .5)) for v in [*size, obj["height_m"]])
            color = obj.get("furniture_design", {}).get("color", "기본")
            items.append({"id": obj["id"], "name": "집기", "style": "기본", "color": color,
                          "material": "기본", "size": dimensions + " mm", "x": fp["center"][0], "y": fp["center"][1],
                          "rotation": fp.get("rotation_deg", 0), "quantity": 1})
        room = {"id": view["floor"]["spaces"][0]["id"], "name": "실내", "style": "기본", "floor": "마루",
                "wall": "석재", "ceiling": "콘크리트", "temperature": None, "brightness": None, "items": items}
        if design := view["doc"].get("room_interiors", {}).get(room["id"]):
            room.update(brightness=design["brightness_pct"], temperature=design["temperature_k"])
        rooms = [room]
        if yard:
            rooms.append({**room, "id": "walk-yard", "name": "야외", "items": []})
        return {"name": name, "rooms": rooms}

    links = choice.get("connections", {})
    floors = [floor(choice["preview"], "1층", links.get("yard"))]
    floors.extend(floor(level, level["name"], level.get("yard")) for level in links.get("levels", []))
    image = BytesIO()
    Image.new("RGB", (8, 8), "white").save(image, format="JPEG")
    uri = "data:image/jpeg;base64," + base64.b64encode(image.getvalue()).decode()
    return {"request_id": uid(), "expected_version": project["version"], "choice_key": choice["key"],
            "revision": choice["revision"], "title": "카페", "note": "설치 전 치수 확인", "estimated": True,
            "floors": floors, "images": [uri] + [""] * (len(floors) - 1)}


def _archive(client, path, issue, model=None):
    if model is None:
        model = edition_glb(len(issue["floors"]))
    return client.post(path + "/archive", data={"body": json.dumps(issue, ensure_ascii=False)},
                       files={"model": ("archive.glb", model, "model/gltf-binary")})


def test_edition_requires_archive_and_preserves_legacy_receipts(workspace_app, monkeypatch):
    app, _ = workspace_app
    with TestClient(app) as owner:
        workspace = register(owner)
        body = draft({"place": PLACE})
        body["choices"][0]["design_final"] = True
        opened = reopen(owner, save(owner, body))
        path = f"{SAVE}/{opened['venue_id']}/editions"
        issue = _edition(opened, opened["choices"][0])
        assert owner.post(path, json=issue).status_code == 422
        assert owner.post(path + "/archive", json=issue).status_code == 415
        assert owner.post(path + "/archive", files={"model": ("archive.glb", edition_glb())}).status_code == 422
        assert _archive(owner, path, issue, b"").status_code == 422
        assert _archive(owner, path, issue, b"not a model").status_code == 422
        invalid = _archive(owner, path, {"private": PRIVATE}, edition_glb())
        assert invalid.status_code == 422 and PRIVATE not in invalid.text
        with monkeypatch.context() as patch:
            patch.setattr(design_editions, "MAX_MODEL_BYTES", 128)
            assert _archive(owner, path, issue).status_code == 413
            patch.setattr(design_editions, "_UPLOAD_LIMIT", 128)
            assert _archive(owner, path, issue).status_code == 413
        assert owner.get(path).json() == []

        # Real reports with multiple JPEGs can exceed the parser's default text limit.
        report = json.dumps(issue) + " " * 1024**2
        first = owner.post(path + "/archive", data={"body": report},
                           files={"model": ("archive.glb", edition_glb())}).raise_for_status().json()
        database = scoped_engine(app.state.engine, uuid.UUID(workspace))
        # A damaged archive must not silently return new geometry from the editable project.
        with Session(database) as db, db.begin():
            row = db.scalar(select(DesignEdition))
            row.model_sha256 = "0" * 64
        assert owner.get(path + "/1/model").status_code == 500
        # Pre-archive rows have no GLB. They stay readable and cannot be backfilled by retries.
        with Session(database) as db, db.begin():
            row = db.scalar(select(DesignEdition))
            row.model_data = row.model_size = row.model_sha256 = row.model_format = None
            row.scene = {key: value for key, value in row.scene.items() if key != "whiteboxes"}
        recovered = owner.post(path, json=issue).raise_for_status().json()
        assert recovered.get("archive") is None and recovered["issued_at"] == first["issued_at"]
        assert owner.get(path + "/1").raise_for_status().json()["images"] == issue["images"]
        assert owner.get(path + "/1/model").status_code == 404
        assert _archive(owner, path, issue).status_code == 409
        second = _archive(owner, path, {**issue, "request_id": uid()}).raise_for_status().json()
        assert second["number"] == 2 and second["archive"]


def test_edition_survives_external_edit_upper_floor_change_and_preview_expiry(workspace_app, tmp_path, monkeypatch):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as mobile:
        register(owner)
        mobile.post("/v1/account/login", json=LOGIN).raise_for_status()
        body = draft({"place": PLACE})
        first, = body["choices"]
        first["design_final"] = True
        first["connections"] = {"levels": [{
            "name": "2층", "sketch": {"place": {**PLACE, "name": "위층"}}, "rise": 3.2,
            "bottom": [1, 2], "top": [4, 1], "axis": [1, 0], "run": 3, "width": 1, "kind": "turn",
        }], "yard": {"door": "entrance", "width": 4, "depth": 3}}
        opened = reopen(owner, save(owner, body))
        path = f"{SAVE}/{opened['venue_id']}/editions"
        choice, = opened["choices"]
        issue = _edition(opened, choice)
        assert _archive(owner, path, {**issue, "images": [""]}).status_code == 409
        assert _archive(owner, path, {**issue, "images": ["https://secret.invalid", ""]}).status_code == 422
        assert _archive(owner, path, issue, edition_glb(1)).status_code == 422
        assert owner.get(path).json() == []
        with ThreadPoolExecutor(max_workers=2) as pool:
            first, retry = pool.map(lambda client: _archive(client, path, issue).raise_for_status().json(),
                                    (owner, mobile))
        assert first["issued_at"] == retry["issued_at"] and first["number"] == retry["number"]
        assert first["number"] == 1 and first["status"] == "issued"
        digest = hashlib.sha256(edition_glb(2)).hexdigest()
        assert first["archive"] == retry["archive"] == {"format": "glb-v1", "sha256": digest, "size": len(edition_glb(2))}
        assert _archive(owner, path, {**issue, "title": "중복 요청"}).status_code == 409
        assert _archive(owner, path, issue, edition_glb(2, "changed")).status_code == 409
        assert owner.post(path, json=issue).status_code == 409

        owner.post(f"/v1/layouts/{choice['layout_id']}/commands", json={
            "base_revision": 0, "commands": [{"op": "delete_object", "id": choice["preview"]["doc"]["objects"][-1]["id"]}],
        }).raise_for_status()
        latest = reopen(mobile, opened)
        edited = latest["choices"][0]
        assert edited["design_recheck"] and not edited["design_final"]
        assert _archive(mobile, path, _edition(latest, edited)).status_code == 409
        assert _archive(owner, path, {**issue, "request_id": uid()}).status_code == 409
        change = update(latest)
        change["choices"][0].update(connections=None, design_final=True)
        current = reopen(mobile, save(mobile, change))
        v2 = _archive(mobile, path, _edition(current, current["choices"][0])).raise_for_status().json()
        assert "connections" not in v2["choice"] and v2["number"] == 2
        expire_previews(tmp_path)

        def broken_renderer(*args):
            raise RuntimeError("the old renderer was retired")

        with monkeypatch.context() as patch:
            patch.setattr(place_connections, "build_glb", broken_renderer)
            assert _archive(owner, path, issue).raise_for_status().json()["number"] == 1
            original = mobile.get(path + "/1/model").raise_for_status()
            restored = mobile.get(path + "/1").raise_for_status().json()
        assert original.headers["content-type"] == "model/gltf-binary"
        assert "no-store" in original.headers["cache-control"]
        assert original.headers["x-content-sha256"] == digest
        assert original.content == edition_glb(2)
        assert owner.get(path + "/2/model").raise_for_status().content == edition_glb(1)
        assert v2["archive"]["sha256"] != digest
        assert restored["archive"] == first["archive"]
        assert restored["choice"]["preview"]["glb_url"] == first["choice"]["preview"]["glb_url"]
        assert restored["choice"]["connections"] == first["choice"]["connections"]
        upper = restored["choice"]["connections"]["levels"][0]
        assert upper["preview"]["glb_url"].startswith("data:model/gltf-binary;base64,")
        assert upper["preview"]["doc"] == upper["doc"]
        for field in ("title", "note", "issued_at", "images", "floors"):
            assert first[field] == restored[field]
        assert restored["choice"]["preview"]["doc"] == choice["preview"]["doc"]
        assert [v["number"] for v in mobile.get(path).json()] == [2, 1]
        assert reopen(owner, current)["choices"][0]["preview"]["doc"] == v2["choice"]["preview"]["doc"]


def test_edition_links_hide_private_data_and_keep_reviews_on_revocation(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as outsider, TestClient(app) as visitor:
        register(owner)
        register(outsider, "other@example.test")
        base = owner.post("/v1/places/actions", json={
            "sketch": {"place": {**PLACE, "category": "cafe"}},
            "action": {"op": "style", "interior_style": "modern", "temperature_k": 3300},
        }).raise_for_status().json()
        chair = next(o["id"] for o in base["doc"]["objects"] if o["model_preset"] == "chair_wood")
        edited = owner.post("/v1/places/actions", json={"sketch": sketch(base), "action": {
            "op": "customize", "space_id": base["floor"]["spaces"][0]["id"], "finishes": {"wall_finish": "sand"},
            "furniture": {chair: {"color": "#9a564d", "material": "leather"}},
        }}).raise_for_status().json()
        body = draft(sketch(edited))
        body["choices"][0]["design_final"] = True
        opened = reopen(owner, save(owner, body))
        path = f"{SAVE}/{opened['venue_id']}/editions"
        choice = opened["choices"][0]
        issue = _edition(opened, choice)
        assert _archive(outsider, path, issue).status_code == 404
        assert visitor.get(path).status_code == 401
        model = edition_glb(1, "private-model")
        _archive(owner, path, issue, model).raise_for_status()
        assert outsider.get(path + "/1/model").status_code == 404
        assert visitor.get(path + "/1/model").status_code == 401
        links = path + "/1/links"
        assert outsider.get(path + "/1").status_code == 404
        assert outsider.post(links, json={"days": 1}).status_code == 404
        readonly = owner.post(links, json={"days": 1}).raise_for_status().json()
        review = {"author": "검토자", "decision": "changes", "floor": 0, "room": 0, "item": 0, "note": "밝은 색으로"}
        public = "/v1/edition-reviews/"
        assert visitor.post(public + readonly["token"], json=review).status_code == 403
        shared = owner.post(links, json={"days": 1, "allow_review": True}).raise_for_status().json()
        url = public + shared["token"]
        response = visitor.get(url).raise_for_status()
        assert response.json()["archived"] is True and "archive" not in response.json()
        assert hashlib.sha256(model).hexdigest() not in response.text
        assert "data:model/gltf-binary" not in response.text and "whiteboxes" not in response.text
        assert "private-model" not in response.text
        assert visitor.get(url + "/model").status_code == 404
        assert "no-store" in response.headers["cache-control"]
        assert all(private not in response.text for private in
                   [PRIVATE, opened["venue_id"], choice["layout_id"], choice["preview"]["reconstruction_id"], PLACE["name"]])
        scene, = response.json()["scene"]
        assert scene["doc"]["room_interiors"]["room_1"]["wall_finish"] == "sand"
        assert any(o.get("furniture_design", {}).get("material") == "leather" for o in scene["doc"]["objects"])
        assert visitor.post(url, json={**review, "room": 999}).status_code == 422
        assert visitor.post(url, json=review, headers={"Origin": "https://foreign.test"}).status_code == 403
        for _ in range(2):
            assert visitor.post(url, json=review).raise_for_status().json() == {"ok": True}
        assert owner.get(path).json()[0]["status"] == "changes"
        assert len(owner.get(path + "/1").json()["reviews"]) == 1
        assert visitor.post(url, json={**review, "decision": "approved", "note": ""}).status_code == 200
        assert owner.delete(links + "/" + shared["id"]).status_code == 204
        assert visitor.get(url).status_code == visitor.post(url, json=review).status_code == 404
        private = owner.get(path + "/1").json()
        assert len(private["reviews"]) == 2 and private["status"] == "approved"
        assert len(private["links"]) == 1 and "token" not in private["links"][0]
        assert visitor.get(public + readonly["token"]).status_code == 200
        with Session(app.state.engine) as db, db.begin():
            db.get(EditionLink, uuid.UUID(readonly["id"])).expires_at = datetime.now(UTC) - timedelta(days=1)
        assert visitor.get(public + readonly["token"]).status_code == 404
        assert not owner.get(path + "/1").json()["links"]
        next_issue = _archive(owner, path, {**issue, "request_id": uid(), "title": "2차"}).raise_for_status().json()
        assert next_issue["status"] == "issued" and not next_issue["reviews"] and not next_issue["links"]


def test_edition_rejects_stale_connected_floor_when_base_revision_is_unchanged(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as viewer:
        register(owner)
        register(viewer, "viewer@example.test")
        token = owner.post("/v1/account/invitations", json={"role": "viewer"}).raise_for_status().json()["token"]
        viewer.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
        body = draft({"place": PLACE})
        body["choices"][0]["design_final"] = True
        opened = reopen(owner, save(owner, body))
        path = f"{SAVE}/{opened['venue_id']}/editions"
        issue = _edition(opened, opened["choices"][0])
        assert viewer.get(path).status_code == 403
        assert _archive(viewer, path, issue).status_code == 403
        assert viewer.get(path + "/1/model").status_code == 403
        assert _archive(owner, path, {**issue, "expected_version": 42}).status_code == 409
        assert _archive(owner, path, {**issue, "estimated": False}).status_code == 409
        item = issue["floors"][0]["rooms"][0]["items"][0]
        original = item["x"]
        item["x"] += .5
        assert _archive(owner, path, issue).status_code == 409
        item["x"] = original
        # A legacy client can attach a second floor without touching the base layout.
        legacy = update(opened)
        legacy["choices"][0]["connections"] = {"levels": [{
            "name": "추가 층", "sketch": {"place": {**PLACE, "name": "위층"}}, "rise": 3.2,
            "bottom": [1, 2], "top": [4, 1], "axis": [1, 0], "run": 3, "width": 1,
        }]}
        current = reopen(owner, save(owner, legacy))
        updated = current["choices"][0]
        assert updated["revision"] == issue["revision"]
        assert updated["design_recheck"] and not updated["design_final"]
        assert _archive(owner, path, issue).status_code == 409
        assert _archive(owner, path, _edition(current, updated)).status_code == 409
        assert owner.get(path).json() == []
