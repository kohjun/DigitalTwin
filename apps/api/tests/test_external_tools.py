"""End-to-end read, review and exactly-once approval with isolated registry and project schemas."""

import asyncio
import socket
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
import uvicorn
from edt_api.external_tools import ACCESS, TOOLS
from fastapi.testclient import TestClient

from apps.api.tests.test_events import booth, send
from apps.api.tests.test_rehearsal_sharing import register
from apps.api.tests.test_venues import ready_version


@pytest.fixture
def project(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as agent:
        workspace = register(owner, "layout-editor")
        venue, version = ready_version(owner)
        root = "/v1/venue-versions/" + version["id"]
        first, second = [owner.post(root + "/design-layouts", json={"name": label}).raise_for_status().json()["id"]
                         for label in ("좌석", "빈 홀")]
        chairs = [booth(name, [x, 3]) for name, x in (("chair", 7), ("neighbour", 9))]
        for row in chairs:
            row["object"].update(type="prop", model_preset="banquet_chair", seat_count=1,
                                 height_m=.84, tags=["secret memo"])
            row["object"]["footprint"]["size"] = [.48, .5]
        send(owner, first, 0, chairs).raise_for_status()
        key = owner.post(ACCESS, json={"venue_id": venue["id"], "name": "검증"}).raise_for_status().json()
        agent.headers.update({"Authorization": "Bearer " + key["token"], "X-Workspace-Id": workspace})
        yield owner, agent, first, second, ACCESS + "/" + key["id"] + "/proposals"


def _proposal(agent, layout_id, dx=.4):
    body = {"layout_id": layout_id, "base_revision": 1, "changes": [{"object_id": "chair", "dx_m": dx}]}
    preview = agent.post(TOOLS + "/preview", json=body).raise_for_status().json()
    return {**body, "request_id": str(uuid4()), "preview_id": preview["preview_id"]}, preview


def test_external_matches_web_and_is_project_scoped(project):
    owner, agent, first, second, _ = project
    items = agent.get(TOOLS + "/layouts").raise_for_status().json()["layouts"]
    assert {r["layout_id"] for r in items} == {first, second}
    ref = {"layout_id": first, "base_revision": 1}
    assert owner.get(TOOLS + "/layouts").status_code == 401
    inspect = agent.post(TOOLS + "/inspect", json=ref).raise_for_status()
    assert "secret memo" not in inspect.text and "model_preset" not in inspect.text
    assert inspect.json()["objects"][0]["center"] == [7, 3]
    compare = agent.post(TOOLS + "/compare", json={
        "first": ref, "second": {"layout_id": second, "base_revision": 0},
    }).raise_for_status().json()
    assert compare["same_floor_version"] and compare["second_minus_first"]["seats"] == -2
    proposal, conflict = _proposal(agent, first, 2)
    web = send(owner, first, 1, [{"op": "move_object", "id": "chair", "center": [9, 3]}],
               dry_run=True).raise_for_status().json()
    assert conflict["changes"][0]["after"]["center"] == web["doc"]["objects"][0]["footprint"]["center"]
    assert conflict["report"]["blocked"] and conflict["report"]["issues"] == web["report"]["issues"]
    assert agent.post(TOOLS + "/proposals", json=proposal).status_code == 422
    stale = agent.post(TOOLS + "/inspect", json={**ref, "base_revision": 0})
    assert stale.status_code == 409 and "r1" in stale.text and "추가 2개" in stale.text
    assert agent.post(TOOLS + "/preview", json={**ref, "changes": [], "token": "private"}).status_code == 422
    _, other_version = ready_version(owner)
    other = owner.post("/v1/venue-versions/" + other_version["id"] + "/design-layouts",
                       json={"name": "다른 장소"}).raise_for_status().json()
    assert agent.post(TOOLS + "/inspect", json={"layout_id": other["id"], "base_revision": 0}).status_code == 404


def test_explicit_approval_is_atomic_and_idempotent(project):
    owner, agent, first, _, review = project
    body, preview = _proposal(agent, first)
    endpoint = TOOLS + "/proposals"
    forged = {**body, "changes": [{"object_id": "chair", "dx_m": .6}]}
    assert agent.post(endpoint, json=forged).status_code == 409
    assert not preview["report"]["blocked"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        receipts = list(pool.map(lambda _: agent.post(endpoint, json=body).raise_for_status().json(), range(2)))
    assert receipts[0] == receipts[1] and receipts[0]["status"] == "pending"
    assert agent.post(endpoint, json=forged).status_code == 409
    assert agent.get(review).status_code == 401
    [row] = owner.get(review).raise_for_status().json()
    assert row["changes"][0]["dx_m"] == .4
    assert row["changes"][0]["before"]["center"] == [7, 3]
    assert row["changes"][0]["after"]["center"] == [7.4, 3]
    decision = review + "/" + row["id"]
    assert agent.post(decision + "/approve").status_code == 401
    assert owner.get("/v1/layouts/" + first).json()["layout"]["revision"] == 1
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: owner.post(decision + "/approve").raise_for_status().json(), range(2)))
    assert results[0] == results[1] == {"status": "approved", "revision": 2}
    assert owner.post(decision + "/reject").status_code == 409
    assert owner.get(review).json() == []
    receipt = agent.get(endpoint + "/" + body["request_id"]).raise_for_status().json()
    assert receipt == agent.post(endpoint, json=body).json() and receipt["revision"] == 2
    saved = owner.get("/v1/layouts/" + first).json()["layout"]
    assert saved["revision"] == 2 and saved["doc"]["objects"][0]["footprint"]["center"] == [7.4, 3]


def test_design_changes_are_partial_and_require_matching_preview_and_owner_review(project):
    owner, agent, first, _, review = project
    layout = "/v1/layouts/" + first
    ref = {"layout_id": first, "base_revision": 1}
    assert agent.post(TOOLS + "/inspect", json=ref).json()["objects"][0]["can_customize"]
    for revision, previous, edits in [
        (1, {}, {"material": "oak", "style": "modern"}),
        (2, {"material": "oak", "style": "modern"}, {"color": "#ccaa88"}),
    ]:
        ref["base_revision"] = revision
        body = {**ref, "changes": [{"object_id": "chair", "furniture_design": edits}]}
        preview = agent.post(TOOLS + "/preview", json=body).raise_for_status().json()
        expected = {**previous, **edits}
        change = preview["changes"][0]
        assert change["before"].get("furniture_design", {}) == previous
        assert change["after"]["furniture_design"] == expected
        proposal = {**body, "request_id": str(uuid4()), "preview_id": preview["preview_id"]}
        forged = {**proposal, "changes": [{"object_id": "chair", "furniture_design": {"material": "metal"}}]}
        assert agent.post(TOOLS + "/proposals", json=forged).status_code == 409
        assert agent.post(TOOLS + "/proposals", json=proposal).json()["status"] == "pending"
        assert owner.get(layout).json()["layout"]["revision"] == revision
        [row] = owner.get(review).raise_for_status().json()
        assert row["changes"][0]["after"]["furniture_design"] == expected
        endpoint = review + "/" + row["id"] + "/approve"
        assert agent.post(endpoint).status_code == 401
        owner.post(endpoint).raise_for_status()
        saved = owner.get(layout).json()["layout"]
        assert saved["revision"] == revision + 1
        assert saved["doc"]["objects"][0]["furniture_design"] == expected
        assert not saved["doc"]["objects"][1].get("furniture_design")
        assert agent.post(TOOLS + "/preview", json=body).status_code == 409
        assert agent.post(TOOLS + "/preview", json={**body, "base_revision": revision + 1}).status_code == 422


def test_rejection_and_concurrent_editor_changes_preserve_the_web_version(project):
    owner, agent, first, _, review = project
    endpoint = TOOLS + "/proposals"
    body, _ = _proposal(agent, first)
    agent.post(endpoint, json=body).raise_for_status()
    [row] = owner.get(review).json()
    decision = review + "/" + row["id"]
    assert owner.post(decision + "/reject").json() == {"status": "rejected", "revision": None}
    assert owner.post(decision + "/approve").status_code == 409
    assert agent.post(endpoint, json=body).json()["status"] == "rejected"
    agent.post(endpoint, json={**body, "request_id": str(uuid4())}).raise_for_status()
    [row] = owner.get(review).json()
    send(owner, first, 1, [{"op": "move_object", "id": "chair", "center": [6, 3]}]).raise_for_status()
    assert owner.post(review + "/" + row["id"] + "/approve").status_code == 409
    saved = owner.get("/v1/layouts/" + first).json()["layout"]
    assert saved["revision"] == 2 and saved["doc"]["objects"][0]["footprint"]["center"] == [6, 3]
    assert owner.delete(review.removesuffix("/proposals")).status_code == 204
    assert agent.get(TOOLS + "/layouts").status_code == 401


def test_stdio_uses_the_same_layout_and_requires_browser_approval(project):
    """Exercise the installed optional SDK over a real pipe, using a loopback API."""
    pytest.importorskip("mcp")
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    owner, agent, first, second, review = project

    async def exercise(url):
        params = StdioServerParameters(command=sys.executable, args=["-m", "edt_agent.mcp_server"], env={
            "DREYFUSSLAB_API_URL": url,
            "DREYFUSSLAB_WORKSPACE_ID": agent.headers["X-Workspace-Id"],
            "DREYFUSSLAB_TOKEN": agent.headers["Authorization"].removeprefix("Bearer "),
        })
        async with stdio_client(params) as streams, ClientSession(*streams) as session:
            await session.initialize()
            tools = (await session.list_tools()).tools
            assert {t.name for t in tools} == {"list_layouts", "inspect_layout", "compare_layouts",
                                                "preview_changes", "submit_proposal", "proposal_status"}
            assert [t.name for t in tools if not t.annotations.readOnlyHint] == ["submit_proposal"]

            async def call(tool, args):
                result = await session.call_tool(tool, args)
                assert not result.isError, result.content
                return result.structuredContent

            assert len((await call("list_layouts", {}))["layouts"]) == 2
            ref = {"layout_id": first, "base_revision": 1}
            assert (await call("inspect_layout", ref))["seat_count"] == 2
            compare = await call("compare_layouts", {"first_id": first, "first_revision": 1,
                                                       "second_id": second, "second_revision": 0})
            assert compare["second_minus_first"]["seats"] == -2
            for dx in (2, .4):
                design = {"style": "lounge", "color": "#745533", "material": "leather"}
                args = {**ref, "changes": [{"object_id": "chair", "dx_m": dx, "furniture_design": design}]}
                preview = await call("preview_changes", args)
                assert preview["changes"][0]["after"]["furniture_design"] == design
                web = send(owner, first, 1, [{"op": "move_object", "id": "chair", "center": [7 + dx, 3]}],
                           dry_run=True).raise_for_status().json()
                assert preview["report"]["issues"] == web["report"]["issues"]
                assert preview["changes"][0]["after"]["center"] == web["doc"]["objects"][0]["footprint"]["center"]
                assert preview["report"]["blocked"] == (dx == 2)
            rid = {"request_id": preview["request_id"]}
            receipt = await call("submit_proposal", {**args, **rid, "preview_id": preview["preview_id"]})
            assert receipt["status"] == "pending"
            [row] = owner.get(review).raise_for_status().json()
            owner.post(review + "/" + row["id"] + "/approve").raise_for_status()
            assert (await call("proposal_status", rid))["revision"] == 2
            saved = await call("inspect_layout", {**ref, "base_revision": 2})
            assert saved["objects"][0]["furniture_design"] == design
            owner.delete(review.removesuffix("/proposals")).raise_for_status()
            denial = await session.call_tool("list_layouts", {})
            assert denial.isError and "401" in denial.content[0].text

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(owner.app, log_level="error", lifespan="off", ws="none"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 10
            while not server.started and thread.is_alive() and time.monotonic() < deadline:
                time.sleep(.01)
            assert server.started
            asyncio.run(asyncio.wait_for(exercise(f"http://127.0.0.1:{sock.getsockname()[1]}"), timeout=75))
        finally:
            server.should_exit = True
            thread.join(timeout=10)
