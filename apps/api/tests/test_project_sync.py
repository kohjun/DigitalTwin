"""Project worksheets and personal tours use private studio permissions."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy

from alembic import command
from edt_api.main import create_app
from edt_api.settings import Settings
from fastapi.testclient import TestClient

from apps.api.tests.test_place_conversations import (
    LOGIN,
    PLACE,
    SAVE,
    _archive,
    _edition,
    draft,
    register,
    reopen,
    save,
    uid,
)

SCENE = "dreyfusslab:walk:1:-8onc0q.-w4d"
TOUR = f"/tour-paths?scene={SCENE}&edition=1"
SHEET = "/editions/1/worksheet"
VALUES = {
    "1-R01-천장 높이": "2960", "1-W02-길이": "", "1-D01-벽 시작점 거리": "500",
    "1-C01-중심 X": "-50", "1-F02-설치면에서 띄운 높이": "10", "1-F02-note": "출입문 옆",
    "1-F02-status": "설치 완료", "1-F02-install": "다리 보강", "floor-0통로 폭": "1",
    "P1-mode": "구매", "P1-date": "2027-03-21", "P1-price": "28000", "P1-stock": "4", "P1-source": "가구점",
}
PATH = {"duration": 2, "frames": [
    {"time": 0, "heading": 0, "pitch": -.08, "point": {"level": 0, "x": 2, "y": 4, "height": 1.6}},
    {"time": 2, "heading": 1, "pitch": .25, "point": {"level": 0, "x": 5, "y": 6, "height": 1.6,
                                                      "stairProgress": .4, "pathHeading": 1}, "mark": True},
]}


def _publish(client):
    body = draft({"place": PLACE})
    body["choices"][0]["design_final"] = True
    project = reopen(client, save(client, body))
    base = f"{SAVE}/{project['venue_id']}"
    choice = project["choices"][0]
    _archive(client, base + "/editions", _edition(project, choice)).raise_for_status()
    return base, choice


def _invite(owner, member, role):
    token = owner.post("/v1/account/invitations", json={"role": role}).raise_for_status().json()["token"]
    member.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()


def test_worksheet_team_and_devices_share_edits_without_overwriting(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as editor, TestClient(app) as mobile:
        register(owner)
        register(editor, "editor@example.test")
        _invite(owner, editor, "editor")
        mobile.post("/v1/account/login", json=LOGIN).raise_for_status()
        base, _ = _publish(owner)
        sheet = base + SHEET
        published = owner.get(base + "/editions/1").raise_for_status().json()
        empty = owner.get(sheet).raise_for_status()
        assert "no-store" in empty.headers["cache-control"]
        actor = empty.json()["actor"]
        assert empty.json() == {"actor": actor, "revision": 0, "values": {}, "can_edit": True, "updated_at": None}
        body = {"actor": actor, "expected_revision": 0, "values": VALUES}
        with ThreadPoolExecutor(max_workers=2) as pool:
            replies = list(pool.map(lambda c: c.put(sheet, json=body), (owner, mobile)))
        assert sorted(r.status_code for r in replies) == [200, 409]
        saved = mobile.get(sheet).raise_for_status().json()
        assert saved["revision"] == 1 and saved["values"] == VALUES and saved["updated_at"]
        assert saved["actor"] == actor
        other = editor.get(sheet).raise_for_status().json()
        assert other["actor"] != actor and other["values"] == VALUES
        edit = dict(body, expected_revision=1, values={**VALUES, "1-F02-install": "검수"})
        assert editor.put(sheet, json=edit).status_code == 409
        changed = editor.put(sheet, json=dict(edit, actor=other["actor"])).raise_for_status().json()
        assert changed["revision"] == 2
        assert mobile.put(sheet, json=edit).status_code == 409
        assert owner.get(sheet).json()["values"]["1-F02-install"] == "검수"
        assert owner.get(base + "/editions/1").json() == published
        assert owner.get(base + "/editions/2/worksheet").status_code == 404
        another, _ = _publish(owner)
        assert owner.get(another + SHEET).json()["values"] == {}
        cleared = mobile.put(sheet, json=dict(body, expected_revision=2, values={})).raise_for_status().json()
        assert cleared["revision"] == 3 and cleared["values"] == {}
        assert owner.put(sheet, json=body).status_code == 409


def test_tours_owned_per_member_and_only_shared_explicitly(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as mobile, TestClient(app) as editor:
        workspace = register(owner)
        register(editor, "editor@example.test")
        _invite(owner, editor, "editor")
        mobile.post("/v1/account/login", json=LOGIN).raise_for_status()
        base, choice = _publish(owner)
        url = base + TOUR
        empty = owner.get(url).raise_for_status()
        assert "no-store" in empty.headers["cache-control"]
        actor = empty.json()["actor"]
        assert empty.json() == {"actor": actor, "can_edit": True, "mine": None, "team": []}
        body = {"actor": actor, "expected_revision": 0, "path": PATH, "shared": False}
        mine = owner.put(url, json=body).raise_for_status().json()
        assert mine["path"] == PATH and not mine["shared"] and mine["revision"] == 1
        assert mobile.get(url).json()["mine"] == mine
        assert owner.get(url.replace("-w4d", "a")).json()["mine"] is None
        assert editor.get(url).json()["team"] == []
        assert editor.put(url, json=dict(body, expected_revision=1)).status_code == 409
        shared = mobile.put(url, json=dict(body, expected_revision=1, shared=True)).raise_for_status().json()
        assert shared["revision"] == 2 and shared["id"] == mine["id"] and shared["shared"]
        assert owner.get(url).json()["team"] == []
        other = editor.get(url).raise_for_status().json()
        assert other["mine"] is None and other["team"] == [shared] and "@" not in shared["author"]
        assert editor.put(url, json=dict(body, actor=other["actor"], expected_revision=2)).status_code == 409
        theirs = editor.put(url, json=dict(body, actor=other["actor"], shared=True)).raise_for_status().json()
        assert theirs["id"] != mine["id"] and owner.get(url).json()["team"] == [theirs]
        assert owner.put(url, json=body).status_code == 409
        owner.put(url, json=dict(body, expected_revision=2)).raise_for_status()
        assert editor.get(url).json()["team"] == [] and editor.get(url).json()["mine"] == theirs
        query = f"{base}/tour-paths?scene={SCENE}&choice={choice['key']}&revision={choice['revision']}"
        assert owner.get(query).json()["mine"] is None
        saved = owner.put(query, json=body).raise_for_status().json()
        assert mobile.get(query).json()["mine"] == saved and saved["id"] != mine["id"]
        direct = query.replace(f"choice={choice['key']}", f"layout={choice['layout_id']}")
        assert mobile.get(direct).json()["mine"] == saved
        mobile.put(direct, json=dict(body, expected_revision=1, shared=True)).raise_for_status()
        assert editor.get(query).json()["team"][0]["id"] == saved["id"]
        assert owner.put(query, json=body).status_code == 409
        assert owner.get(direct + "&choice=" + choice["key"]).status_code == 422
        assert owner.put(query + "9", json=body).status_code == 409
        assert owner.get(query.replace(choice["key"], uid())).status_code == 404
        assert owner.get(query + "&edition=1").status_code == 422
        member = f"/v1/account/workspaces/{workspace}/members/{other['actor']}"
        owner.patch(member, json={"role": "viewer"}).raise_for_status()
        assert owner.get(url).json()["team"] == [] and editor.get(url).status_code == 403
        owner.patch(member, json={"role": "editor"}).raise_for_status()
        restored = editor.get(url).json()["mine"]
        assert not restored["shared"] and restored["revision"] == 2 and restored["path"] == PATH
        editor.put(url, json=dict(body, actor=other["actor"], expected_revision=2, shared=True)).raise_for_status()
        owner.delete(member).raise_for_status()
        assert owner.get(url).json()["team"] == []
        assert editor.get(url).status_code == 401


def test_standalone_layout_tour_checks_project_floor_and_current_revision(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner:
        register(owner)
        project = owner.post("/v1/examples/hall-terrace/projects").raise_for_status().json()
        venue, = owner.get("/v1/venues").raise_for_status().json()
        layout = project["layout_id"]
        query = f"{SAVE}/{venue['id']}/tour-paths?scene={SCENE}&layout={layout}&revision=0"
        actor = owner.get(query).raise_for_status().json()["actor"]
        body = {"actor": actor, "expected_revision": 0, "path": PATH, "shared": False}
        assert owner.get(query.replace(venue["id"], uid())).status_code == 404
        assert owner.put(query + "&edition=1", json=body).status_code == 422
        upstairs = deepcopy(PATH)
        upstairs["frames"][-1]["point"]["level"] = 1
        assert owner.put(query, json=dict(body, path=upstairs)).status_code == 422
        owner.put(query, json=body).raise_for_status()
        assert owner.get(query).json()["mine"]["path"] == PATH
        command = {"base_revision": 0, "commands": [{"op": "set_tour", "stops": []}]}
        owner.post(f"/v1/layouts/{layout}/commands", json=command).raise_for_status()
        assert owner.get(query).status_code == owner.put(query, json=body).status_code == 409
        assert owner.get(query.replace("revision=0", "revision=1")).json()["mine"] is None


def test_private_permissions_and_public_edition_exclusion(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as outsider, TestClient(app) as guest:
        register(owner)
        register(outsider, "viewer@example.test")
        base, _ = _publish(owner)
        outside, _ = _publish(outsider)
        other = outsider.get(outside + SHEET).json()["actor"]
        actor = owner.get(base + SHEET).json()["actor"]
        bodies = {
            SHEET: {"values": VALUES, "actor": actor, "expected_revision": 0},
            TOUR: {"path": PATH, "actor": actor, "expected_revision": 0, "shared": True},
        }
        for endpoint, body in bodies.items():
            url = base + endpoint
            owner.put(url, json=body).raise_for_status()
            assert guest.get(url).status_code == guest.put(url, json=body).status_code == 401
            assert outsider.get(url).status_code == outsider.put(url, json=dict(body, actor=other)).status_code == 404
        _invite(owner, outsider, "viewer")
        for endpoint, body in bodies.items():
            url = base + endpoint
            assert outsider.get(url).status_code == outsider.put(url, json=body).status_code == 403
        link = owner.post(base + "/editions/1/links", json={"days": 1}).raise_for_status().json()
        public = guest.get("/v1/edition-reviews/" + link["token"]).raise_for_status()
        assert all(key not in public.text for key in (actor, "다리 보강", "P1-price", "stairProgress", "팀원 "))


def test_malformed_worksheet_and_paths_are_rejected(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner:
        register(owner)
        base, _ = _publish(owner)
        actor = owner.get(base + SHEET).json()["actor"]
        body = {"actor": actor, "expected_revision": 0}
        for values in ({"__proto__": {}}, {"constructor": "a"}, {"P2-price": 1}, {"P1-source": "a\0b"},
                       {"1-R01-status": ""}, {"2-F01-note": "2층"}, {"floor-1문 열림": "1"}, {"P1-stock": "x"*501}):
            assert owner.put(base + SHEET, json=dict(body, values=values)).status_code == 422
        assert owner.get(base + SHEET).json()["revision"] == 0
        for fields in ({"pitch": 2}, {"cut": "false"}, {"heading": "5"}, {"time": 0}, {"time": 3}, {"extra": "x"},
                       {"level": 1}, {"level": False}, {"stairProgress": 1.1}, {"x": "NaN"}):
            path = deepcopy(PATH)
            frame = path["frames"][-1]
            (frame["point"] if fields.keys() <= frame["point"].keys() else frame).update(fields)
            assert owner.put(base + TOUR, json=dict(body, path=path, shared=False)).status_code == 422
        assert owner.get(base + TOUR.replace(SCENE, "invalid")).status_code == 422
        assert owner.get(base + TOUR).json()["mine"] is None


def test_signed_out_local_studio_has_no_team_identity(workspace_database, tmp_path):
    app = create_app(Settings(database_url=workspace_database[0], storage_dir=tmp_path, workspace_required=False))
    try:
        with TestClient(app) as local:
            for endpoint in (SHEET, TOUR):
                assert local.get(f"{SAVE}/{uid()}{endpoint}").status_code == 401
    finally:
        app.state.engine.dispose()


def test_existing_workspace_upgrade_preserves_original_archive(workspace_app):
    app, config = workspace_app
    with TestClient(app) as owner:
        register(owner)
        base, _ = _publish(owner)
        model = base + "/editions/1/model"
        original = owner.get(model).raise_for_status().content
        # This isolated database was provisioned at head. Recreate an existing
        # tenant with a GLB archive and no sync tables, then upgrade it.
        command.downgrade(config, "4805e35d967a")
        command.upgrade(config, "head")
        assert owner.get(base + SHEET).raise_for_status().json()["revision"] == 0
        assert owner.get(base + TOUR).raise_for_status().json()["mine"] is None
        assert owner.get(model).raise_for_status().content == original
