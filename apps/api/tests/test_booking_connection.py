"""An approval can be reused while only one PostgreSQL connection is available."""

from fastapi.testclient import TestClient
from sqlalchemy import create_engine

from edt_api.main import create_app
from edt_api.settings import Settings

from apps.api.tests.test_repeat_approved_booking import record_decision, register, repeat_body
from apps.api.tests.test_workspaces import banquet_booking, bookable_hotel


def test_accepted_booking_uses_one_connection(workspace_app, tmp_path, monkeypatch):
    app, config = workspace_app
    with TestClient(app) as owner, TestClient(app) as guest:
        register(owner, "single-connection")
        venue = bookable_hotel(owner)
        first = banquet_booking(owner, venue, "09:00", "10:00")
        source = first["layouts"][0]["id"]
        approved = record_decision(owner, guest, source)["id"]
        cookies = owner.cookies

    def bounded_engine(url, **options):
        return create_engine(url, pool_size=1, max_overflow=0, pool_timeout=0.5, **options)

    monkeypatch.setattr("edt_api.main.create_engine", bounded_engine)
    bounded = create_app(Settings(database_url=config.get_main_option("sqlalchemy.url"), storage_dir=tmp_path,
                                  workspace_required=True, prop_catalog_dir=tmp_path / "catalog"))
    try:
        with TestClient(bounded) as team:
            team.cookies.update(cookies)
            [listed] = team.get(f"/v1/events/{first['id']}/approved-booking-sources").raise_for_status().json()
            assert listed["share_id"] == approved
            detail = team.get(f"/v1/design-reviews/{approved}/booking-source").raise_for_status().json()
            assert detail["floors"][0]["layout_id"] == source
            body = repeat_body(venue["venue_version_id"], approved)
            copy = team.post("/v1/events", json=body).raise_for_status().json()
            assert team.post("/v1/events", json=body).raise_for_status().json()["id"] == copy["id"]
            new = team.get("/v1/layouts/" + copy["layouts"][0]["id"]).raise_for_status().json()
            assert new["approved_copy_source"]["layout_id"] == source
    finally:
        bounded.state.engine.dispose()
