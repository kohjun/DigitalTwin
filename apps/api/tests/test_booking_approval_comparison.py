"""Approval lead time follows the chosen source receipt and the new booking's first approval."""

import uuid
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import text

from edt_api.workspaces import schema_name

from apps.api.tests.test_repeat_approved_booking import record_decision, register, repeat_body
from apps.api.tests.test_workspaces import add_roof_chair, banquet_booking, bookable_hotel, bookable_roof_house


def instant(minute):
    return datetime(2024, 4, 12, 1, tzinfo=UTC) + timedelta(minutes=minute)


def timestamp_history(app, workspace_id, *, events=(), edits=(), decisions=()):
    # The operations themselves go through the API. Set their timestamps to make the
    # inclusive cutoffs repeatable without making the tests run for a work day.
    with app.state.engine.begin() as db:
        db.execute(text(f'SET LOCAL search_path TO "{schema_name(uuid.UUID(workspace_id))}"'))
        for table_id, minute in events:
            assert db.execute(text("UPDATE event SET created_at=:time WHERE id=:id"),
                              {"time": instant(minute), "id": table_id}).rowcount == 1
        for layout, revision, minute in edits:
            assert db.execute(text("UPDATE layout_revision SET created_at=:time WHERE layout_id=:layout AND number=:revision"),
                              {"time": instant(minute), "layout": layout, "revision": revision}).rowcount == 1
        for share, minute in decisions:
            assert db.execute(text("UPDATE public.gp_design_review SET submitted_at=:time WHERE share_id=:id"),
                              {"time": instant(minute), "id": share["id"]}).rowcount == 1


def save_edits(team, layout, base, *widths):
    commands = [{"op": "set_min_aisle", "min_aisle_m": width} for width in widths]
    saved = team.post(f"/v1/layouts/{layout}/commands", json={"base_revision": base, "commands": commands})
    assert saved.raise_for_status().json()["revision"] == base + 1


def test_repeat_measures_the_selected_previous_approval_and_the_first_new_approval(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as customer, TestClient(app) as viewer:
        workspace = register(team, "time-study")
        register(viewer, "different-facility")
        project, shared_roof = bookable_roof_house(team)
        old = banquet_booking(team, project, "09:00", "11:00")
        a = old["layouts"][0]["id"]
        b = team.post(f"/v1/events/{old['id']}/layouts", json={
            "name": "테라스 B", "copy_from_layout_id": a,
        }).raise_for_status().json()["id"]
        save_edits(team, a, 0, 1.15)
        earlier = record_decision(team, customer, a, 1)
        request = record_decision(team, customer, a, 1, decision="changes_requested")
        save_edits(team, b, 0, 1.25, 1.3)
        chosen = record_decision(team, customer, a, 1, alternative={"layout_id": b, "revision": 1},
                                 additional_layouts=[{"layout_id": shared_roof, "revision": 0}], option="b")
        save_edits(team, a, 1, 1.4)
        save_edits(team, b, 1, 1.45)
        late = record_decision(team, customer, b, 2, decision="changes_requested")
        add_roof_chair(team, shared_roof)
        outside_event = record_decision(team, customer, shared_roof, 1, decision="changes_requested")
        team.delete(f"/v1/layouts/{a}/shares/{chosen['id']}").raise_for_status()

        second = team.post("/v1/events", json=repeat_body(project["venue_version_id"], chosen["id"])).raise_for_status().json()
        main, roof = [layout["id"] for layout in second["layouts"]]
        save_edits(team, main, 0, 1.3, 1.35)
        correction = record_decision(team, customer, main, 1, decision="changes_requested")
        timestamp_history(app, workspace, events=[(old["id"], 0), (second["id"], 1440)],
            edits=[(a, 1, 3), (b, 1, 10), (a, 2, 20), (b, 2, 21), (shared_roof, 1, 12), (main, 1, 1444)],
            decisions=[(earlier, 4), (request, 5), (chosen, 20), (late, 21), (outside_event, 18), (correction, 1445)])
        old_url = f"/v1/events/{old['id']}/approval-comparison"
        current_url = f"/v1/events/{second['id']}/approval-comparison"
        first = team.get(old_url).raise_for_status().json()
        assert first["source_kind"] == "unlinked" and first["previous"] is None
        assert first["current"]["approved_review_id"] == earlier["id"]
        assert first["current"]["saved_edit_batches"] == 1 and first["current"]["elapsed_seconds"] == 240
        pending = team.get(current_url).raise_for_status().json()
        assert pending["source_kind"] == "previous_booking"
        previous = pending["previous"]
        assert previous["event_id"] == old["id"] and previous["event_name"] == old["name"]
        assert datetime.fromisoformat(previous["created_at"]) == instant(0)
        assert datetime.fromisoformat(previous["approved_at"]) == instant(20)
        assert (previous["approved_review_id"], previous["approved_layout_id"], previous["approved_layout_name"],
                previous["approved_option"], previous["approved_revision"]) == (chosen["id"], b, "테라스 B", "b", 1)
        # Includes A's save at exactly the selected B receipt time, excludes the
        # standalone common roof, and treats B's two commands as one save.
        assert (previous["elapsed_seconds"], previous["saved_edit_batches"], previous["change_request_count"]) == (1200, 3, 1)
        current = pending["current"]
        assert current["approved_at"] is None and current["elapsed_seconds"] is None
        assert current["approved_review_id"] is None and current["approved_layout_id"] is None
        assert (current["saved_edit_batches"], current["change_request_count"]) == (1, 1)

        save_edits(team, roof, 0, 1.5)
        answer = record_decision(team, customer, main, 1, additional_layouts=[{"layout_id": roof, "revision": 1}])
        save_edits(team, main, 1, 1.55)
        post_approval = record_decision(team, customer, main, 2, decision="changes_requested")
        another = record_decision(team, customer, roof, 1)
        timestamp_history(app, workspace, edits=[(roof, 1, 1447), (main, 2, 1452)],
                          decisions=[(answer, 1450), (post_approval, 1452), (another, 1466)])
        team.delete(f"/v1/layouts/{main}/shares/{answer['id']}").raise_for_status()
        response = team.get(current_url).raise_for_status()
        assert "no-store" in response.headers["cache-control"]
        result = response.json()
        assert result["previous"] == previous
        row = result["current"]
        assert (row["event_id"], row["approved_review_id"], row["approved_layout_id"], row["approved_revision"]) == (
            second["id"], answer["id"], main, 1)
        assert datetime.fromisoformat(row["created_at"]) == instant(1440)
        assert datetime.fromisoformat(row["approved_at"]) == instant(1450)
        assert (row["elapsed_seconds"], row["saved_edit_batches"], row["change_request_count"]) == (600, 2, 1)
        assert datetime.fromisoformat(result["as_of"]) >= datetime.fromisoformat(row["approved_at"])
        assert customer.get(current_url).status_code == 401 and viewer.get(current_url).status_code == 404
        invitation = team.post("/v1/account/invitations", json={"role": "viewer"}).raise_for_status().json()
        viewer.post("/v1/account/invitations/accept", json={"token": invitation["token"]}).raise_for_status()
        visible = viewer.get(current_url).raise_for_status().json()
        assert (visible["current"], visible["previous"]) == (row, previous)
        # A damaged history cannot establish that a booking originated from a
        # customer decision made after that booking already existed.
        timestamp_history(app, workspace, decisions=[(chosen, 1441)])
        damaged = team.get(current_url).raise_for_status().json()
        assert damaged["source_kind"] == "unavailable" and damaged["previous"] is None
        assert damaged["current"] == row


def test_standalone_design_approval_does_not_imply_a_previous_booking(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as customer:
        register(team, "design-first")
        project = bookable_hotel(team)
        approved = record_decision(team, customer, project["design_layout_id"])
        new = team.post("/v1/events", json=repeat_body(project["venue_version_id"], approved["id"])).raise_for_status().json()
        url = f"/v1/events/{new['id']}/approval-comparison"
        result = team.get(url).raise_for_status().json()
        assert result["source_kind"] == "design_project" and result["previous"] is None
        assert result["current"]["elapsed_seconds"] is None
        assert result["current"]["saved_edit_batches"] == result["current"]["change_request_count"] == 0
        # An incomplete historical import must not be presented as evidence that
        # this customer repeated an earlier booking at the same venue.
        with app.state.engine.begin() as db:
            db.execute(text("DELETE FROM public.gp_design_review WHERE share_id=:id"), {"id": approved["id"]})
        unavailable = team.get(url).raise_for_status().json()
        assert unavailable["source_kind"] == "unavailable" and unavailable["previous"] is None
        assert unavailable["current"] == result["current"]
