"""A draft comparison uses saved geometry and never authorizes a traffic forecast."""

from uuid import UUID

import pytest
from edt_agent.tools import ToolFailure
from edt_api.agent import DbWorkspace
from edt_api.event_models import Layout
from edt_api.settings import Settings
from edt_api.workspaces import scoped_engine
from edt_worker.main import Worker
from fastapi.testclient import TestClient
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union
from sqlalchemy.orm import Session

from apps.api.tests.test_rehearsal_sharing import register, save_drafts
from apps.worker.tests.test_simulation_flow import add, new_layout, place

ROOT = "/v1/studio/rehearsals"
ACCESS = ROOT + "/access"


def test_lecture_access_follows_walkable_space_and_compares_the_same_targets(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team:
        register(team, "lecture-paths")
        pins = save_drafts(team)
        base = {"pins": pins, "participants": 20, "seat_target": 16, "aisle_m": 1.2}
        response = team.post(ACCESS, json=base).raise_for_status()
        assert "no-store" in response.headers["cache-control"]
        result = response.json()
        assert team.post(ACCESS, json=base).json() == result
        assert all(p["layout_id"] not in response.text for p in pins)
        rows = result["rows"]
        assert len(rows) == 2
        for row in rows:
            assert not row["issues"] and row["accessible"] >= 16 and row["aisle_m"] >= 1.2
            assert 1 <= len(row["paths"]) <= 8
            assert row["narrowest"] and LineString(row["aisle"]).distance(Point(row["narrowest"])) < 1e-5
            plan = row["plan"]
            floor = unary_union([Polygon(s) for s in plan["rooms"]])
            blocked = unary_union([Polygon(s) for s in [*plan["furniture"], *plan["obstacles"]]])
            for path in row["paths"]:
                center_line = LineString(path)
                assert floor.covers(center_line)
                assert center_line.distance(blocked) >= .349
            assert not {"wait_s", "metrics", "density_pm2", "batch_id"}.intersection(row)
        expected = max(range(2), key=lambda n: rows[n]["aisle_m"])
        assert rows[0]["aisle_m"] != rows[1]["aisle_m"]
        assert result["recommended_index"] == expected
        reverse = team.post(ACCESS, json={**base, "pins": pins[::-1]}).raise_for_status().json()
        assert reverse["recommended_index"] == 1 - expected
        assert reverse["rows"] == rows[::-1]
        assert reverse["fingerprint"] != result["fingerprint"]
        layout = team.get("/v1/layouts/" + pins[0]["layout_id"]).raise_for_status().json()
        duplicate = team.post(f"/v1/venue-versions/{layout['venue_version_id']}/design-layouts", json={
            "copy_from_layout_id": pins[0]["layout_id"], "name": "동일한 배치",
        }).raise_for_status().json()
        same = {"layout_id": duplicate["id"], "revision": 0}
        tied = team.post(ACCESS, json={**base, "pins": [same, pins[0]]}).raise_for_status().json()
        assert tied["recommended_index"] is None and "같습니다" in tied["headline"]
        cutoff = sum(row["aisle_m"] for row in rows) / 2
        tighter = team.post(ACCESS, json={**base, "aisle_m": cutoff}).raise_for_status().json()
        assert tighter["recommended_index"] == expected
        assert "통로 폭 부족" in tighter["rows"][1 - expected]["issues"]
        for inputs in ({"seat_target": 1000}, {"aisle_m": 20}, {"route_to": "stage"}):
            excluded = team.post(ACCESS, json={**base, **inputs}).raise_for_status().json()
            assert excluded["recommended_index"] is None
            assert all(row["issues"] for row in excluded["rows"])
        single = team.post(ACCESS, json={**base, "participants": 1, "seat_target": 0}).raise_for_status().json()
        assert all(len(row["paths"]) == 1 for row in single["rows"])
        assert team.post(ROOT + "/preview", json={"layouts": pins, "participants": 20}).status_code == 422
        for pin in pins:
            assert team.get(ROOT, params={"layout_id": pin["layout_id"]}).raise_for_status().json() is None


def test_draft_pins_reject_cross_team_mixed_stale_and_invalid_inputs(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as other:
        register(team, "draft-access")
        register(other, "draft-outside")
        pins = save_drafts(team)
        base = {"pins": pins, "participants": 20, "seat_target": 16, "aisle_m": 1.2}
        assert other.post(ACCESS, json=base).status_code == 404
        foreign = save_drafts(other)[1]
        assert team.post(ACCESS, json={**base, "pins": [pins[0], foreign]}).status_code == 404
        unrelated = save_drafts(team)[1]
        for data in (
            {"pins": [pins[0], unrelated]}, {"pins": pins[:1]}, {"pins": [pins[0]] * 2}, {"pins": pins * 3},
            {"participants": 0}, {"seat_target": -1}, {"aisle_m": .39}, {"budget_krw": -1}, {"room_id": "gone"},
        ):
            assert team.post(ACCESS, json={**base, **data}).status_code == 422
        before = team.post(ACCESS, json=base).raise_for_status().json()
        path = "/v1/layouts/" + pins[1]["layout_id"]
        layout = team.get(path).raise_for_status().json()
        chair = next(o for o in layout["layout"]["doc"]["objects"] if o.get("seat_count") == 1)
        team.post(path + "/commands", json={
            "base_revision": pins[1]["revision"], "commands": [{"op": "delete_object", "id": chair["id"]}],
        }).raise_for_status()
        assert team.post(ACCESS, json=base).status_code == 409
        pins[1]["revision"] += 1
        fresh = team.post(ACCESS, json=base).raise_for_status().json()
        assert fresh["fingerprint"] != before["fingerprint"]
        assert fresh["rows"][1]["seats"] == before["rows"][1]["seats"] - 1
        assert fresh["rows"][1]["issues"] and fresh["recommended_index"] == 0


@pytest.mark.slow
def test_virtual_check_in_does_not_become_a_real_event_forecast(workspace_app, workspace_database, tmp_path):
    app, _ = workspace_app
    with TestClient(app) as team:
        workspace = UUID(register(team, "virtual-check-in"))
        event, first = new_layout(team)
        place(team, first, [add("booth", "expo", [8, 4])])
        root = "/v1/events/" + event["id"]
        second = team.post(root + "/layouts", json={"name": "후보"}).raise_for_status().json()["id"]
        spec = {"layouts": [{"layout_id": first, "revision": 1}, {"layout_id": second, "revision": 0}],
                "participants": 5, "arrival_minutes": 1, "service_seconds": 4}
        fingerprint = team.post(ROOT + "/preview", json=spec).raise_for_status().json()["fingerprint"]
        trial = team.post(ROOT, json={"spec": spec, "fingerprint": fingerprint}).raise_for_status().json()
        a, b = [item["batch_id"] for item in trial["options"]]
        worker = Worker(Settings(database_url=workspace_database[0], storage_dir=tmp_path, workspace_required=True))
        try:
            for _ in range(6):
                assert worker.run_once()
        finally:
            worker.engine.dispose()
        batch = "/v1/simulation-batches/" + a
        detail = team.get(batch).raise_for_status().json()
        assert detail["status"] == "succeeded"
        playback = f"/v1/simulation-runs/{detail['representative_run_id']}/playback/manifest.json"
        assert team.get(playback).raise_for_status().json()["n_agents"] == 5
        assert team.get(root + "/simulation-batches").raise_for_status().json() == []
        assert team.get(f"/v1/layouts/{first}/simulation-batches").raise_for_status().json() == []
        for response in (
            team.get(batch + "/alternatives"), team.get(batch + "/operations-study"),
            team.post(batch + "/operations-study", json={"fingerprint": fingerprint}),
            team.post(root + "/predictions", json={"batch_id": a}),
            team.post("/v1/comparisons", json={"batch_a": a, "batch_b": b}),
        ):
            assert response.status_code == 422 and "리허설" in response.text
        assert team.get(root + "/predictions").raise_for_status().json() == []
        normal = team.post("/v1/simulation-batches", json={"layout_id": first, "run_count": 1}).raise_for_status().json()
        assert [row["id"] for row in team.get(f"/v1/layouts/{first}/simulation-batches").json()] == [normal["id"]]
        with Session(scoped_engine(app.state.engine, workspace)) as db:
            agent = DbWorkspace(db, db.get(Layout, UUID(first)), worker.storage)
            assert [row["id"] for row in agent.list_batches()] == [normal["id"]]
            with pytest.raises(ToolFailure):
                agent.batch_results(a)
