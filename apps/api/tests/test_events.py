"""행사·배치안 API 시험. 로컬 PostgreSQL의 별도 시험 DB를 사용합니다."""

import json
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from edt_api.main import create_app
from edt_api.settings import Settings
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

ROOT = Path(__file__).parents[3]
ADMIN_URL = "postgresql+psycopg://edt:edt@127.0.0.1:5445/postgres"
TEST_URL = "postgresql+psycopg://edt:edt@127.0.0.1:5445/digitaltwin_events_test"
SAMPLE = json.loads((ROOT / "fixtures" / "venues" / "sample_hall" / "venue.json").read_text(encoding="utf-8"))
MEASURES = {"space/sp_hall/edge/0": 20.0, "space/sp_hall/edge/1": 15.0}
EVENT = {"name": "시험 행사", "event_type": "festival", "event_date": "2026-12-20", "starts_at": "14:00", "ends_at": "18:00", "expected_participants": 100}


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    admin = create_engine(ADMIN_URL, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.execute(text("DROP DATABASE IF EXISTS digitaltwin_events_test WITH (FORCE)"))
        connection.execute(text("CREATE DATABASE digitaltwin_events_test"))
    admin.dispose()
    config = Config(str(ROOT / "apps" / "api" / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", TEST_URL)
    command.upgrade(config, "head")
    app = create_app(Settings(database_url=TEST_URL, storage_dir=tmp_path_factory.mktemp("storage")))
    with TestClient(app) as test_client:
        yield test_client
    app.state.engine.dispose()


def draft_version(client):
    venue = client.post("/v1/venues", json={"name": "홀", "venue_type": "hall"}).json()
    version_id = venue["versions"][0]["id"]
    assert client.put(f"/v1/venue-versions/{version_id}/geometry", json={"revision": 0, "geometry": SAMPLE, "editor": {}}).status_code == 200
    body = {"measurements": [{"target_ref": k, "measured_m": v} for k, v in MEASURES.items()]}
    assert client.put(f"/v1/venue-versions/{version_id}/measurements", json=body).status_code == 200
    return version_id


def approved_version(client):
    version_id = draft_version(client)
    client.post(f"/v1/venue-versions/{version_id}/compile")
    assert client.post(f"/v1/venue-versions/{version_id}/approve").status_code == 200
    return version_id


def new_event(client):
    response = client.post("/v1/events", json={**EVENT, "venue_version_id": approved_version(client)})
    assert response.status_code == 201, response.text
    return response.json()


def booth(object_id, center):
    return {
        "op": "add_object",
        "object": {
            "id": object_id,
            "type": "booth",
            "label": object_id,
            "footprint": {"shape": "rect", "center": center, "size": [3, 2], "rotation_deg": 0},
            "height_m": 2.4,
        },
    }


def send(client, layout_id, revision, commands, **extra):
    return client.post(f"/v1/layouts/{layout_id}/commands", json={"base_revision": revision, "commands": commands, **extra})


def test_event_requires_an_approved_venue_version(client):
    response = client.post("/v1/events", json={**EVENT, "venue_version_id": draft_version(client)})
    assert response.status_code == 422


def test_event_end_must_follow_start(client):
    response = client.post("/v1/events", json={**EVENT, "ends_at": "13:00", "venue_version_id": approved_version(client)})
    assert response.status_code == 422


def test_new_event_has_an_empty_first_layout_and_context(client):
    event = new_event(client)
    assert [(x["name"], x["revision"], x["object_count"]) for x in event["layouts"]] == [("배치안 A", 0, 0)]
    context = client.get(f"/v1/layouts/{event['layouts'][0]['id']}").json()
    assert context["layout"]["report"]["blocked"] is False
    assert context["glb_artifact_id"] is not None
    assert context["event"]["venue_tier"] == "basic"


def test_command_creates_revision_and_reports_issues(client):
    layout_id = new_event(client)["layouts"][0]["id"]
    first = send(client, layout_id, 0, [booth("a", [8, 4])]).json()
    assert first["revision"] == 1
    second = send(client, layout_id, 1, [booth("b", [9, 4])]).json()
    assert second["revision"] == 2
    assert {i["code"] for i in second["report"]["issues"]} == {"L-02"}
    assert second["report"]["blocked"] is True


def test_stale_base_revision_is_rejected(client):
    layout_id = new_event(client)["layouts"][0]["id"]
    assert send(client, layout_id, 0, [booth("a", [8, 4])]).status_code == 200
    assert send(client, layout_id, 0, [booth("b", [12, 4])]).status_code == 409


def test_dry_run_validates_without_saving(client):
    layout_id = new_event(client)["layouts"][0]["id"]
    preview = send(client, layout_id, 0, [booth("a", [8, 4])], dry_run=True).json()
    assert (preview["revision"], len(preview["doc"]["objects"])) == (0, 1)
    assert client.get(f"/v1/layouts/{layout_id}").json()["layout"]["doc"]["objects"] == []


def test_undo_restores_content_as_a_new_revision(client):
    layout_id = new_event(client)["layouts"][0]["id"]
    send(client, layout_id, 0, [booth("a", [8, 4])])
    send(client, layout_id, 1, [{"op": "move_object", "id": "a", "center": [10, 4]}])
    undone = send(client, layout_id, 2, [{"op": "restore_revision", "number": 1}]).json()
    assert undone["revision"] == 3
    assert undone["doc"]["objects"][0]["footprint"]["center"] == [8, 4]


def test_unknown_object_and_bad_op_are_rejected(client):
    layout_id = new_event(client)["layouts"][0]["id"]
    assert send(client, layout_id, 0, [{"op": "delete_object", "id": "nope"}]).status_code == 422
    assert send(client, layout_id, 0, [{"op": "teleport", "id": "a"}]).status_code == 422


def test_layout_copy_is_independent(client):
    event = new_event(client)
    layout_a = event["layouts"][0]["id"]
    send(client, layout_a, 0, [booth("a", [8, 4])])
    copy = client.post(f"/v1/events/{event['id']}/layouts", json={"name": "배치안 B", "copy_from_layout_id": layout_a}).json()
    assert copy["object_count"] == 1
    send(client, copy["id"], 0, [{"op": "delete_object", "id": "a"}])
    assert len(client.get(f"/v1/layouts/{layout_a}").json()["layout"]["doc"]["objects"]) == 1
    assert len(client.get(f"/v1/layouts/{copy['id']}").json()["layout"]["doc"]["objects"]) == 0


def test_event_types_list_templates_with_their_participant_types(client):
    types = {t["id"]: t for t in client.get("/v1/event-types").json()}
    assert {"festival", "expo", "seminar", "concert", "networking", "party", "game"} <= set(types)
    assert [p["id"] for p in types["concert"]["profiles"]] == ["audience", "fan", "companion"]
    assert types["seminar"]["label"] == "컨퍼런스·세미나"
    assert all(t["has_starter"] for t in types.values())


def test_starter_timeline_uses_the_event_hours_and_the_given_stage(client):
    version_id = approved_version(client)
    concert = {**EVENT, "event_type": "concert", "starts_at": "19:00", "ends_at": "21:00", "venue_version_id": version_id}
    event = client.post("/v1/events", json=concert).json()
    starter = client.get(f"/v1/events/{event['id']}/starter-timeline", params={"stage_id": "stage_1"}).json()
    (show,) = starter["programs"]
    assert (show["object_id"], show["start"], show["end"], show["kind"]) == ("stage_1", "19:00", "21:00", "performance")
    # 아직 저장하지 않았으므로 수요 계획은 그대로 기본값입니다(공연 템플릿: 게이트 90분 전).
    demand = client.get(f"/v1/events/{event['id']}/demand").json()
    assert demand["is_default"] and demand["doc"]["programs"] == [] and demand["doc"]["arrival"]["gate_open"] == "17:30"
    other = client.post("/v1/events", json={**EVENT, "event_type": "custom", "venue_version_id": version_id}).json()
    assert client.get(f"/v1/events/{other['id']}/starter-timeline", params={"stage_id": "s"}).status_code == 404
