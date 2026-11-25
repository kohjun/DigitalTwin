"""둘러보기 API 시험. 로컬 PostgreSQL의 별도 시험 DB를 사용합니다."""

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
TEST_URL = "postgresql+psycopg://edt:edt@127.0.0.1:5445/digitaltwin_walkthrough_test"
SAMPLE = json.loads((ROOT / "fixtures" / "venues" / "sample_hall" / "venue.json").read_text(encoding="utf-8"))
MEASURES = {"space/sp_hall/edge/0": 20.0, "space/sp_hall/edge/1": 15.0}
EVENT = {"name": "둘러보기 시험", "event_type": "festival", "event_date": "2026-12-20", "starts_at": "14:00", "ends_at": "18:00", "expected_participants": 100}
UNKNOWN = "00000000-0000-0000-0000-000000000000"


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    admin = create_engine(ADMIN_URL, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.execute(text("DROP DATABASE IF EXISTS digitaltwin_walkthrough_test WITH (FORCE)"))
        connection.execute(text("CREATE DATABASE digitaltwin_walkthrough_test"))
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


def new_layout(client):
    version_id = draft_version(client)
    client.post(f"/v1/venue-versions/{version_id}/compile")
    assert client.post(f"/v1/venue-versions/{version_id}/approve").status_code == 200
    event = client.post("/v1/events", json={**EVENT, "venue_version_id": version_id})
    assert event.status_code == 201, event.text
    return event.json()["layouts"][0]["id"]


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


def test_venue_version_walkthrough(client):
    version_id = draft_version(client)
    response = client.get(f"/v1/venue-versions/{version_id}/walkthrough")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["revision"] == 1
    walk = body["walkthrough"]
    assert walk["schema_version"] == "1.0"
    assert len(walk["polygons"]) == 1
    assert walk["segment_count"] == sum(len(p["outer"]) + sum(len(h) for h in p["holes"]) for p in walk["polygons"])
    assert 0 < walk["area_m2"] < walk["walkable_area_m2"]
    assert walk["spawn"]["space_id"] == "sp_hall"
    assert walk["spawn"]["via"] == ["op_street", "op_main"]
    assert len(walk["geometry_sha256"]) == 64


def test_empty_venue_version_is_422(client):
    venue = client.post("/v1/venues", json={"name": "빈 공간", "venue_type": "hall"}).json()
    response = client.get(f"/v1/venue-versions/{venue['versions'][0]['id']}/walkthrough")
    assert response.status_code == 422
    assert "G-01" in response.json()["detail"]


def test_layout_walkthrough_follows_the_head_revision(client):
    layout_id = new_layout(client)
    empty = client.get(f"/v1/layouts/{layout_id}/walkthrough")
    assert empty.status_code == 200, empty.text
    assert empty.json()["revision"] == 0

    applied = client.post(f"/v1/layouts/{layout_id}/commands", json={"base_revision": 0, "commands": [booth("b1", [6, 3])]})
    assert applied.status_code == 200, applied.text

    placed = client.get(f"/v1/layouts/{layout_id}/walkthrough", params={"revision": 1})
    assert placed.status_code == 200, placed.text
    before, after = empty.json()["walkthrough"], placed.json()["walkthrough"]
    assert placed.json()["revision"] == 1
    assert after["area_m2"] == pytest.approx(before["area_m2"] - 6.0, abs=0.05)  # 3m × 2m 부스가 구멍이 됩니다
    assert after["segment_count"] == before["segment_count"] + 4
    assert after["geometry_sha256"] == before["geometry_sha256"]  # 배치는 공간 지오메트리 해시와 무관


def test_stale_layout_revision_is_409(client):
    layout_id = new_layout(client)
    assert client.post(f"/v1/layouts/{layout_id}/commands", json={"base_revision": 0, "commands": [booth("b1", [6, 3])]}).status_code == 200
    response = client.get(f"/v1/layouts/{layout_id}/walkthrough", params={"revision": 0})
    assert response.status_code == 409


def test_unknown_ids_are_404(client):
    assert client.get(f"/v1/venue-versions/{UNKNOWN}/walkthrough").status_code == 404
    assert client.get(f"/v1/layouts/{UNKNOWN}/walkthrough").status_code == 404
