"""AI 에이전트 API 시험: 지시 → 제안 → 승인·거절. 모델은 ScriptedModel이라 API 키가 필요 없습니다."""

import json
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from edt_agent.models.scripted import ScriptedModel
from edt_api.main import create_app
from edt_api.settings import Settings
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

ROOT = Path(__file__).parents[3]
ADMIN_URL = "postgresql+psycopg://edt:edt@127.0.0.1:5445/postgres"
TEST_URL = "postgresql+psycopg://edt:edt@127.0.0.1:5445/digitaltwin_agent_test"
SAMPLE = json.loads((ROOT / "fixtures" / "venues" / "sample_hall" / "venue.json").read_text(encoding="utf-8"))
SAMPLE_LAYOUT = json.loads((ROOT / "fixtures" / "venues" / "sample_hall" / "layout.json").read_text(encoding="utf-8"))
# 시뮬레이션은 Standard 등급 공간에서만 실행되므로 등급에 필요한 치수를 모두 넣습니다.
MEASURES = {
    "space/sp_hall/edge/0": 20.0,
    "space/sp_hall/edge/1": 15.0,
    "space/sp_hall/ceiling": 5.0,
    "space/sp_lobby/ceiling": 2.7,
    "opening/op_street/width": 2.0,
    "opening/op_main/width": 2.0,
    "opening/op_exit_e/width": 2.0,
    "span/1,6,1,9": 3.0,
}
EVENT = {"name": "에이전트 시험", "event_type": "festival", "event_date": "2026-12-20", "starts_at": "14:00", "ends_at": "18:00", "expected_participants": 100}


@pytest.fixture(scope="module")
def app(tmp_path_factory):
    admin = create_engine(ADMIN_URL, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.execute(text("DROP DATABASE IF EXISTS digitaltwin_agent_test WITH (FORCE)"))
        connection.execute(text("CREATE DATABASE digitaltwin_agent_test"))
    admin.dispose()
    config = Config(str(ROOT / "apps" / "api" / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", TEST_URL)
    command.upgrade(config, "head")
    application = create_app(Settings(database_url=TEST_URL, storage_dir=tmp_path_factory.mktemp("storage")))
    application.state.agent_available = lambda: True
    yield application
    application.state.engine.dispose()


@pytest.fixture(scope="module")
def client(app):
    with TestClient(app) as test_client:
        yield test_client


def use_model(app, *steps):
    model = ScriptedModel(list(steps))
    app.state.agent_model_factory = lambda: model
    return model


def booth(object_id, center):
    return {
        "op": "add_object",
        "object": {
            "id": object_id,
            "type": "booth",
            "label": "AI 부스",
            "footprint": {"shape": "rect", "center": center, "size": [3, 2], "rotation_deg": 0},
            "height_m": 2.4,
        },
    }


@pytest.fixture(scope="module")
def layout(client):
    venue = client.post("/v1/venues", json={"name": "홀", "venue_type": "hall"}).json()
    version_id = venue["versions"][0]["id"]
    assert client.put(f"/v1/venue-versions/{version_id}/geometry", json={"revision": 0, "geometry": SAMPLE, "editor": {"confirmations": {"fixtures_reviewed": True}}}).status_code == 200
    body = {"measurements": [{"target_ref": k, "measured_m": v} for k, v in MEASURES.items()]}
    assert client.put(f"/v1/venue-versions/{version_id}/measurements", json=body).status_code == 200
    client.post(f"/v1/venue-versions/{version_id}/compile")
    assert client.post(f"/v1/venue-versions/{version_id}/approve").status_code == 200
    event = client.post("/v1/events", json={**EVENT, "venue_version_id": version_id}).json()
    layout_id = event["layouts"][0]["id"]
    commands = [{"op": "add_object", "object": item} for item in SAMPLE_LAYOUT["objects"]]
    response = client.post(f"/v1/layouts/{layout_id}/commands", json={"base_revision": 0, "commands": commands})
    assert response.status_code == 200, response.text
    return layout_id


def propose(*options):
    return [("propose_commands", {"summary": "부스 추가", "options": [{"label": label, "commands": cmds} for label, cmds in options]})]


def revision_of(client, layout_id):
    return client.get(f"/v1/layouts/{layout_id}").json()["layout"]["revision"]


def test_status_reports_missing_credentials(app, client):
    app.state.agent_available = lambda: False
    try:
        body = client.get("/v1/agent/status").json()
        assert body["available"] is False and "ANTHROPIC_API_KEY" in body["reason"]
    finally:
        app.state.agent_available = lambda: True


def test_instruction_creates_a_pending_proposal_without_changing_the_layout(app, client, layout):
    assert client.get(f"/v1/layouts/{layout}/agent/session").json() is None
    session = client.post(f"/v1/layouts/{layout}/agent/sessions").json()
    before = revision_of(client, layout)
    model = use_model(app, [("list_objects", {})], propose(("빈자리", [booth("booth_ai_1", [13, 8])])), "빈자리에 부스를 추가하는 안을 만들었습니다.")
    response = client.post(f"/v1/agent/sessions/{session['id']}/messages", json={"text": "빈 곳에 부스 추가해줘"})
    assert response.status_code == 200, response.text
    body = response.json()
    turn = body["turns"][0]
    assert turn["tools"] == ["list_objects", "propose_commands"] and turn["grounded"]
    proposal = body["proposals"][0]
    assert proposal["status"] == "pending" and proposal["base_revision"] == before
    assert proposal["options"][0]["ok"] and proposal["options"][0]["summary"]["changes"]["added"] == ["booth_ai_1"]
    assert revision_of(client, layout) == before
    # 모델은 리비전이 붙은 지시를 받습니다.
    assert model.seen[0][0]["text"].startswith(f"[배치안 '배치안 A' 리비전 {before}]")


def test_approval_requires_the_same_revision_then_applies_as_agent(app, client, layout):
    session = client.get(f"/v1/layouts/{layout}/agent/session").json()
    proposal = session["proposals"][0]
    head = revision_of(client, layout)
    assert client.post(f"/v1/agent/proposals/{proposal['id']}/approve", json={"base_revision": head - 1}).status_code == 409
    # 잘못된 리비전으로 승인하면 제안이 낡은 것으로 바뀝니다. 새로 지시해 다시 만듭니다.
    use_model(app, propose(("빈자리", [booth("booth_ai_1", [13, 8])])), "다시 만들었습니다.")
    session = client.post(f"/v1/agent/sessions/{session['id']}/messages", json={"text": "다시"}).json()
    proposal = session["proposals"][-1]
    response = client.post(f"/v1/agent/proposals/{proposal['id']}/approve", json={"base_revision": head, "option": 0})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["proposal"]["status"] == "approved" and body["proposal"]["applied_revision"] == head + 1
    assert any(o["id"] == "booth_ai_1" for o in body["layout"]["doc"]["objects"])
    assert client.post(f"/v1/agent/proposals/{proposal['id']}/approve", json={"base_revision": head + 1}).status_code == 409


def test_options_that_add_errors_cannot_be_approved(app, client, layout):
    session = client.get(f"/v1/layouts/{layout}/agent/session").json()
    use_model(app, propose(("출구 앞", [booth("booth_ai_2", [19, 7])])), "출구 앞에 두는 안입니다.")
    session = client.post(f"/v1/agent/sessions/{session['id']}/messages", json={"text": "출구 앞에 부스"}).json()
    proposal = session["proposals"][-1]
    assert proposal["options"][0]["ok"] is False
    response = client.post(f"/v1/agent/proposals/{proposal['id']}/approve", json={"base_revision": revision_of(client, layout)})
    assert response.status_code == 422 and "새 배치 오류" in response.json()["detail"]


def test_new_instruction_supersedes_and_reject_is_recorded(app, client, layout):
    session = client.get(f"/v1/layouts/{layout}/agent/session").json()
    pending = session["proposals"][-1]
    use_model(app, propose(("왼쪽", [booth("booth_ai_3", [9, 10])])), "다른 자리입니다.")
    session = client.post(f"/v1/agent/sessions/{session['id']}/messages", json={"text": "다른 자리"}).json()
    assert next(p for p in session["proposals"] if p["id"] == pending["id"])["status"] == "stale"
    latest = session["proposals"][-1]
    assert client.post(f"/v1/agent/proposals/{latest['id']}/reject").json()["status"] == "rejected"
    model = use_model(app, "알겠습니다.")
    client.post(f"/v1/agent/sessions/{session['id']}/messages", json={"text": "그럼 그만"})
    notes = [e["text"] for e in model.seen[0] if e["role"] == "user" and e.get("kind") == "event"]
    assert notes[0].startswith("[승인]") and notes[-1].startswith("[거절]")


def test_simulation_proposal_enqueues_a_batch_on_approval(app, client, layout):
    session = client.get(f"/v1/layouts/{layout}/agent/session").json()
    use_model(app, [("propose_simulation", {"run_count": 3})], "3회 실행을 요청했습니다. 승인하면 실행됩니다.")
    session = client.post(f"/v1/agent/sessions/{session['id']}/messages", json={"text": "시뮬레이션 돌려줘"}).json()
    proposal = session["proposals"][-1]
    assert proposal["simulate"] == {"run_count": 3} and proposal["options"] == []
    body = client.post(f"/v1/agent/proposals/{proposal['id']}/approve", json={"base_revision": revision_of(client, layout)}).json()
    assert body["batch_id"] and body["simulation_error"] is None
    batch = client.get(f"/v1/simulation-batches/{body['batch_id']}").json()
    assert batch["run_count"] == 3 and batch["status"] == "queued"
    # 에이전트도 실행 목록과 진행 중 결과를 볼 수 있습니다.
    model = use_model(app, [("list_batches", {}), ("get_results", {"batch_id": body["batch_id"]})], "아직 실행 중입니다.")
    client.post(f"/v1/agent/sessions/{session['id']}/messages", json={"text": "결과?"})
    last_tools = [e for e in model.seen[-1] if e["role"] == "tool"][-1]
    results = [json.loads(r["content"]) for r in last_tools["results"]]
    assert results[0]["batches"][0]["id"] == body["batch_id"]
    assert results[1]["status"] == "queued" and "note" in results[1]


def test_model_failure_leaves_the_conversation_unchanged(app, client, layout):
    from edt_agent.models.base import ModelError

    class Broken:
        provider = "x"
        name = "x"

        def complete(self, *args):
            raise ModelError("Claude API 사용량 한도에 걸렸습니다", retryable=True)

    session = client.get(f"/v1/layouts/{layout}/agent/session").json()
    app.state.agent_model_factory = lambda: Broken()
    response = client.post(f"/v1/agent/sessions/{session['id']}/messages", json={"text": "부스"})
    assert response.status_code == 503
    assert len(client.get(f"/v1/agent/sessions/{session['id']}").json()["turns"]) == len(session["turns"])
