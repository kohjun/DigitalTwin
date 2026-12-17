"""Guest event planning checks against real previews, independent of accounts and model services."""

import pytest
from edt_api.main import create_app
from edt_api.settings import Settings
from fastapi.testclient import TestClient

SOURCE = {"place": {"name": "행사 카페", "category": "cafe", "width_m": 10, "depth_m": 8}}
LECTURE = {"purpose": "lecture", "attendees": 20, "seats": 16, "aisle_m": 1.2}


@pytest.fixture(scope="module")
def guest(tmp_path_factory):
    settings = Settings(database_url="postgresql+psycopg://localhost:1/unavailable",
                        workspace_required=True, storage_dir=tmp_path_factory.mktemp("guest-plans"))
    app = create_app(settings)
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.state.engine.dispose()


def compare(guest, **changes):
    brief = {**LECTURE, **changes}
    response = guest.post("/v1/places/event-plans", json={"sketch": SOURCE, "brief": brief})
    assert response.status_code == 200
    assert "no-store" in response.headers["cache-control"]
    comparison = response.json()
    for key, value in brief.items():
        assert comparison["baseline"]["brief"][key] == value
    for item in comparison["proposals"]:
        assert item["assessment"]["brief"] == comparison["baseline"]["brief"]
        assert item["assessment"]["problems"] == []
    return comparison


def test_cafe_guest_gets_distinct_usable_lecture_options_without_replacing_current_layout(guest):
    before = guest.post("/v1/places/preview", json=SOURCE).raise_for_status().json()
    counter = next(o for o in before["doc"]["objects"] if o["model_preset"] == "bar_counter_oak")
    study = compare(guest, fixed_ids=[counter["id"]], route_to="counter", budget_krw=12000)
    assert study["baseline"]["seats"] == 12
    assert study["baseline"]["problems"]
    candidates = study["proposals"]
    assert 2 <= len(candidates) <= 3
    placements = []
    for item in candidates:
        assessment, preview = item["assessment"], item["preview"]
        assert not assessment["unverified"] and not preview["report"]["blocked"]
        assert assessment["accessible"] == preview["report"]["seat_access"]["reachable"] == 16
        assert assessment["standing"] == 4 and assessment["standing_area_m2"] >= 4
        assert assessment["route"]["width_m"] >= 1.2
        assert assessment["route"]["bottleneck"] and "카운터" in assessment["route"]["label"]
        assert assessment["extra_cost_krw"] == 12000
        objects = preview["doc"]["objects"]
        assert counter in objects and preview["floor"] == before["floor"]
        positions = sorted(o["footprint"]["center"] for o in objects if o["seat_count"])
        assert positions not in placements
        placements.append(positions)
        sketch = {field: preview[field] for field in ("place", "reconstruction_id")}
        reopened = guest.post("/v1/places/preview", json=sketch).raise_for_status().json()
        assert reopened["doc"] == preview["doc"]
    assert guest.post("/v1/places/preview", json=SOURCE).raise_for_status().json()["doc"] == before["doc"]


@pytest.mark.parametrize(("request_change", "explanation"), [
    ({"seats": 999}, "석"),
    ({"attendees": 1000}, "입석"),
    ({"aisle_m": 20}, "통로"),
    ({"budget_krw": 0}, "예산"),
])
def test_conflicting_constraints_are_explained_without_silent_relaxation(guest, request_change, explanation):
    result = compare(guest, **request_change)
    assert not result["proposals"]
    assert any(explanation in message for message in result["guidance"])


def test_unknown_stage_and_window_are_not_counted_as_met(guest):
    study = compare(guest, route_to="stage", prefer_window=True)
    guidance = " ".join(study["guidance"])
    assert "무대" in guidance and "창" in guidance
    for assessment in [study["baseline"], *(item["assessment"] for item in study["proposals"])]:
        assert assessment["window_seats"] is None
        assert assessment["route"]["width_m"] is None
        assert any("무대" in line for line in assessment["unverified"])


@pytest.mark.parametrize(("changes", "prompt"), [
    ({"room_id": "missing-room"}, "방"),
    ({"fixed_ids": ["missing-furniture"]}, "고정"),
])
def test_unresolved_scope_requests_clarification_instead_of_editing_everything(guest, changes, prompt):
    response = guest.post("/v1/places/event-plans", json={"sketch": SOURCE, "brief": {**LECTURE, **changes}})
    assert response.status_code == 422 and prompt in response.json()["detail"]


def test_requesting_an_all_standing_reception_does_not_restore_default_chairs(guest):
    options = compare(guest, purpose="networking", seats=0)["proposals"]
    assert options
    for item in options:
        assessment = item["assessment"]
        assert assessment["seats"] == 0 and assessment["standing"] == 20
        assert assessment["standing_area_m2"] >= 20
