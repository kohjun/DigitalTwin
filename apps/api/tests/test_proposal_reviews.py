"""Customer choice is attached to a frozen revision even after link revocation."""

import uuid
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient


def test_proposal_decisions_follow_the_selected_revision(workspace_app, monkeypatch):
    monkeypatch.setenv("PGTZ", "Asia/Seoul")
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest, TestClient(app) as outsider:
        for client, name in ((team, "hotel"), (outsider, "other-team")):
            client.post("/v1/account/register", json={"workspace_name": name,
                "email": name + "@example.test", "password": "review-regression-fixture"}).raise_for_status()
        project = team.post("/v1/examples/hotel-banquet/projects").raise_for_status().json()
        first = project["layout_id"]
        base = "/v1/layouts/" + first
        version = team.get(base).raise_for_status().json()["venue_version_id"]
        second = team.post(f"/v1/venue-versions/{version}/design-layouts", json={
            "name": "테라스 리셉션", "copy_from_layout_id": first}).raise_for_status().json()["id"]
        pair = {"layout_id": second, "revision": 0}
        answer = {"submission_id": str(uuid.uuid4()), "decision": "changes_requested",
                  "reviewer": "호텔 담당자", "note": "리셉션 원탁을 입구에서 더 멀리 놓아 주세요."}

        def publish(**options):
            return team.post(base + "/shares", json={"revision": 0, **options}).raise_for_status().json()

        def history(layout, revision=0):
            return team.get(f"/v1/layouts/{layout}/revisions/{revision}/reviews").raise_for_status().json()

        issued = publish(alternative=pair, allow_review=True)
        url = "/v1/shared/" + issued["token"]
        assert guest.post(url + "/review", json=answer).status_code == 422
        assert guest.post(url + "/review", json={**answer, "option": "c"}).status_code == 422
        team.post(f"/v1/layouts/{second}/commands", json={"base_revision": 0, "commands": [
            {"op": "resize_object", "id": "round_1", "size": [1.5, 1.5]}]}).raise_for_status()
        chosen = {**answer, "option": "b"}
        receipt = guest.post(url + "/review", json=chosen).raise_for_status().json()
        assert set(receipt) == {"option", "decision", "submitted_at"}
        assert receipt["option"] == "b" and receipt["decision"] == "changes_requested"
        assert receipt["submitted_at"].endswith("Z")
        assert guest.post(url + "/review", json=chosen).json() == receipt
        assert guest.post(url + "/review", json={**chosen, "option": "a"}).status_code == 409
        for option in ("a", "b"):
            assert guest.get(url, params={"option": option}).raise_for_status().json()["receipt"] == receipt
        team.delete(base + "/shares/" + issued["id"]).raise_for_status()
        assert guest.get(url, params={"option": "b"}).status_code == 404
        assert guest.post(url + "/review", json=chosen).status_code == 404
        [stored] = history(first)
        assert history(second) == [stored] and history(second, 1) == []
        assert stored["compared"] == [issued["scope"][0], issued["alternative"]]
        assert stored["scope"] == [issued["alternative"]] and stored["note"] == answer["note"]
        [recent] = team.get("/v1/design-reviews/recent").raise_for_status().json()
        assert (recent["option"], recent["layout_id"], recent["revision"], recent["layout_name"]) == ("b", second, 0, "테라스 리셉션")
        assert outsider.get("/v1/design-reviews/recent").json() == []
        assert outsider.get(f"/v1/layouts/{second}/revisions/0/reviews").status_code == 404

        single = "/v1/shared/" + publish(allow_review=True)["token"]
        assert guest.post(single + "/review", json=chosen).status_code == 422
        assert "option" not in guest.post(single + "/review", json=answer).raise_for_status().json()
        read_only = "/v1/shared/" + publish(alternative=pair)["token"]
        assert guest.post(read_only + "/review", json=chosen).status_code == 403

        race = "/v1/shared/" + publish(alternative=pair, allow_review=True)["token"]
        def submit(option):
            with TestClient(app) as reviewer:
                return reviewer.post(race + "/review", json={**answer, "decision": "approved", "option": option})

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(submit, ("a", "b")))
        assert sorted(response.status_code for response in results) == [200, 409]
        winner = next(response.json() for response in results if response.is_success)
        assert guest.get(race).json()["receipt"] == guest.get(race + "?option=b").json()["receipt"] == winner
        [latest, *_] = team.get("/v1/design-reviews/recent").raise_for_status().json()
        assert latest["layout_id"] == {"a": first, "b": second}[winner["option"]]
