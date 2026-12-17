"""Preview, adjust and save a draft without exposing team data or recording it as measured."""

import base64
import uuid

from edt_api.event_models import LayoutRevision
from edt_api.workspaces import scoped_engine
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

PREVIEW = "/v1/places/preview"
SAVE = "/v1/studio/place-projects"
LIBRARY = "/v1/studio/projects"
PLACE = {
    "name": "검수용 카페",
    "category": "cafe",
    "width_m": 9,
    "depth_m": 7,
    "floor_label": "2층",
    "address": "테스트 거리 12",
    "source_label": "사용자 입력",
    "latitude": 37.5,
    "longitude": 127.1,
}


def register(client, name):
    response = client.post("/v1/account/register", json={
        "workspace_name": name, "email": f"{name}@example.test", "password": "local-place-test-only",
    }).raise_for_status()
    return uuid.UUID(response.json()["active"])


def test_preview_moves_are_validated_again_on_save(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as visitor, TestClient(app) as team:
        register(team, "place-checks")
        request = {"place": PLACE}
        response = visitor.post(PREVIEW, json=request).raise_for_status()
        assert "no-store" in response.headers["cache-control"]
        initial = response.json()
        prefix, data = initial["glb_url"].split(",", 1)
        assert prefix == "data:model/gltf-binary;base64"
        assert base64.b64decode(data, validate=True).startswith(b"glTF")
        assert initial["floor"]["spaces"][0]["source"] == "estimated"
        assert initial["report"]["blocked"] is False
        assert initial["report"]["seat_access"]["reachable"] > 0
        assert visitor.post(SAVE, json={**request, "request_id": str(uuid.uuid4())}).status_code == 401
        first, second, *_ = initial["doc"]["objects"]
        move = {"id": first["id"], "center": first["footprint"]["center"]}
        request_id = str(uuid.uuid4())
        for moves in (
            [{**move, "id": "not-in-this-place"}], [move, move],
            [{**move, "center": [4]}], [{**move, "center": [True, 4]}],
            [{**move, "center": ["4", 2]}], [{**move, "center": [9, 3]}],
            [{**move, "center": second["footprint"]["center"]}],
        ):
            invalid = {**request, "moves": moves}
            assert visitor.post(PREVIEW, json=invalid).status_code == 422, moves
            assert team.post(SAVE, json={**invalid, "request_id": request_id}).status_code == 422, moves
        assert team.get(LIBRARY).raise_for_status().json() == []
        assert visitor.post(PREVIEW, json=request).raise_for_status().json()["doc"] == initial["doc"]
        # A rejected adjustment must not claim the retry key.
        assert team.post(SAVE, json={**request, "request_id": request_id}).status_code == 200


def test_place_project_preserves_guest_preview_and_isolates_workspaces(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as other:
        initial = owner.post(PREVIEW, json={"place": PLACE}).raise_for_status().json()
        table = next(obj for obj in initial["doc"]["objects"] if obj["model_preset"] == "table_party")
        x, y = table["footprint"]["center"]
        move = {"id": table["id"], "center": [x + .2, y]}
        sketch = {"place": PLACE, "moves": [move]}
        adjusted = owner.post(PREVIEW, json=sketch).raise_for_status().json()
        moved = next(obj for obj in adjusted["doc"]["objects"] if obj["id"] == table["id"])
        assert moved["footprint"]["center"] == move["center"]
        workspace = register(owner, "place-owner")
        register(other, "place-other")
        body = {**sketch, "request_id": str(uuid.uuid4())}
        ids = owner.post(SAVE, json=body).raise_for_status().json()
        assert owner.post(SAVE, json=body).raise_for_status().json() == ids
        assert owner.post(SAVE, json={**body, "moves": []}).status_code == 409
        assert owner.post(SAVE, json={**body, "place": {**PLACE, "floor_label": "3층"}}).status_code == 409
        project, = owner.get(LIBRARY).raise_for_status().json()
        assert project["id"] == ids["venue_id"]
        assert project["layouts"][0]["id"] == ids["layout_id"]
        venue_path = "/v1/venues/" + ids["venue_id"]
        venue = owner.get(venue_path).raise_for_status().json()
        assert venue["address"] == PLACE["address"]
        assert venue["declared_area_m2"] is None and venue["declared_capacity"] is None
        version_path = "/v1/venue-versions/" + ids["venue_version_id"]
        version = owner.get(version_path).raise_for_status().json()
        assert version["status"] == "draft" and version["measurements"] == []
        assert version["approved_at"] is None and version["fidelity_tier"] is None
        path = "/v1/layouts/" + ids["layout_id"]
        context = owner.get(path).raise_for_status().json()
        assert context["venue_name"] == PLACE["name"] and context["event"] is None
        assert context["venue_geometry"]["floors"] == [adjusted["floor"]]
        layout = context["layout"]
        assert "추정" in layout["name"] and layout["revision"] == 0
        assert layout["doc"] == adjusted["doc"] and layout["report"] == adjusted["report"]
        revision = path + "/revisions/0"
        assert owner.get(revision).raise_for_status().json()["doc"] == adjusted["doc"]
        assert owner.get(revision + "/walkthrough").raise_for_status().json()["walkthrough"]["spawn"]
        with Session(scoped_engine(app.state.engine, workspace)) as db:
            actor = db.scalar(select(LayoutRevision.actor).where(
                LayoutRevision.layout_id == uuid.UUID(ids["layout_id"]), LayoutRevision.number == 0,
            ))
            assert actor["place_start"] == sketch
        assert other.get(LIBRARY).raise_for_status().json() == []
        for url in (venue_path, version_path, path, revision, revision + "/walkthrough"):
            assert other.get(url).status_code == 404
        independent = other.post(SAVE, json=body).raise_for_status().json()
        assert independent["layout_id"] != ids["layout_id"]
        assert owner.get("/v1/layouts/" + independent["layout_id"]).status_code == 404
        token = owner.post("/v1/account/invitations", json={"role": "viewer"}).raise_for_status().json()["token"]
        other.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
        assert other.get(path).raise_for_status().json()["layout"]["doc"] == layout["doc"]
        assert other.post(SAVE, json=body).status_code == 403
        assert other.post(SAVE, json={**body, "request_id": str(uuid.uuid4())}).status_code == 403
        assert len(owner.get(LIBRARY).raise_for_status().json()) == 1
