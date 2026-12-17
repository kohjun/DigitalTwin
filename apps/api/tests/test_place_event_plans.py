"""A guest's event proposals become editable, private layouts after explicit save."""

import sqlite3
import uuid
from contextlib import closing

from fastapi.testclient import TestClient

PLANS = "/v1/places/event-plans"
SAVE = "/v1/studio/place-conversations"
REQUEST = "10 × 8m 카페에서 북토크 20명, 최소 16석, 통로 폭 1.2m로 비교해 줘"


def _id():
    return str(uuid.uuid4())


def _sketch(preview):
    return {"place": preview["place"], "reconstruction_id": preview["reconstruction_id"]}


def _register(client, label):
    return client.post("/v1/account/register", json={
        "workspace_name": label, "email": f"{label}@example.test", "password": "event-planning-tests",
    }).raise_for_status().json()["active"]


def test_guest_prompt_proposals_and_saved_assessment_after_editor_change(workspace_app, tmp_path):
    app, _ = workspace_app
    with TestClient(app) as client:
        intent = client.post("/v1/places/interpret", json={"text": REQUEST}).raise_for_status().json()
        assert (intent["op"], intent["then"]) == ("generate", "plan")
        sketch = {"place": {k: intent[k] for k in ("category", "name", "width_m", "depth_m")}}
        response = client.post(PLANS, json={"sketch": sketch, "brief": intent["brief"]}).raise_for_status()
        assert "no-store" in response.headers["cache-control"]
        comparison = response.json()
        baseline, plans = comparison["baseline"], comparison["proposals"]
        assert 2 <= len(plans) <= 3
        assert len({p["preview"]["reconstruction_id"] for p in plans}) == len(plans)
        assert baseline["brief"] == intent["brief"]
        for plan in plans:
            metrics = plan["assessment"]
            assert metrics["brief"] == baseline["brief"]
            assert not metrics["problems"] and not metrics["unverified"]
            assert metrics["accessible"] == 16 and metrics["standing"] == 4
            assert metrics["route"]["width_m"] >= 1.2 and metrics["route"]["bottleneck"]
            assert not plan["preview"]["report"]["blocked"]

        team = _register(client, "event-design")
        assert client.get("/v1/studio/projects").json() == []
        origin = _id()
        scenario = {"base_key": origin, "brief": intent["brief"]}
        choices = [{"key": origin, "title": "원안", "sketch": sketch, "scenario": scenario}]
        choices.extend({"key": _id(), "title": p["title"], "sketch": _sketch(p["preview"]), "scenario": scenario}
                       for p in plans[:2])
        selected = choices[1]["key"]
        body = {
            "expected_workspace_id": team, "request_id": _id(), "expected_version": 0,
            "choices": choices, "selected": selected, "messages": [{"role": "user", "text": REQUEST}],
        }
        # The server accepts constraints, never client-supplied measurements or a missing baseline.
        forged = [{**choices[0], "assessment": plans[0]["assessment"]}, *choices[1:]]
        for invalid in (choices[1:], forged):
            assert client.post(SAVE, json={**body, "choices": invalid}).status_code == 422
        saved = client.post(SAVE, json=body).raise_for_status().json()
        project = f"{SAVE}/{saved['venue_id']}"
        with closing(sqlite3.connect(tmp_path / "place-previews.sqlite3")) as cache, cache:
            cache.execute("DELETE FROM previews")
        opened = client.get(project).raise_for_status().json()
        assert opened["selected"] == selected
        before, chosen, sibling = opened["choices"]
        assert before["assessment"] == baseline
        assert chosen["scenario"] == scenario
        assert chosen["assessment"] == plans[0]["assessment"]

        chair = next(o for o in chosen["preview"]["doc"]["objects"] if o.get("seat_count") == 1)
        client.post(f"/v1/layouts/{chosen['layout_id']}/commands", json={
            "base_revision": chosen["revision"], "commands": [{"op": "delete_object", "id": chair["id"]}],
        }).raise_for_status()
        base_after, edited, other = client.get(project).raise_for_status().json()["choices"]
        assert base_after == before and other == sibling
        assert edited["revision"] == chosen["revision"] + 1
        assert edited["scenario"] == scenario
        assert edited["assessment"]["seats"] == 15
        assert edited["assessment"]["accessible"] <= 15 and edited["assessment"]["problems"]


def test_event_plan_preview_handles_remain_workspace_scoped(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as guest, TestClient(app) as other:
        _register(owner, "owner-planning")
        _register(other, "other-planning")
        original = {"place": {"category": "cafe", "name": "카페", "width_m": 10, "depth_m": 8}}
        key = _id()
        saved = owner.post(SAVE, json={
            "request_id": _id(), "expected_version": 0, "selected": key, "messages": [],
            "choices": [{"key": key, "title": "원안", "sketch": original}],
        }).raise_for_status().json()
        entry = owner.get(f"{SAVE}/{saved['venue_id']}").raise_for_status().json()["choices"][0]
        request = {"sketch": _sketch(entry["preview"]), "brief": {"purpose": "lecture", "seats": 12}}
        plan = owner.post(PLANS, json=request).raise_for_status().json()["proposals"][0]
        candidate = _sketch(plan["preview"])
        assert candidate["reconstruction_id"].startswith("w-")
        for sketch in (request["sketch"], candidate):
            assert other.post(PLANS, json={**request, "sketch": sketch}).status_code == 409
            assert guest.post(PLANS, json={**request, "sketch": sketch}).status_code == 401
        assert other.post("/v1/places/preview", json=candidate).status_code == 409
        assert owner.post("/v1/places/preview", json=candidate).json()["doc"] == plan["preview"]["doc"]
