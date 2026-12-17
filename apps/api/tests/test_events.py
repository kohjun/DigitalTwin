"""행사·배치안 API 시험. 로컬 PostgreSQL의 별도 시험 DB를 사용합니다."""

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from edt_api.main import create_app
from edt_api.settings import Settings
from fastapi.testclient import TestClient

ROOT = Path(__file__).parents[3]
SAMPLE = json.loads((ROOT / "fixtures" / "venues" / "sample_hall" / "venue.json").read_text(encoding="utf-8"))
MEASURES = {"space/sp_hall/edge/0": 20.0, "space/sp_hall/edge/1": 15.0}
EVENT = {"name": "시험 행사", "event_type": "festival", "event_date": "2026-12-20", "starts_at": "14:00", "ends_at": "18:00", "expected_participants": 100}


@pytest.fixture(scope="module")
def client(database_url, tmp_path_factory):
    app = create_app(Settings(database_url=database_url, storage_dir=tmp_path_factory.mktemp("storage")))
    with TestClient(app) as test_client:
        yield test_client
    app.state.engine.dispose()


def draft_version(client):
    venue = client.post("/v1/venues", json={"name": "홀", "venue_type": "hall"}).json()
    version_id = venue["versions"][0]["id"]
    assert client.put(f"/v1/venue-versions/{version_id}/geometry", json={"revision": 0, "geometry": SAMPLE, "editor": {}}).status_code == 200
    body = {"measurements": [{"target_ref": k, "measured_m": v} for k, v in MEASURES.items()]}
    assert client.put(f"/v1/venue-versions/{version_id}/measurements", json=body).status_code == 200
    return version_id


def approved_version(client):
    version_id = draft_version(client)
    client.post(f"/v1/venue-versions/{version_id}/compile")
    assert client.post(f"/v1/venue-versions/{version_id}/approve").status_code == 200
    return version_id


def new_event(client):
    response = client.post("/v1/events", json={**EVENT, "venue_version_id": approved_version(client)})
    assert response.status_code == 201, response.text
    return response.json()


def booth(object_id, center):
    return {
        "op": "add_object",
        "object": {
            "id": object_id,
            "type": "booth",
            "label": object_id,
            "footprint": {"shape": "rect", "center": center, "size": [3, 2], "rotation_deg": 0},
            "height_m": 2.4,
        },
    }


def send(client, layout_id, revision, commands, **extra):
    return client.post(f"/v1/layouts/{layout_id}/commands", json={"base_revision": revision, "commands": commands, **extra})


def test_two_demand_editors_reconcile_the_first_save_without_losing_the_winning_edit(client):
    event_id = new_event(client)["id"]
    path = f"/v1/events/{event_id}/demand"
    original = client.get(path).json()
    assert original["is_default"]
    plan = original["doc"]

    def renamed(label):
        return {**plan, "profiles": [{**plan["profiles"][0], "label": label}, *plan["profiles"][1:]]}

    def save(label):
        return client.put(path, params={"expected_revision": original["revision"]}, json=renamed(label))

    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = list(pool.map(save, ["동쪽 팀", "서쪽 팀"]))
    assert sorted(r.status_code for r in attempts) == [200, 409]
    winner = next(r.json() for r in attempts if r.is_success)
    assert client.get(path).json() == winner and not winner["is_default"]
    assert winner["revision"] != original["revision"]
    # A retry or independently submitting identical content must not create a conflict.
    retry = client.put(path, params={"expected_revision": original["revision"]}, json=winner["doc"])
    assert retry.json() == winner
    reconciled = client.put(path, params={"expected_revision": winner["revision"]}, json=renamed("합동 팀"))
    assert reconciled.is_success and reconciled.json() == client.get(path).json()
    assert client.put(path, json=plan).is_success  # Existing API integrations can still save.


def test_event_requires_an_approved_venue_version(client):
    response = client.post("/v1/events", json={**EVENT, "venue_version_id": draft_version(client)})
    assert response.status_code == 422


def test_event_imports_selected_design_revision(client):
    version = approved_version(client)
    studio = client.post(f"/v1/venue-versions/{version}/studio").json()
    layout_id = studio["layout_id"]
    assert send(client, layout_id, 0, [booth("desk", [8, 4])]).status_code == 200
    assert send(client, layout_id, 1, [{"op": "move_object", "id": "desk", "center": [10, 4]}]).status_code == 200
    body = {**EVENT, "venue_version_id": version, "design_layout_id": layout_id, "design_revision": 1}
    response = client.post("/v1/events", json=body)
    assert response.status_code == 201
    copied = client.get("/v1/layouts/" + response.json()["layouts"][0]["id"]).json()["layout"]
    assert copied["revision"] == 0
    assert copied["doc"]["objects"][0]["footprint"]["center"] == [8, 4]


def test_next_booking_opens_a_previous_installation_revision(client):
    previous = new_event(client)
    version = previous["venue_version_id"]
    other = client.post(f"/v1/events/{previous['id']}/layouts", json={"name": "연회 B"}).json()["id"]
    assert send(client, other, 0, [booth("desk", [8, 4])]).is_success
    original = client.get(f"/v1/layouts/{other}/revisions/1").json()
    assert send(client, other, 1, [{"op": "move_object", "id": "desk", "center": [11, 4]}]).is_success
    body = {**EVENT, "name": "다음 연회", "event_date": "2027-01-15", "venue_version_id": version,
            "design_layout_id": other, "design_revision": 1}
    assert client.post("/v1/events", json={**body, "design_revision": 12}).status_code == 422
    assert client.post("/v1/events", json={**body, "venue_version_id": approved_version(client)}).status_code == 422
    copied = client.post("/v1/events", json=body)
    assert copied.status_code == 201, copied.text
    result = copied.json()
    assert result["id"] != previous["id"] and result["event_date"] == "2027-01-15"
    layout = result["layouts"][0]["id"]
    context = client.get(f"/v1/layouts/{layout}").json()["layout"]
    assert context["revision"] == 0 and context["doc"] == original["doc"]
    assert send(client, layout, 0, [{"op": "move_object", "id": "desk", "center": [12, 4]}]).is_success
    assert client.get(f"/v1/layouts/{other}/revisions/1").json() == original
    assert client.get(f"/v1/layouts/{other}").json()["layout"]["doc"]["objects"][0]["footprint"]["center"] == [11, 4]


def test_terrace_is_public_and_copy_is_an_independent_space_project(client):
    events = client.get("/v1/events").json()
    example = client.get("/v1/examples/hall-terrace").json()
    assert client.get("/v1/examples/hall-terrace/model.glb").content[:4] == b"glTF"
    studio = client.post("/v1/examples/hall-terrace/projects").json()
    assert studio["event_id"] is None
    layout_id = studio["layout_id"]
    context = client.get(f"/v1/layouts/{layout_id}").json()
    version = context["venue_version_id"]
    assert context["event"] is None and context["layout"]["doc"] == example["layout"]
    assert client.get("/v1/events").json() == events
    assert client.post(f"/v1/venue-versions/{version}/studio").json() == {**studio, "created": False}
    copied = client.post(f"/v1/venue-versions/{version}/design-layouts", json={"name": "안 B", "copy_from_layout_id": layout_id}).json()
    moved = send(client, copied["id"], 0, [{"op": "move_object", "id": "bench", "center": [12.4, 5.8]}]).json()
    assert moved["revision"] == 1
    original = client.get(f"/v1/layouts/{copied['id']}/revisions/0").json()
    assert original["doc"] == example["layout"]
    assert client.get(f"/v1/layouts/{copied['id']}/revisions/2").status_code == 404
    assert client.get(f"/v1/layouts/{layout_id}").json()["layout"]["doc"] == example["layout"]
    assert client.get(f"/v1/layouts/{copied['id']}/walkthrough?revision=1").status_code == 200
    assert send(client, copied["id"], 0, [{"op": "delete_object", "id": "bench"}]).status_code == 409
    assert client.post("/v1/simulation-batches", json={"layout_id": layout_id, "run_count": 2}).status_code == 422


def test_public_roof_trial_reproduces_each_arrival_pattern_in_the_copied_building(client):
    response = client.get("/v1/examples/roof-house/arrival-trial")
    assert response.is_success and "public" in response.headers["cache-control"]
    example = response.json()
    assert example["simultaneous"]["peak_queue"] > example["staggered"]["peak_queue"] == 0
    assert example["simultaneous"]["finish_s"] < example["staggered"]["finish_s"]
    project = client.post("/v1/examples/roof-house/projects").json()
    endpoint = f"/v1/layouts/{project['layout_id']}/revisions/0/building-flow"
    roof, = client.get(endpoint + "/options").json()
    scenario = example["staggered_input"]
    for key, duration in [("simultaneous", 0), ("staggered", 45)]:
        group, = scenario["groups"]
        request = {"scenario": {**scenario, "groups": [{**group, "end_s": duration}]},
                   "additional_layouts": [{"layout_id": roof["layout_id"], "revision": roof["revision"]}]}
        calculated = client.post(endpoint, json=request)
        assert calculated.is_success, calculated.text
        report = calculated.json()
        assert report["plans"] == example["plans"]
        assert report["result"] == example[key]
        assert report["result"]["completed"] == report["result"]["total"] == 12


@pytest.mark.parametrize("slug", ["hotel-banquet", "two-room-home", "practice-gym", "garden-market", "garden-slope", "hillside-garden"])
def test_example_copies_keep_the_public_plan_and_allow_independent_edits(client, slug):
    public = client.get(f"/v1/examples/{slug}").json()
    assert public["walkthrough"]["spawn"] and public["walkthrough"]["walkable_area_m2"] > 0
    model = client.get(f"/v1/examples/{slug}/model.glb")
    assert model.status_code == 200 and model.content[:4] == b"glTF"
    copied = client.post(f"/v1/examples/{slug}/projects").json()
    ctx = client.get("/v1/layouts/" + copied["layout_id"]).json()
    assert ctx["venue_name"] == public["name"] and ctx["layout"]["doc"] == public["layout"]
    assert client.get(f"/v1/artifacts/{ctx['glb_artifact_id']}/content").content == model.content
    first = public["layout"]["objects"][0]["id"]
    assert send(client, copied["layout_id"], 0, [{"op": "delete_object", "id": first}]).status_code == 200
    assert client.get(f"/v1/examples/{slug}").json()["layout"]["objects"][0]["id"] == first


def test_garden_slope_matches_survey_across_glb_walkthrough_and_installation():
    from io import BytesIO

    import trimesh
    from edt_api.design_examples import example_documents, public_example, public_model
    from edt_domain.geometry import support_height, surface_above
    from edt_domain.schema import CircleFootprint, RectFootprint
    from shapely.geometry import Point, Polygon

    geometry, _ = example_documents("garden-slope")
    ramp, deck = geometry.floors[0].floor_zones
    assert "slope" not in deck.model_dump()
    walk = public_example("garden-slope").walkthrough
    assert walk.walk_levels[0].slope == ramp.slope
    assert walk.object_bases_m["ramp_planter"] == pytest.approx(.325)
    assert walk.object_bases_m["view_bench"] == pytest.approx(.6)
    rect = RectFootprint(shape="rect", center=(7, 4), size=(2, .6), rotation_deg=90)
    circle = CircleFootprint(shape="circle", center=(7, 4), radius_m=.4)
    assert support_height(ramp, rect) == pytest.approx(.33)
    assert support_height(ramp, circle) == pytest.approx(.34)
    above = surface_above(ramp, .3)
    assert above.covers(Point(8, 2)) and not above.covers(Point(6, 2))
    scene = trimesh.load(BytesIO(public_model("garden-slope")), file_type="glb")
    mesh = scene.geometry["steps"]
    # Check the installed GLB triangles themselves in the exported Y-up frame.
    for x in (4.001, 7, 9.999):
        tops = []
        for triangle, (nx, ny, nz) in zip(mesh.triangles, mesh.face_normals, strict=True):
            if ny <= .01 or not Polygon(triangle[:, [0, 2]]).covers(Point(x, -3.2)):
                continue
            vx, vy, vz = triangle[0]
            tops.append(vy - (nx*(x-vx) + nz*(-3.2-vz))/ny)
        assert max(tops) == pytest.approx((x-4)/10, abs=1e-6)


def test_survey_preview_rejects_missing_stations_without_changing_saved_terrain(client):
    copied = client.post("/v1/examples/hillside-garden/projects").json()
    context = client.get("/v1/layouts/" + copied["layout_id"]).json()
    zone = context["venue_geometry"]["floors"][0]["floor_zones"][0]
    url = f"/v1/venue-versions/{context['venue_version_id']}/floors/ground/survey-preview"
    stations = zone["survey"]["points"]
    missing = client.post(url, json={"boundary": zone["boundary"], "points": stations[1:]})
    assert missing.status_code == 422 and "모서리" in missing.json()["detail"]
    preview = client.post(url, json={"boundary": zone["boundary"], "points": [*stations[:5], [5,6,-.45], *stations[6:]]})
    assert preview.status_code == 200, preview.text
    assert preview.json()["points"][5][2] == -.45
    assert client.get("/v1/layouts/" + copied["layout_id"]).json()["layout"]["revision"] == 0


def test_grid_csv_preview_and_save_preserve_the_private_plan_reference(client):
    copied = client.post("/v1/examples/hillside-garden/projects").json()
    layout = client.get("/v1/layouts/" + copied["layout_id"]).json()
    url = "/v1/venue-versions/" + layout["venue_version_id"]
    plan = client.get(url).json()
    floor = plan["geometry"]["floors"][0]
    zone = floor["floor_zones"][0]
    stations = zone["survey"]["points"]
    ref = plan["editor"]["survey_reference"]
    export = client.get(url + "/floors/ground/zones/hillside/survey.csv", params={"crs": "EPSG:4326"})
    assert export.is_success and export.headers["cache-control"] == "private, no-store"
    rows = export.text.splitlines()
    assert rows[0] == "lon,lat,z"
    coords = [list(map(float, row.split(","))) for row in rows[1:]]
    assert coords[0][:2] == [127.5, 38]
    coords[5][2] -= .25
    result = client.post(url + "/floors/ground/survey-preview", json={"boundary": zone["boundary"], "points": coords,
                         "frame": {"crs": "EPSG:4326", "reference": ref}})
    assert result.is_success, result.text
    preview = result.json()
    assert preview["max_corner_adjustment_m"] < .00001
    assert client.get(url).json()["revision"] == plan["revision"]
    zone["survey"] = {k: preview[k] for k in ("points", "faces")}
    updated = client.put(url + "/geometry?floor_id=ground", json={k: plan[k] for k in ("revision", "geometry", "editor")})
    assert updated.is_success, updated.text
    assert updated.json()["editor"]["survey_reference"] == ref
    assert zone["survey"]["points"][5][2] == pytest.approx(stations[5][2] - .25)
    assert "survey_reference" not in json.dumps(updated.json()["geometry"])
    assert client.get(url + "/floors/other/zones/hillside/survey.csv", params={"crs": "EPSG:5179"}).status_code == 404


def test_import_empty_outdoor_site_supports_design_tour_before_event_portals(client):
    import csv
    from io import StringIO

    venue = client.post("/v1/venues", json={"name":"뜰과 전망 마당", "venue_type":"outdoor"}).json()
    url = "/v1/venue-versions/" + venue["versions"][0]["id"]
    plan = client.get(url).json()
    floor = plan["geometry"]["floors"][0]
    fid = floor["id"]
    sample = ROOT / "apps/web/public/design/courtyard-survey.csv"
    with sample.open(encoding="utf-8") as file:
        rows = list(csv.DictReader(file))
    points = [[float(r[k]) for k in ("e","n","z")] for r in rows]
    ref = {"crs":"EPSG:5179","anchor":points[0][:2],"local_m":[0,0],"rotation_deg":0}
    res = client.post(f"{url}/floors/{fid}/site-preview", json={"points":points,
        "boundary_indices":[i for i,r in enumerate(rows) if r["role"] == "boundary"], "frame":{"crs":"EPSG:5179","reference":ref}})
    assert res.is_success, res.text
    site = res.json()
    assert site["area_m2"] == 204 and client.get(url).json()["geometry"]["floors"][0]["spaces"] == []
    floor["spaces"] = [{"id":"yard","name":"마당","kind":"outdoor","boundary":site["boundary"],"source":"drawing","ceiling_m":3,"clear_height_m":2.8}]
    floor["floor_zones"] = [{"id":"land","kind":"마당 지형","boundary":site["boundary"],"source":"drawing","survey":site["survey"],"level_m":0,"walkable":True}]
    plan["editor"]["survey_reference"] = ref
    saved = client.put(url + "/geometry", json={k:plan[k] for k in ("revision","geometry","editor")})
    assert saved.is_success, saved.text
    assert not saved.json()["report"]["compiled_ok"]
    assert client.post(url + "/compile").json()["artifacts"] == []
    assert client.post(url + "/compile?design_preview=true").json()["artifacts"]
    walk = client.get(url + "/walkthrough").json()["walkthrough"]
    assert walk["spawn"]["space_id"] == "yard" and walk["area_m2"] == 204
    studio = client.post(url + "/studio").json()
    layout = client.get("/v1/layouts/" + studio["layout_id"]).json()["layout"]
    assert not layout["report"]["blocked"] and layout["report"]["walkable_area_m2"] == 204
    output = client.get(f"{url}/floors/{fid}/zones/land/survey.csv?crs=EPSG:4326&include_boundary=true")
    assert output.is_success
    rows = list(csv.DictReader(StringIO(output.text)))
    assert len(rows) == 10 and sum(r["role"] == "boundary" for r in rows) == 6


def test_terrace_door_connects_inside_without_becoming_an_exit():
    from edt_api.design_examples import terrace_geometry
    from edt_domain.compiler import compile_space
    from edt_domain.schema import DoorState, LayoutDoc
    from shapely.geometry import Point

    geometry = terrace_geometry()
    opened = compile_space(geometry)
    assert opened.ok and opened.walkable.covers(Point(12, 4))
    assert opened.walkable.covers(Point(9.08, 4))
    assert not opened.walkable.covers(Point(15, 4))  # Fence inside the site boundary.
    assert [p.opening_id for p in opened.portals] == ["entrance"]
    closed = compile_space(geometry, LayoutDoc(schema_version="1.0", door_states=[DoorState(opening_id="patio", passable=False)]))
    assert not closed.walkable.covers(Point(12, 4))


def test_event_end_must_follow_start(client):
    version_id = approved_version(client)
    for end in ("13:00", "14:00:59"):
        response = client.post("/v1/events", json={**EVENT, "ends_at": end, "venue_version_id": version_id})
        assert response.status_code == 422
    valid = client.post("/v1/events", json={**EVENT, "starts_at": "00:00", "ends_at": "00:01", "venue_version_id": version_id})
    assert valid.status_code == 201, valid.text
    plan = client.get(f"/v1/events/{valid.json()['id']}/demand").json()
    assert plan["doc"]["departure"]["bins"] == [{"start": "00:00", "end": "00:01", "count": 100}]


def test_short_event_preserves_the_operators_own_departure_plan(client):
    event = client.post("/v1/events", json={**EVENT, "starts_at": "18:00", "ends_at": "18:20",
                        "expected_participants": 8, "venue_version_id": approved_version(client)}).json()
    path = f"/v1/events/{event['id']}/demand"
    initial = client.get(path).json()
    doc = initial["doc"]
    assert doc["departure"]["bins"][-1]["end"] == "18:20"
    doc["departure"]["bins"] = [{"start": "18:30", "end": "18:35", "count": 8}]
    saved = client.put(path, json=doc, params={"expected_revision": initial["revision"]})
    assert saved.status_code == 200, saved.text
    assert client.get(path).json() == saved.json() and not saved.json()["is_default"]


def test_new_event_has_an_empty_first_layout_and_context(client):
    event = new_event(client)
    assert [(x["name"], x["revision"], x["object_count"]) for x in event["layouts"]] == [("배치안 A", 0, 0)]
    context = client.get(f"/v1/layouts/{event['layouts'][0]['id']}").json()
    assert context["layout"]["report"]["blocked"] is False
    assert context["glb_artifact_id"] is not None
    assert context["event"]["venue_tier"] == "basic"


def test_command_creates_revision_and_reports_issues(client):
    layout_id = new_event(client)["layouts"][0]["id"]
    first = send(client, layout_id, 0, [booth("a", [8, 4])]).json()
    assert first["revision"] == 1
    second = send(client, layout_id, 1, [booth("b", [9, 4])]).json()
    assert second["revision"] == 2
    assert {i["code"] for i in second["report"]["issues"]} == {"L-02"}
    assert second["report"]["blocked"] is True


def test_stale_base_revision_is_rejected(client):
    layout_id = new_event(client)["layouts"][0]["id"]
    assert send(client, layout_id, 0, [booth("a", [8, 4])]).status_code == 200
    assert send(client, layout_id, 0, [booth("b", [12, 4])]).status_code == 409


def test_dry_run_validates_without_saving(client):
    layout_id = new_event(client)["layouts"][0]["id"]
    preview = send(client, layout_id, 0, [booth("a", [8, 4])], dry_run=True).json()
    assert (preview["revision"], len(preview["doc"]["objects"])) == (0, 1)
    assert client.get(f"/v1/layouts/{layout_id}").json()["layout"]["doc"]["objects"] == []


def test_undo_restores_content_as_a_new_revision(client):
    layout_id = new_event(client)["layouts"][0]["id"]
    send(client, layout_id, 0, [booth("a", [8, 4])])
    send(client, layout_id, 1, [{"op": "move_object", "id": "a", "center": [10, 4]}])
    undone = send(client, layout_id, 2, [{"op": "restore_revision", "number": 1}]).json()
    assert undone["revision"] == 3
    assert undone["doc"]["objects"][0]["footprint"]["center"] == [8, 4]


def test_unknown_object_and_bad_op_are_rejected(client):
    layout_id = new_event(client)["layouts"][0]["id"]
    assert send(client, layout_id, 0, [{"op": "delete_object", "id": "nope"}]).status_code == 422
    assert send(client, layout_id, 0, [{"op": "teleport", "id": "a"}]).status_code == 422


def test_layout_copy_is_independent(client):
    event = new_event(client)
    layout_a = event["layouts"][0]["id"]
    send(client, layout_a, 0, [booth("a", [8, 4])])
    copy = client.post(f"/v1/events/{event['id']}/layouts", json={"name": "배치안 B", "copy_from_layout_id": layout_a}).json()
    assert copy["object_count"] == 1
    send(client, copy["id"], 0, [{"op": "delete_object", "id": "a"}])
    assert len(client.get(f"/v1/layouts/{layout_a}").json()["layout"]["doc"]["objects"]) == 1
    assert len(client.get(f"/v1/layouts/{copy['id']}").json()["layout"]["doc"]["objects"]) == 0


def test_building_connections_edits_models_and_floor_scoped_snapshots(client):
    import io

    import trimesh

    assert client.get("/v1/examples/practice-gym/building").status_code == 404
    base = "/v1/examples/roof-house"
    model = client.get(base + "/building.glb")
    model.raise_for_status()
    scene = trimesh.load(io.BytesIO(model.content), file_type="glb")
    steps = scene.geometry["steps"]
    top_faces = steps.face_normals[:, 1] > .999
    heights = {round(h, 3) for h in steps.triangles_center[top_faces, 1]}
    assert heights == {round(i * .18, 3) for i in range(1, 21)}
    layout = "/v1/layouts/" + client.post(base + "/projects?floor_id=roof").json()["layout_id"]
    context = client.get(layout).json()
    version = "/v1/venue-versions/" + context["venue_version_id"]
    assert context["has_building_tour"] and len(context["venue_geometry"]["floors"]) == 1
    first = client.get(layout + "/building?revision=0").json()
    assert [(f["id"], f["elevation_m"], f["layout_revision"]) for f in first["floors"]] == [("ground", 0, 0), ("roof", 3.6, 0)]
    assert "garden_bench" in {o["id"] for o in first["floors"][1]["layout"]["objects"]}
    current = client.get(version + "?floor_id=roof").json()
    old = current["vertical_links"][0]
    endpoint = version + "/vertical-links?floor_id=roof"
    def save(links, revision=current["revision"]):
        return client.put(endpoint, json={"links": links, "revision": revision})
    assert save([{**old, "to_pos": [3, 2]}]).status_code == 422
    assert save([{**old, "width_m": .5}]).status_code == 422
    assert save([old, old]).status_code == 422
    replacement = {**old, "kind": "ramp", "step_count": None}
    result = save([replacement])
    result.raise_for_status()
    assert save([old]).status_code == 409
    assert client.get(layout + "/building?revision=0").status_code == 409
    second = client.get(layout + "/building?revision=1").json()
    assert second["flights"][0]["link"]["kind"] == "ramp"
    assert all(f["layout_revision"] == 1 for f in second["floors"])
    assert client.get(layout + "/building.glb", params={"geometry_revision": first["geometry_revision"]}).status_code == 409
    model = client.get(layout + "/building.glb", params={"geometry_revision": second["geometry_revision"]})
    model.raise_for_status()
    assert model.content[:4] == b"glTF" and model.content != client.get(base + "/building.glb").content
    assert len(client.get(layout + "/revisions/0").json()["venue_geometry"]["floors"]) == 1
    save([], result.json()["revision"]).raise_for_status()
    assert not client.get(layout).json()["has_building_tour"]


def test_short_external_ramp_has_clearance_on_both_landings():
    from edt_api.design_examples import roof_house, space
    from edt_domain.building import build_tour
    from shapely.geometry import Point, Polygon

    venue, _ = roof_house()
    lower, upper = venue.floors
    landing = space("entry_landing", "마당", "outdoor", 0, -2, 6.7, 2, 0)
    lower = lower.model_copy(update={"spaces": [*lower.spaces[:-1], landing]})
    upper = upper.model_copy(update={"elevation_m": .15})
    ramp = venue.vertical_links[0].model_copy(update={"kind": "ramp", "from_pos": (6.7, -1), "step_count": None})
    tour = build_tour(venue.model_copy(update={"floors": [lower, upper], "vertical_links": [ramp]}), {})
    for floor in tour.floors:
        body = Point(6.85, -1).buffer(.35)
        assert any(Polygon(p.outer, p.holes).covers(body) for p in floor.walk.polygons)


def test_event_types_list_templates_with_their_participant_types(client):
    types = {t["id"]: t for t in client.get("/v1/event-types").json()}
    assert {"festival", "expo", "seminar", "concert", "networking", "party", "game"} <= set(types)
    assert [p["id"] for p in types["concert"]["profiles"]] == ["audience", "fan", "companion"]
    assert types["seminar"]["label"] == "컨퍼런스·세미나"
    assert all(t["has_starter"] for t in types.values())


def test_starter_timeline_uses_the_event_hours_and_the_given_stage(client):
    version_id = approved_version(client)
    concert = {**EVENT, "event_type": "concert", "starts_at": "19:00", "ends_at": "21:00", "venue_version_id": version_id}
    event = client.post("/v1/events", json=concert).json()
    starter = client.get(f"/v1/events/{event['id']}/starter-timeline", params={"stage_id": "stage_1"}).json()
    (show,) = starter["programs"]
    assert (show["object_id"], show["start"], show["end"], show["kind"]) == ("stage_1", "19:00", "21:00", "performance")
    # 아직 저장하지 않았으므로 수요 계획은 그대로 기본값입니다(공연 템플릿: 게이트 90분 전).
    demand = client.get(f"/v1/events/{event['id']}/demand").json()
    assert demand["is_default"] and demand["doc"]["programs"] == [] and demand["doc"]["arrival"]["gate_open"] == "17:30"
    other = client.post("/v1/events", json={**EVENT, "event_type": "custom", "venue_version_id": version_id}).json()
    assert client.get(f"/v1/events/{other['id']}/starter-timeline", params={"stage_id": "s"}).status_code == 404
