"""Exercise chat as a guest, then commit exactly the chosen snapshot to a workspace."""
import uuid

import pytest
from edt_api import place_intent
from edt_api.place_actions import DraftAction
from fastapi.testclient import TestClient


def sketch(preview):
    return {key: preview[key] for key in ("place", "reconstruction_id")}


def test_model_requires_opt_in_and_authorized_workspace(workspace_app, monkeypatch):
    app, _ = workspace_app
    monkeypatch.setenv("EDT_ENABLE_PLACE_AI", "1")
    monkeypatch.setattr(app.state, "agent_available", lambda: True)
    calls = []

    def suggest(message):
        calls.append(message)
        return place_intent.Intent(op="arrange", style="social", via_model=True)

    monkeypatch.setattr(place_intent, "_suggest", suggest)
    with TestClient(app) as client:
        body = {"text": "좀 아늑하게 해줘", "active": True}
        path = "/v1/places/interpret"
        assert client.post(path, json=body).raise_for_status().json()["op"] == "help"
        client.post("/v1/account/register", json={
            "workspace_name": "공간 대화", "email": "model-user@example.test", "password": "place-chat-test-486",
        }).raise_for_status()
        assert client.post(path, json=body).raise_for_status().json()["via_model"]
        monkeypatch.delenv("EDT_ENABLE_PLACE_AI")
        assert client.post(path, json=body).raise_for_status().json()["op"] == "help"
        assert calls == [body["text"]]


def test_conversation_edit_undo_compare_and_reopen(workspace_app, monkeypatch):
    monkeypatch.delenv("EDT_ENABLE_PLACE_AI", raising=False)
    app, _ = workspace_app
    with TestClient(app) as client:
        def post(tool, body):
            result = client.post(f"/v1/places/{tool}", json=body).raise_for_status()
            assert "no-store" in result.headers["cache-control"]
            return result.json()

        def interpret(text, op, *, selected=None, active=True):
            intent = post("interpret", {"text": text, "active": active, "selected": selected})
            assert intent["op"] == op and not intent["via_model"]
            return intent

        def edit(source, intent):
            action = {k: intent[k] for k in DraftAction.model_fields}
            return post("actions", {"sketch": sketch(source), "action": action})

        intent = interpret("14 × 12m 스튜디오 만들어줘", "generate", active=False)
        original = post("preview", {"place": {k: intent[k] for k in ("category", "name", "width_m", "depth_m")}})
        assert original["glb_url"].startswith("data:model/gltf-binary;base64,")
        add = interpret("테이블 하나 추가해줘", "add")
        added = edit(original, add)
        assert edit(original, add)["reconstruction_id"] == added["reconstruction_id"]
        item = added["doc"]["objects"][-1]
        assert item["type"] == "table" and added["doc"]["objects"][:-1] == original["doc"]["objects"]
        key = item["id"]
        x, y = item["footprint"]["center"]
        moved = edit(added, interpret("오른쪽으로 50cm 옮겨줘", "move", selected=key))
        assert moved["doc"]["objects"][-1]["footprint"]["center"] == pytest.approx([x+.5, y])
        rotated = edit(moved, interpret("시계 방향으로 90도 회전", "rotate", selected=key))
        assert rotated["doc"]["objects"][-1]["footprint"]["rotation_deg"] == 270
        removed = edit(rotated, interpret("선택한 가구 삭제해줘", "remove", selected=key))
        assert removed["doc"] == original["doc"]

        # An edit never mutates its parent. Undo just restores its previous handle.
        interpret("한 단계 되돌려줘", "undo")
        restored = post("preview", sketch(rotated))
        assert restored["doc"] == rotated["doc"]
        bad = {**sketch(restored), "place": {**restored["place"], "name": "다른 장소"}}
        remove = {"op": "remove", "object_id": key}
        assert client.post("/v1/places/actions", json={"sketch": bad, "action": remove}).status_code == 409
        assert client.post("/v1/places/alternatives", json=bad).status_code == 409
        assert client.post("/v1/places/actions", json={
            "sketch": sketch(removed), "action": remove,
        }).status_code == 422

        interpret("배치안 비교해줘", "compare")
        options = post("alternatives", sketch(restored))
        assert len({opt["preview"]["reconstruction_id"] for opt in options}) == 3
        for option in options:
            preview = option["preview"]
            assert preview["floor"] == restored["floor"]
            assert not preview["report"]["blocked"] and preview["doc"] != restored["doc"]
            assert [o["id"] for o in preview["doc"]["objects"]] == [o["id"] for o in restored["doc"]["objects"]]
        choice = interpret("두 번째 배치안 선택", "select")["option"]
        assert choice == 2
        selected = options[choice - 1]["preview"]
        interpret("둘러보기", "walk")
        walk = post("walkthrough", sketch(selected))
        assert walk["walkthrough"]["polygons"] and walk["revision"] == 0

        client.post("/v1/account/register", json={
            "workspace_name": "배치 비교", "email": "place-chat@example.test", "password": "place-chat-test-123",
        }).raise_for_status()
        save = "/v1/studio/place-projects"
        request = {**sketch(selected), "request_id": str(uuid.uuid4())}
        saved = client.post(save, json=request).raise_for_status().json()
        assert client.post(save, json=request).raise_for_status().json() == saved
        assert client.post(save, json={**request, **sketch(restored)}).status_code == 409
        path = "/v1/layouts/" + saved["layout_id"]
        reopened = client.get(path).raise_for_status().json()
        assert reopened["venue_geometry"]["floors"][0] == selected["floor"]
        assert reopened["layout"]["doc"] == selected["doc"]
        assert reopened["place_evidence"] == selected["evidence"]
        assert client.get(path + "/revisions/0/walkthrough").raise_for_status().json() == walk
