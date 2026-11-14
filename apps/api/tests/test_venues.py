"""공간 등록 API 시험. 로컬 PostgreSQL(infra/docker-compose.yml)의 별도 시험 DB를 사용합니다."""

import io
import json
from pathlib import Path

import ezdxf
import pytest
from alembic import command
from alembic.config import Config
from edt_api.main import create_app
from edt_api.settings import Settings
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine, text

ROOT = Path(__file__).parents[3]
ADMIN_URL = "postgresql+psycopg://edt:edt@127.0.0.1:5445/postgres"
TEST_URL = "postgresql+psycopg://edt:edt@127.0.0.1:5445/digitaltwin_test"
SAMPLE = json.loads((ROOT / "fixtures" / "venues" / "sample_hall" / "venue.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def database():
    admin = create_engine(ADMIN_URL, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.execute(text("DROP DATABASE IF EXISTS digitaltwin_test WITH (FORCE)"))
        connection.execute(text("CREATE DATABASE digitaltwin_test"))
    admin.dispose()
    config = Config(str(ROOT / "apps" / "api" / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", TEST_URL)
    command.upgrade(config, "head")
    return TEST_URL


@pytest.fixture(scope="module")
def client(database, tmp_path_factory):
    app = create_app(Settings(database_url=database, storage_dir=tmp_path_factory.mktemp("storage")))
    with TestClient(app) as test_client:
        yield test_client
    app.state.engine.dispose()


def new_venue(client, name="시험 홀"):
    response = client.post("/v1/venues", json={"name": name, "venue_type": "hall"})
    assert response.status_code == 201
    return response.json()


def ready_version(client):
    """샘플 구조를 저장하고 Standard 조건을 채운 초안을 돌려줍니다."""
    venue = new_venue(client)
    version_id = venue["versions"][0]["id"]
    saved = client.put(
        f"/v1/venue-versions/{version_id}/geometry",
        json={"revision": 0, "geometry": SAMPLE, "editor": {"confirmations": {"fixtures_reviewed": True}}},
    )
    assert saved.status_code == 200, saved.text
    measured = {
        "space/sp_hall/edge/0": 20.0,
        "space/sp_hall/edge/1": 15.0,
        "space/sp_hall/ceiling": 5.0,
        "space/sp_lobby/ceiling": 2.7,
        "opening/op_street/width": 2.0,
        "opening/op_main/width": 2.0,
        "opening/op_exit_e/width": 2.0,
        "span/1,6,1,9": 3.0,
    }
    body = {"measurements": [{"target_ref": k, "measured_m": v} for k, v in measured.items()]}
    response = client.put(f"/v1/venue-versions/{version_id}/measurements", json=body)
    assert response.status_code == 200, response.text
    return venue, response.json()


def test_new_venue_starts_with_an_empty_draft(client):
    venue = new_venue(client)
    assert [(v["number"], v["status"]) for v in venue["versions"]] == [(1, "draft")]
    version = client.get(f"/v1/venue-versions/{venue['versions'][0]['id']}").json()
    assert version["report"]["compiled_ok"] is False
    assert version["report"]["quality"]["tier"] is None


def test_measurements_produce_standard_tier(client):
    _, version = ready_version(client)
    assert version["report"]["compiled_ok"] is True
    assert version["report"]["quality"]["tier"] == "standard"


def test_stale_revision_is_rejected(client):
    venue = new_venue(client)
    version_id = venue["versions"][0]["id"]
    body = {"revision": 0, "geometry": SAMPLE, "editor": {}}
    assert client.put(f"/v1/venue-versions/{version_id}/geometry", json=body).status_code == 200
    assert client.put(f"/v1/venue-versions/{version_id}/geometry", json=body).status_code == 409


def test_invalid_geometry_is_rejected(client):
    venue = new_venue(client)
    body = {"revision": 0, "geometry": {**SAMPLE, "units": "cm"}, "editor": {}}
    assert client.put(f"/v1/venue-versions/{venue['versions'][0]['id']}/geometry", json=body).status_code == 422


def test_approval_requires_a_current_3d_model(client):
    _, version = ready_version(client)
    assert client.post(f"/v1/venue-versions/{version['id']}/approve").status_code == 422


def test_compile_returns_a_downloadable_glb_and_is_cached(client):
    _, version = ready_version(client)
    first = client.post(f"/v1/venue-versions/{version['id']}/compile").json()
    second = client.post(f"/v1/venue-versions/{version['id']}/compile").json()
    assert first["artifacts"][0]["id"] == second["artifacts"][0]["id"]
    assert first["walkable_area_m2"] > 250
    glb = client.get(f"/v1/artifacts/{first['artifacts'][0]['id']}/content")
    assert glb.status_code == 200
    assert glb.content[:4] == b"glTF"


def test_approved_version_is_immutable_and_new_version_supersedes(client):
    venue, version = ready_version(client)
    client.post(f"/v1/venue-versions/{version['id']}/compile")
    approved = client.post(f"/v1/venue-versions/{version['id']}/approve")
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "approved"
    assert approved.json()["fidelity_tier"] == "standard"

    locked = client.put(
        f"/v1/venue-versions/{version['id']}/geometry", json={"revision": version["revision"], "geometry": SAMPLE, "editor": {}}
    )
    assert locked.status_code == 409

    second = client.post(f"/v1/venues/{venue['id']}/versions", json={"parent_version_id": version["id"]}).json()
    assert (second["number"], second["status"], second["report"]["quality"]["tier"]) == (2, "draft", "standard")
    assert client.post(f"/v1/venues/{venue['id']}/versions", json={"parent_version_id": version["id"]}).status_code == 409

    client.post(f"/v1/venue-versions/{second['id']}/compile")
    assert client.post(f"/v1/venue-versions/{second['id']}/approve").status_code == 200
    brief = client.get(f"/v1/venues/{venue['id']}").json()["versions"]
    assert [v["status"] for v in brief] == ["superseded", "approved"]


def test_image_plan_upload_reports_size_and_serves_content(client):
    venue = new_venue(client)
    buffer = io.BytesIO()
    Image.new("RGB", (640, 480), "white").save(buffer, format="PNG")
    response = client.post(
        f"/v1/venues/{venue['id']}/assets",
        data={"kind": "floor_plan"},
        files={"file": ("plan.png", buffer.getvalue(), "image/png")},
    )
    assert response.status_code == 201, response.text
    asset = response.json()
    assert asset["meta"]["image_size"] == [640, 480]
    assert client.get(f"/v1/assets/{asset['id']}/content").headers["content-type"] == "image/png"


def test_file_type_is_decided_by_content_not_name(client):
    venue = new_venue(client)
    response = client.post(
        f"/v1/venues/{venue['id']}/assets",
        data={"kind": "floor_plan"},
        files={"file": ("plan.png", b"this is not an image at all", "image/png")},
    )
    assert response.status_code == 415


def test_pdf_plan_is_rendered_to_an_image(client):
    venue = new_venue(client)
    buffer = io.BytesIO()
    Image.new("RGB", (200, 100), "white").save(buffer, format="PDF")
    asset = client.post(
        f"/v1/venues/{venue['id']}/assets",
        data={"kind": "floor_plan"},
        files={"file": ("plan.pdf", buffer.getvalue(), "application/pdf")},
    ).json()
    assert asset["meta"]["image_size"][0] > 100
    content = client.get(f"/v1/assets/{asset['id']}/content")
    assert content.content[:4] == b"\x89PNG"


def test_dxf_upload_extracts_rooms_in_metres(client, tmp_path):
    document = ezdxf.new(units=4)  # 밀리미터
    modelspace = document.modelspace()
    modelspace.add_lwpolyline([(1000, 1000), (21000, 1000), (21000, 16000), (1000, 16000)], close=True)
    modelspace.add_line((1000, 1000), (21000, 16000))
    path = tmp_path / "plan.dxf"
    document.saveas(path)

    venue = new_venue(client)
    asset = client.post(
        f"/v1/venues/{venue['id']}/assets",
        data={"kind": "floor_plan"},
        files={"file": ("plan.dxf", path.read_bytes(), "application/dxf")},
    ).json()
    preview = client.get(f"/v1/assets/{asset['id']}/dxf").json()
    assert preview["unit_to_m"] == 0.001
    assert preview["polygons"] == [[[0.0, 0.0], [20.0, 0.0], [20.0, 15.0], [0.0, 15.0]]]
    assert preview["lines"] == [[0.0, 0.0, 20.0, 15.0]]


def test_broken_dxf_is_a_client_error_not_a_crash(client):
    venue = new_venue(client)
    response = client.post(
        f"/v1/venues/{venue['id']}/assets",
        data={"kind": "floor_plan"},
        files={"file": ("plan.dxf", b"0\nSECTION\n2\nHEADER\ngarbage", "application/dxf")},
    )
    assert response.status_code == 422
