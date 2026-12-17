import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from apps.api.tests.test_events import EVENT, approved_version, booth, send


def register(client, name):
    client.post(
        "/v1/account/register",
        json={
            "email": f"{name}@example.test",
            "workspace_name": name,
            "password": "field-capture-test",
        },
    ).raise_for_status()


def event_and_desk(client):
    arrival = (datetime.now(UTC) - timedelta(days=3)).replace(hour=0, minute=5, second=0, microsecond=125000)
    body = {**EVENT, "event_date": arrival.date().isoformat(), "venue_version_id": approved_version(client)}
    event = client.post("/v1/events", json=body).raise_for_status().json()
    layout = event["layouts"][0]["id"]
    desk = booth("desk", [8, 4])
    desk["object"].update(type="reception", label="입구 접수대")
    send(client, layout, 0, [desk]).raise_for_status()
    return event["id"], layout, arrival


def test_shared_event_capture_reload_conflict_correction_and_scope(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as outsider:
        register(owner, "host")
        register(outsider, "other")
        event, layout, arrival = event_and_desk(owner)
        path = f"/v1/events/{event}/reception-samples"
        clock = arrival.isoformat()
        body = {
            "mode": "field",
            "expected_version": 0,
            "layout_id": layout,
            "expected_layout_revision": 1,
            "station_id": "desk",
            "arrived_at": clock,
        }
        first_url = f"{path}/{uuid.uuid4()}"
        catalogue = owner.get(path).raise_for_status().json()
        assert catalogue["utc_offset_minutes"] == 540
        assert catalogue["samples"] == []
        assert catalogue["stations"] == [
            {
                "layout_id": layout,
                "layout_revision": 1,
                "layout_name": "배치안 A",
                "station_id": "desk",
                "label": "입구 접수대",
            }
        ]

        def submit(edit):
            with TestClient(app, cookies=owner.cookies) as device:
                return device.put(first_url, json=edit)

        with ThreadPoolExecutor(max_workers=2) as pool:
            same = list(pool.map(submit, [body, body]))
        assert same[0].raise_for_status().json() == same[1].raise_for_status().json()
        first = same[0].json()
        assert first["number"] == first["version"] == 1
        assert first["arrived_at"].endswith("Z")
        start = dict(body, expected_version=1, started_at=(arrival + timedelta(seconds=37)).isoformat())
        alternate = dict(start, started_at=(arrival + timedelta(seconds=48)).isoformat())
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(submit, [start, alternate]))
        assert sorted(r.status_code for r in responses) == [200, 409]
        winner = next(r.json() for r in responses if r.is_success)
        assert winner["version"] == 2
        assert owner.get(path).json()["samples"] == [winner]
        finished = dict(
            start,
            started_at=winner["started_at"],
            expected_version=2,
            finished_at=(arrival + timedelta(seconds=77)).isoformat(),
        )
        done = owner.put(first_url, json=finished).raise_for_status().json()
        assert owner.put(first_url, json=finished).raise_for_status().json() == done
        assert done["version"] == 3
        # Staff can repair the wrong tap and preserve the frozen counter identity.
        undo = dict(finished, expected_version=3, finished_at=None)
        assert owner.put(first_url, json=undo).raise_for_status().json()["finished_at"] is None
        assert (
            owner.put(first_url, json={**undo, "expected_version": 4, "voided": True}).json()["voided"]
            is True
        )
        assert owner.get(path).json()["samples"][0]["voided"] is True
        assert owner.put(first_url, json={**undo, "expected_version": 5}).json()["voided"] is False
        assert (
            owner.put(first_url, json={**undo, "expected_version": 6, "mode": "practice"}).status_code == 409
        )

        practice = (
            owner.put(
                f"{path}/{uuid.uuid4()}",
                json={**body, "mode": "practice", "arrived_at": "2030-01-01T08:15:20+09:00"},
            )
            .raise_for_status()
            .json()
        )
        assert practice["number"] == 1
        assert owner.get(path, params={"mode": "practice"}).json()["samples"] == [practice]
        assert [s["number"] for s in owner.get(path).json()["samples"]] == [1]
        assert outsider.get(path).status_code == 404
        assert outsider.put(first_url, json=finished).status_code == 404
        viewer_token = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()["token"]
        outsider.post("/v1/account/invitations/accept", json={"token": viewer_token}).raise_for_status()
        assert outsider.get(path).json() == owner.get(path).json()
        assert outsider.put(first_url, json=undo).status_code == 403


def test_capture_rejects_wrong_day_clock_counter_and_personal_fields(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as anonymous:
        register(owner, "scheduler")
        event, layout, arrival = event_and_desk(owner)
        other_event, other_layout, _ = event_and_desk(owner)
        path = f"/v1/events/{event}/reception-samples"
        sample_url = f"{path}/{uuid.uuid4()}"
        clock = arrival.isoformat()
        body = {
            "mode": "field",
            "expected_version": 0,
            "layout_id": layout,
            "station_id": "desk",
            "arrived_at": clock,
        }
        assert anonymous.get(path).status_code == anonymous.put(sample_url, json=body).status_code == 401
        invalid = [
            {"arrived_at": clock[:19]},
            {"arrived_at": (arrival - timedelta(days=1)).isoformat()},
            {"finished_at": clock},
            {"started_at": (arrival - timedelta(seconds=1)).isoformat()},
            {"started_at": (datetime.now(UTC) + timedelta(hours=1)).isoformat()},
            {"started_at": (arrival + timedelta(seconds=1)).isoformat(), "finished_at": clock},
            {"station_id": "other"},
            {"layout_id": other_layout},
            {"name": "익명 처리 안 됨"},
        ]
        for change in invalid:
            assert owner.put(sample_url, json={**body, **change}).status_code == 422, change
        assert owner.get(path).json()["samples"] == []
        assert owner.put(sample_url, json={**body, "expected_layout_revision": 0}).status_code == 409
        assert owner.get(f"/v1/events/{other_event}/reception-samples").json()["samples"] == []

        # Multiple independent arrivals at one desk receive distinct consecutive numbers.
        def arrive(_):
            with TestClient(app, cookies=owner.cookies) as device:
                return device.put(f"{path}/{uuid.uuid4()}", json=body).raise_for_status().json()["number"]

        with ThreadPoolExecutor(max_workers=3) as pool:
            assert sorted(pool.map(arrive, range(3))) == [1, 2, 3]
        before_midnight = arrival.replace(hour=14, minute=59, second=59, microsecond=0)
        overnight = {
            **body,
            "arrived_at": before_midnight.isoformat(),
            "started_at": (before_midnight + timedelta(seconds=1)).isoformat(),
            "finished_at": (before_midnight + timedelta(seconds=63)).isoformat(),
        }
        assert owner.put(sample_url, json=overnight).raise_for_status().json()["number"] == 4
