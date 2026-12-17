"""Rebook the exact installation chosen by a customer from its durable team record."""

import uuid
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from edt_api.workspaces import schema_name

from apps.api.tests.test_workspaces import add_roof_chair, banquet_booking, bookable_hotel, bookable_roof_house, booking_stock_url


def register(client, team):
    return client.post("/v1/account/register", json={
        "workspace_name": team, "email": team + "@example.test", "password": "approved-booking-fixture",
    }).raise_for_status().json()["active"]


def repeat_body(version, share):
    return {
        "venue_version_id": version, "name": "다음 달 연회", "event_type": "banquet", "event_date": "2027-02-18",
        "starts_at": "13:30", "ends_at": "16:00", "expected_participants": 16, "staff_count": 3,
        "approved_review_id": share, "copy_request_id": str(uuid.uuid4()),
    }


def record_decision(team, guest, layout, revision=0, *, decision="approved", option=None, **publication):
    issued = team.post(f"/v1/layouts/{layout}/shares", json={
        "revision": revision, "allow_review": True, **publication,
    }).raise_for_status().json()
    guest.post("/v1/shared/" + issued["token"] + "/review", json={
        "submission_id": str(uuid.uuid4()), "decision": decision, "option": option,
        "reviewer": "연회 의뢰팀", "note": "테이블 간격 확인",
    }).raise_for_status()
    return issued


def revision_path(layout, number):
    return f"/v1/layouts/{layout}/revisions/{number}"


def remove_object(team, layout, revision, object_id):
    return team.post(f"/v1/layouts/{layout}/commands", json={
        "base_revision": revision, "commands": [{"op": "delete_object", "id": object_id}],
    }).raise_for_status().json()


def measure(team, url, target, actual, tolerance):
    team.post(url, json={
        "kind": target["kind"], "key": target["key"], "planned": target["planned"],
        "actual": actual, "tolerance": tolerance, "measured_by": "현장팀", "submission_id": str(uuid.uuid4()),
    }).raise_for_status()


def test_repeat_keeps_chosen_layout_and_common_floor_after_revocation(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest:
        workspace = register(team, "roof-installers")
        project, roof = bookable_roof_house(team)
        version = project["venue_version_id"]
        old = banquet_booking(team, project, "09:00", "12:00")
        primary = old["layouts"][0]["id"]
        alternative = team.post("/v1/events/" + old["id"] + "/layouts", json={
            "name": "정원 리셉션", "copy_from_layout_id": primary,
        }).raise_for_status().json()["id"]
        remove_object(team, alternative, 0, "chair_a")
        roof_pin = {"layout_id": roof, "revision": 0}
        chosen = team.get(revision_path(alternative, 1)).raise_for_status().json()
        upper = team.get(revision_path(roof, 0)).raise_for_status().json()
        assert chosen["doc"] != team.get(revision_path(primary, 0)).json()["doc"]
        assert not team.get(f"/v1/layouts/{primary}").json().get("approved_copy_source")
        assert upper["event_id"] is None
        issued = record_decision(team, guest, primary, alternative={"layout_id": alternative, "revision": 1},
                                 additional_layouts=[roof_pin], option="b")
        record_decision(team, guest, primary, decision="changes_requested")
        expected = [issued["alternative"], issued["scope"][1]]
        team.put(booking_stock_url(alternative, 1), json={
            "action": "reserve", "expected_version": 0, "additional_layouts": [roof_pin],
        }).raise_for_status()
        log = revision_path(roof, 0) + "/installation-checks"
        stock = next(t for t in team.get(log).raise_for_status().json()["targets"] if t["kind"] == "stock")
        measure(team, log, stock, 0, 0)
        add_roof_chair(team, roof)
        remaining_object = chosen["doc"]["objects"][0]["id"]
        remove_object(team, alternative, 1, remaining_object)
        team.delete(f"/v1/layouts/{primary}/shares/" + issued["id"]).raise_for_status()
        assert guest.get("/v1/shared/" + issued["token"]).status_code == 404

        menu = "/v1/events/" + old["id"] + "/approved-booking-sources"
        [listed] = team.get(menu).raise_for_status().json()
        assert (listed["share_id"], listed["option"], listed["revision"], listed["floor_count"]) == (issued["id"], "b", 1, 2)
        assert listed["layout_name"] == expected[0]["layout_name"]
        source_url = "/v1/design-reviews/" + issued["id"] + "/booking-source"
        source = team.get(source_url).raise_for_status().json()
        assert (source["event_id"], source["event_name"], source["venue_version_id"]) == (old["id"], old["name"], version)
        for floor, pin in zip(source["floors"], expected, strict=True):
            assert {key: floor[key] for key in pin} == pin
        assert [(floor["measured_items"], floor["outside_tolerance"], floor["below_minimum"])
                for floor in source["floors"]] == [(0, 0, 0), (1, 1, 0)]

        body = repeat_body(version, issued["id"])
        ready = Barrier(2)
        def repeat(_):
            with TestClient(app) as operator:
                operator.cookies.update(team.cookies)
                ready.wait(timeout=15)
                return operator.post("/v1/events", json=body).raise_for_status().json()

        with ThreadPoolExecutor(max_workers=2) as pool:
            first, replay = pool.map(repeat, range(2))
        assert replay["id"] == first["id"] and replay["layouts"] == first["layouts"]
        assert len(team.get("/v1/events").raise_for_status().json()) == 2
        assert team.post("/v1/events", json={**body, "staff_count": 8}).status_code == 409
        assert first["event_date"] == body["event_date"] and first["expected_participants"] == 16
        second = team.get("/v1/events/" + first["id"]).raise_for_status().json()
        assert [l["name"] for l in second["layouts"]] == [pin["layout_name"] for pin in expected]
        assert [l["revision"] for l in second["layouts"]] == [0, 0]
        for layout, pin, original in zip(second["layouts"], expected, [chosen, upper], strict=True):
            path = revision_path(layout["id"], 0)
            copied = team.get(path).raise_for_status().json()
            assert layout["id"] != pin["layout_id"] and copied["event_id"] == second["id"]
            assert copied["doc"] == original["doc"] and copied["venue_geometry"] == original["venue_geometry"]
            assert copied["venue_geometry"]["floors"][0]["id"] == pin["floor_id"]
            assert team.get(f"/v1/layouts/{layout['id']}").raise_for_status().json()["approved_copy_source"] == pin
            assert team.get(path + "/reviews").raise_for_status().json() == []
            assert team.get(path + "/installation-checks").raise_for_status().json()["records"] == []
            assert team.get(f"/v1/layouts/{layout['id']}/shares").raise_for_status().json() == []
            with app.state.engine.begin() as db:
                db.execute(text(f'SET LOCAL search_path TO "{schema_name(uuid.UUID(workspace))}"'))
                actor = db.execute(text("SELECT actor FROM layout_revision WHERE layout_id=:layout AND number=0"),
                                   {"layout": layout["id"]}).scalar_one()
            assert (actor["source_layout_id"], actor["source_revision"], actor["approved_review_id"]) == (
                pin["layout_id"], pin["revision"], issued["id"])
        fresh, fresh_roof = (l["id"] for l in second["layouts"])
        tour = team.get(f"/v1/layouts/{fresh}/building", params={"revision": 0}).raise_for_status().json()
        upper_tour = next(floor for floor in tour["floors"] if floor["id"] == "roof")
        assert upper_tour["layout"] == upper["doc"]
        assert (upper_tour["layout_name"], upper_tour["layout_revision"]) == (expected[1]["layout_name"], 0)
        floor_options = team.get(revision_path(fresh, 0) + "/share-options").raise_for_status().json()
        assert next(f["layout_id"] for f in floor_options if f["floor_id"] == "roof") == fresh_roof
        assert team.get(booking_stock_url(fresh)).raise_for_status().json()["reserved_scope"] == []
        assert team.get(booking_stock_url(alternative, 1)).raise_for_status().json()["reserved_scope"] == expected
        remove_object(team, fresh_roof, 0, "garden_seat")
        assert team.get(f"/v1/layouts/{fresh_roof}").json()["approved_copy_source"] == expected[1]
        assert team.get(revision_path(roof, 1)).json()["doc"] != team.get(revision_path(fresh_roof, 1)).json()["doc"]
        assert team.get(revision_path(roof, 0)).json()["doc"] == upper["doc"]
        assert team.get(log).json()["records"][0]["reading"]["actual"] == 0


def test_repeat_supports_historic_single_reviews_and_workspace_roles(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as other, TestClient(app) as guest:
        register(team, "hotel-floor")
        register(other, "unrelated-team")
        project = bookable_hotel(team)
        layout, version = project["design_layout_id"], project["venue_version_id"]
        log = revision_path(layout, 0) + "/installation-checks"
        targets = team.get(log).raise_for_status().json()["targets"]
        aisle = next(t for t in targets if t["key"] == "service_aisle")
        table = next(t for t in targets if t["key"] == "preset:banquet_round")
        measure(team, log, aisle, 600, 0)
        measure(team, log, aisle, 1190, 250)
        measure(team, log, table, 1, 0)
        accepted = record_decision(team, guest, layout)
        assert accepted["scope"] == []
        change = record_decision(team, guest, layout, decision="changes_requested")
        team.delete(f"/v1/layouts/{layout}/shares/" + accepted["id"]).raise_for_status()
        source_url = "/v1/design-reviews/" + accepted["id"] + "/booking-source"
        detail = team.get(source_url).raise_for_status().json()
        assert detail["event_id"] is None and detail["option"] is None
        [pin] = detail["floors"]
        assert pin["layout_id"] == layout and pin["revision"] == 0
        assert (pin["measured_items"], pin["outside_tolerance"], pin["below_minimum"]) == (2, 1, 1)
        assert guest.get(source_url).status_code == 401
        assert other.get(source_url).status_code == 404
        assert team.get("/v1/design-reviews/" + change["id"] + "/booking-source").status_code == 422
        body = repeat_body(version, accepted["id"])
        foreign = bookable_hotel(other)
        assert other.post("/v1/events", json={**body, "venue_version_id": foreign["venue_version_id"]}).status_code == 404
        for adjustments in ({"approved_review_id": change["id"]}, {"design_layout_id": layout, "design_revision": 0},
                            {"copy_request_id": None}, {"approved_review_id": None}):
            assert team.post("/v1/events", json={**body, **adjustments}).status_code == 422
        other_venue = bookable_hotel(team)
        assert team.post("/v1/events", json={**body, "venue_version_id": other_venue["venue_version_id"]}).status_code == 422
        assert team.get("/v1/events").json() == []
        invite = team.post("/v1/account/invitations", json={"role": "viewer"}).raise_for_status().json()
        other.post("/v1/account/invitations/accept", json={"token": invite["token"]}).raise_for_status()
        assert other.get(source_url).raise_for_status().json() == detail
        assert other.post("/v1/events", json=body).status_code == 403
        [new] = team.post("/v1/events", json=body).raise_for_status().json()["layouts"]
        assert team.get(revision_path(new["id"], 0)).json()["doc"] == team.get(revision_path(layout, 0)).json()["doc"]


@pytest.mark.parametrize("changed", ["roof", "connecting_stair"])
def test_changed_installation_geometry_rejects_the_whole_booking(workspace_app, changed):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest:
        register(team, "facility-planner")
        main = team.post("/v1/examples/roof-house/projects").raise_for_status().json()["layout_id"]
        source = team.get(f"/v1/layouts/{main}").raise_for_status().json()
        version = source["venue_version_id"]
        [roof] = team.get(revision_path(main, 0) + "/share-options").raise_for_status().json()
        accepted = record_decision(team, guest, main, additional_layouts=[{"layout_id": roof["layout_id"], "revision": 0}])
        base = f"/v1/venue-versions/{version}"
        query = {"floor_id": "roof"}
        roof_plan = team.get(base, params=query).raise_for_status().json()
        if changed == "roof":
            roof_plan["geometry"]["floors"][0]["elevation_m"] += 0.1
            team.put(base + "/geometry", params=query, json={
                "revision": roof_plan["revision"], "geometry": roof_plan["geometry"], "editor": roof_plan["editor"],
            }).raise_for_status()
        else:
            [stair] = roof_plan["vertical_links"]
            team.put(base + "/vertical-links", json={"revision": roof_plan["revision"],
                      "links": [{**stair, "width_m": 1.15}]}).raise_for_status()
        for floor, room, width in [("ground", "living", 5.4), ("roof", "roof_deck", 6.6)]:
            params = {"floor_id": floor}
            team.put(base + "/measurements", params=params, json={"measurements": [
                {"target_ref": f"space/{room}/edge/0", "measured_m": width},
                {"target_ref": f"space/{room}/edge/1", "measured_m": 5},
            ]}).raise_for_status()
            team.post(base + "/compile", params=params).raise_for_status()
        team.post(base + "/approve").raise_for_status()
        if changed == "roof":
            assert team.get(f"/v1/layouts/{main}").json()["layout"]["revision"] == 0
        rejected = team.post("/v1/events", json=repeat_body(version, accepted["id"]))
        assert rejected.status_code == 409
        assert team.get("/v1/events").raise_for_status().json() == []
