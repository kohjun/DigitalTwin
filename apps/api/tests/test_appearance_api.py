from fastapi.testclient import TestClient


def test_appearance_survives_reload_undo_and_customer_snapshot(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as customer:
        owner.post("/v1/account/register", json={
            "workspace_name": "디자인", "email": "finish@example.test", "password": "finish-workspace-only",
        }).raise_for_status()
        layout_id = owner.post("/v1/examples/garden-market/projects").json()["layout_id"]
        base = "/v1/layouts/" + layout_id
        original = owner.get(base).json()["layout"]["doc"]
        assert "appearance" not in original
        style = {
            "wall_color": "#F6EFE4", "floor_color": "#339944", "floor_finish": "grass",
            "light": "evening", "exposure": 0.85, "saturation": 0.7, "contrast": 1.1,
        }
        body = {"base_revision": 0, "commands": [{"op": "set_appearance", "appearance": style}]}
        preview = owner.post(base + "/commands", json={**body, "dry_run": True}).json()
        assert preview["doc"] == {**original, "appearance": style}
        assert owner.get(base).json()["layout"]["doc"] == original
        owner.post(base + "/commands", json=body).raise_for_status()
        assert owner.get(base).json()["layout"]["doc"] == preview["doc"]
        assert owner.post(base + "/commands", json=body).status_code == 409
        token = owner.post(base + "/shares", json={"revision": 1}).json()["token"]
        reset = owner.post(base + "/commands", json={
            "base_revision": 1, "commands": [{"op": "set_appearance", "appearance": None}],
        }).json()
        assert reset["doc"] == original
        assert customer.get("/v1/shared/" + token).json()["layout"]["appearance"] == style
        undo = owner.post(base + "/commands", json={
            "base_revision": 2, "commands": [{"op": "restore_revision", "number": 1}],
        }).json()
        assert undo["revision"] == 3 and undo["doc"] == preview["doc"]
