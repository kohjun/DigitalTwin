"""배치 판본에 저장한 동영상 주소가 고객 공유본에는 전달되지 않는지 검증한다."""

import uuid

from fastapi.testclient import TestClient


def test_video_revision_stays_private_when_layout_is_shared(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as visitor:
        team.post("/v1/account/register", json={
            "workspace_name": "설계팀", "email": "screen@example.test", "password": "screen-video-test",
        }).raise_for_status()
        project = team.post("/v1/studio/projects", json={
            "request_id": str(uuid.uuid4()), "name": "세미나실", "venue_type": "hotel", "environment": "indoor",
            "width_m": 8, "depth_m": 6, "ceiling_m": 3,
        })
        project.raise_for_status()
        url = "/v1/layouts/" + project.json()["layout_id"]
        screen = {
            "id": "screen-a", "type": "screen", "label": "프로젝터", "height_m": 2.1,
            "footprint": {"shape": "rect", "center": [4, 4], "size": [2.2, 0.45]},
        }

        def edit(base, cmd):
            return team.post(url + "/commands", json={"base_revision": base, "commands": [cmd]})

        edit(0, {"op": "add_object", "object": screen}).raise_for_status()
        update = {"op": "update_object", "id": "screen-a"}
        assert edit(1, {**update, "video_url": "javascript:alert(1)"}).status_code == 422
        source = "https://media.example.test/intro.mp4?token=private-value"
        edit(1, {**update, "video_url": source}).raise_for_status()
        edit(2, {**update, "label": "새 이름"}).raise_for_status()
        assert team.get(url).json()["layout"]["doc"]["objects"][0]["video_url"] == source
        preview = team.get(url + "/revisions/3/customer-preview")
        assert preview.json()["layout"]["objects"][0]["video_url"] == source
        issued = team.post(url + "/shares", json={"revision": 3})
        issued.raise_for_status()
        shared = visitor.get("/v1/shared/" + issued.json()["token"])
        shared.raise_for_status()
        assert shared.json()["layout"]["objects"][0]["id"] == "screen-a"
        assert "private-value" not in shared.text and "video_url" not in shared.text
        edit(3, {**update, "video_url": "https://youtu.be/Abcd-1234_X"}).raise_for_status()
        assert team.get(url).json()["layout"]["doc"]["objects"][0]["video_url"].endswith("Abcd-1234_X")
        edit(4, {**update, "video_url": None}).raise_for_status()
        assert "video_url" not in team.get(url).json()["layout"]["doc"]["objects"][0]
        assert team.get(url + "/revisions/3").json()["doc"]["objects"][0]["video_url"] == source
