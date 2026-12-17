"""The operator transfer creates editable drafts only in the nominated team."""

import json
import uuid

import pytest
from edt_api import joinus_beta as beta
from edt_api.event_models import Event
from edt_api.joinus import ROOT, SOURCE
from edt_api.models import Measurement, Venue
from edt_api.projects import ProjectStart
from edt_api.workspaces import scoped_engine
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session


def _synthetic(monkeypatch):
    venue = ProjectStart(
        request_id=uuid.uuid4(), name="검증용 도면", venue_type="party_room", environment="indoor",
        width_m=9, depth_m=6, ceiling_m=3,
        boundary_m=[(0, 0), (9, 0), (9, 6), (0, 6)],
        openings=[{"kind": "door", "edge_index": 0, "offset_m": 1, "width_m": 1, "height_m": 2}],
    ).geometry()
    floor = venue.floors[0]
    floor.openings[0] = floor.openings[0].model_copy(update={"roles": ["main_entrance", "entrance", "exit"]})
    monkeypatch.setattr(beta, "bundle_geometry", lambda: venue)
    monkeypatch.setattr(beta, "bundle_furniture", lambda: (
        {"prop_table_1": (5, 3, 0, [1.5, 1]), "prop_chair_1": (5, 3.5, 90, [.45, .5])},
        {"prop_table_1": .8, "prop_chair_1": .9},
    ))


def test_drawing_exchange_omits_assets_and_refuses_overwrite(tmp_path, monkeypatch):
    _synthetic(monkeypatch)
    path = tmp_path / "private" / "drawing.json"
    beta.export_joinus(path)
    beta.export_joinus(path)
    data = json.loads(path.read_bytes())
    assert set(data) == {"format", "geometry", "furniture"}
    assert set(data["furniture"][0]) == {"id", "size", "center", "angle", "height"}
    with pytest.raises(ValueError):
        beta._Drawing.model_validate({**data, "assets": ["raw.glb"]})
    data["furniture"][0]["id"] = "prop_unknown_1"
    with pytest.raises(ValueError, match="지원하지 않는"):
        beta._Drawing.model_validate(data).layouts()
    path.write_bytes(b"previous")
    with pytest.raises(FileExistsError):
        beta.export_joinus(path)
    assert path.read_bytes() == b"previous"


def _register(client, name):
    response = client.post("/v1/account/register", json={
        "workspace_name": name, "email": name + "@example.test", "password": "local-test-only-pass",
    })
    response.raise_for_status()
    return uuid.UUID(response.json()["active"])


def test_import_joinus_only_once_scoped_and_editable(workspace_app, tmp_path, monkeypatch):
    app, _ = workspace_app
    actual = SOURCE.is_file() and (ROOT / "room_props.glb").is_file()
    if not actual:
        _synthetic(monkeypatch)
    path = tmp_path / "drawing.json"
    beta.export_joinus(path)
    source = json.loads(path.read_bytes())
    with TestClient(app) as team, TestClient(app) as other:
        workspace_id = _register(team, "joinus")
        foreign_id = _register(other, "different")
        engine = app.state.engine
        tenant = scoped_engine(engine, workspace_id)
        info = {"workspace_id": workspace_id}
        for wrong in (engine, scoped_engine(engine, foreign_id)):
            with Session(wrong, info=info) as db, pytest.raises(ValueError, match="워크스페이스"):
                beta.import_joinus(db, None, path)
        with Session(tenant, info=info) as db:
            first = beta.import_joinus(db, None, path)
            db.rollback()
            assert db.get(Venue, first) is None
            assert beta.import_joinus(db, None, path) == first
            assert beta.import_joinus(db, None, path) == first
            assert db.scalar(select(Measurement)) is None
            assert db.scalar(select(Event)) is None
            db.commit()
        projects = team.get("/v1/studio/projects").json()
        assert len(projects) == 1 and projects[0]["status"] == "draft"
        assert projects[0]["fidelity_tier"] is None
        raw, grouped = projects[0]["layouts"]
        assert raw["name"] == "가구 원본 · 간격 검수 필요"
        assert raw["object_count"] == len(source["furniture"])
        assert grouped["name"] == "동선 검토용 · 가구 묶음"
        assert "가구 간격" in raw["model_review"]
        assert "면적" in grouped["model_review"]
        assert 0 < grouped["object_count"] < raw["object_count"]
        assert not raw["joinus_studio"] and not raw["event_name"]
        url = "/v1/layouts/" + raw["id"]
        assert other.get("/v1/studio/projects").json() == []
        assert other.get(url).status_code == 404
        body = team.get(url).json()
        assert body["event"] is None
        assert not team.get("/v1/layouts/" + grouped["id"]).json()["layout"]["report"]["blocked"]
        a = body["layout"]["doc"]["objects"][0]
        assert a["height_m"] == source["furniture"][0]["height"]
        assert a["footprint"]["center"] == source["furniture"][0]["center"]
        edit = {"op": "update_object", "id": a["id"], "label": "실측 대기"}
        team.post(url + "/commands", json={"base_revision": 0, "commands": [edit]}).raise_for_status()
        with Session(tenant, info=info) as db:
            assert beta.import_joinus(db, None, path) == first
            db.commit()
            source["furniture"][0]["height"] += .01
            path.write_text(json.dumps(source), encoding="utf-8")
            with pytest.raises(ValueError, match="덮어쓰지"):
                beta.import_joinus(db, None, path)
        assert team.get(url).json()["layout"]["doc"]["objects"][0]["label"] == "실측 대기"
