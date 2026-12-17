"""Exercise independent organization databases, invitations and session cookies."""

import io
import json
import math
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from threading import Barrier

import ezdxf
import pytest
import trimesh
from alembic import command
from edt_api.design_examples import public_model
from edt_api.main import create_app
from edt_api.recovery import backup, restore
from edt_api.settings import Settings
from fastapi.testclient import TestClient
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union
from sqlalchemy import create_engine, event, text


def test_panorama_is_opt_in_revision_pinned_and_revocable(workspace_app, tmp_path):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as visitor:
        team.post("/v1/account/register", json={"workspace_name": "설계팀", "email": "pano@example.test",
                                                "password": "panorama-sharing-test"}).raise_for_status()
        workspace = team.get("/v1/account").json()["active"]
        spec = {"request_id": str(uuid.uuid4()), "name": "홀", "venue_type": "hotel", "environment": "indoor",
                "width_m": 8, "depth_m": 6, "ceiling_m": 3}
        layout = team.post("/v1/studio/projects", json=spec).json()["layout_id"]
        shares = f"/v1/layouts/{layout}/shares"
        root = tmp_path / "workspaces" / workspace / "renders" / layout
        request = {"revision": 0, "include_panorama": True}
        other = root / "1" / "panorama" / "result.jpg"
        other.parent.mkdir(parents=True)
        other.write_bytes(b"other revision")
        assert team.post(shares, json=request).status_code == 409
        assert team.post(shares, json={**request, "alternative": {"layout_id": layout, "revision": 1}}).status_code == 422
        image = root / "0" / "panorama" / "result.jpg"
        image.parent.mkdir(parents=True)
        image.write_bytes(b"issued revision")
        plain = team.post(shares, json={"revision": 0}).json()
        assert not plain.get("has_panorama")
        assert visitor.get(f"/v1/shared/{plain['token']}/panorama.jpg").status_code == 404
        issued = team.post(shares, json=request).json()
        assert issued["has_panorama"]
        assert sum(bool(row.get("has_panorama")) for row in team.get(shares).json()) == 1
        image.write_bytes(b"new render")
        url = f"/v1/shared/{issued['token']}"
        assert visitor.get(url).json()["has_panorama"]
        result = visitor.get(url + "/panorama.jpg")
        assert result.content == b"issued revision" and result.headers["content-type"] == "image/jpeg"
        assert "no-store" in result.headers["cache-control"]
        assert visitor.get(url + "/assets/panorama.jpg").status_code == 404
        assert team.delete(shares + "/" + issued["id"]).status_code == 204
        assert visitor.get(url + "/panorama.jpg").status_code == 404


def test_repeat_preview_validation_and_public_snapshot_use_the_same_group(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as customer:
        owner.post("/v1/account/register", json={"workspace_name":"정원 설치팀","email":"repeat@example.test",
                                                "password":"repeat-workspace-only"}).raise_for_status()
        layout_id = owner.post("/v1/examples/garden-market/projects").json()["layout_id"]
        base = "/v1/layouts/" + layout_id
        venue_id = owner.get(base).json()["venue_id"]
        model = public_model("garden-market")
        upload = owner.post(f"/v1/venues/{venue_id}/assets", data={"kind": "prop_glb"},
                            files={"file": ("stall.glb", model, "model/gltf-binary")})
        upload.raise_for_status()
        set_model = {"op": "update_object", "id": "stall_0", "model_asset_id": upload.json()["id"]}
        cmd = {"op":"repeat_objects","ids":["stall_0","stall_1","stall_2"],"key":"booths","columns":1,"rows":2,
               "heading_deg":0,"row_side":"right","row_gap_m":1.25,"column_gap_m":1}
        body = {"base_revision":0,"commands":[set_model, cmd]}
        invalid = {**body, "commands":[{**cmd,"row_gap_m":20}]}
        preview = owner.post(base+"/commands", json={**invalid, "dry_run":True}).json()
        assert any(i["code"] == "L-01" for i in preview["report"]["issues"])
        assert owner.post(base+"/commands", json=invalid).status_code == 422
        assert owner.get(base).json()["layout"]["revision"] == 0
        preview = owner.post(base+"/commands", json={**body, "dry_run":True}).json()
        saved = owner.post(base+"/commands", json=body)
        saved.raise_for_status()
        assert saved.json()["revision"] == 1 and saved.json()["doc"] == preview["doc"]
        assert owner.post(base+"/commands", json=body).status_code == 409
        public = "/v1/shared/" + owner.post(base+"/shares", json={"revision":1}).json()["token"]
        snapshot = customer.get(public).json()
        copies = [o for o in snapshot["layout"]["objects"] if o.get("repeat_position")]
        assert len(copies) == 3 and all(o["footprint"]["center"][1] == pytest.approx(6.97) for o in copies)
        assert all(o["model_preset"] == "market_stall" and o["repeat_position"]["row"] == 2 for o in copies)
        restored = owner.post(base+"/commands", json={"base_revision":1,"commands":[{"op":"restore_revision","number":0}]}).json()
        assert restored["revision"] == 2 and len(restored["doc"]["objects"]) == 7
        assert customer.get(public).json()["layout"] == snapshot["layout"]
        copied_stall = next(o for o in copies if o["repeat_position"]["source_id"] == "stall_0")
        frozen_model = next(entry for entry in snapshot["catalog"] if "stall_0" in entry["objectIds"])
        assert set(frozen_model["objectIds"]) == {"stall_0", copied_stall["id"]}
        assert customer.get(public + "/assets/" + frozen_model["glb"]).content == model


def test_floor_plans_keep_drawings_furniture_and_customer_revisions_together(workspace_app):
    from edt_api.design_examples import example_documents

    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as customer:
        team.post("/v1/account/register", json={"email": "floor@example.test", "password": "test-only-floor-account",
                                                "workspace_name": "층 검수"}).raise_for_status()
        base_id = team.post("/v1/examples/hall-terrace/projects").json()["layout_id"]
        base = "/v1/layouts/" + base_id
        version = "/v1/venue-versions/" + team.get(base).json()["venue_version_id"]
        original = team.get(version).json()
        created = team.post(version + "/floors", json={"revision": original["revision"], "name": "옥상", "elevation_m": 3.6})
        created.raise_for_status()
        roof = created.json()
        roof_id = roof["geometry"]["floors"][0]["id"]
        query = {"floor_id": roof_id}
        assert len(roof["floors"]) == 2
        assert team.post(version + "/floors", json={"revision": original["revision"], "name": "3F", "elevation_m": 7}).status_code == 409
        assert team.get(version, params={"floor_id": "missing"}).status_code == 422
        geom, inventory = example_documents("garden-market")
        upper = geom.floors[0].model_copy(update={"id": roof_id, "name": "옥상", "elevation_m": 3.6})
        roof_geom = geom.model_copy(update={"floors": [upper]}).model_dump(mode="json")
        before_save = roof["revision"]
        saved = team.put(version+"/geometry", params=query, json={"revision": before_save, "geometry": roof_geom,
                          "editor":{"confirmations":{"fixtures_reviewed": True}}})
        saved.raise_for_status()
        assert team.put(version+"/geometry", params=query, json={"revision": before_save, "geometry": roof_geom,"editor":{}}).status_code == 409
        updated = team.get(version).json()
        assert updated["geometry"]["floors"][0] == original["geometry"]["floors"][0]
        assert updated["editor"] == original["editor"]
        ref = {"target_ref":"span/0,0,0,5", "measured_m":5}
        team.put(version+"/measurements", params=query, json={"measurements":[ref]}).raise_for_status()
        assert team.get(version, params=query).json()["measurements"][0]["target_ref"] == ref["target_ref"]
        assert team.get(version).json()["measurements"] == original["measurements"]
        model = team.post(version+"/compile", params=query).json()["artifacts"][0]
        roof_layout_id = team.post(version+"/studio",params=query).json()["layout_id"]
        roof_layout = "/v1/layouts/"+roof_layout_id
        assert team.post(version+"/studio",params=query).json()["layout_id"] == roof_layout_id != base_id
        assert team.post(version+"/studio").json()["layout_id"] == base_id
        context = team.get(roof_layout).json()
        assert context["glb_artifact_id"] == model["id"] and context["venue_geometry"]["floors"] == [upper.model_dump(mode="json")]
        assert context["layout"]["doc"]["floor_id"] == roof_id and not context["layout"]["doc"]["objects"]
        obj = next(item for item in inventory.objects if item.model_preset == "terrace_bench").model_dump(mode="json")
        team.post(roof_layout+"/commands",json={"base_revision":0, "commands":[{"op":"add_object", "object":obj}]}).raise_for_status()
        preview_url = roof_layout + "/revisions/1/customer-preview"
        assert customer.get(preview_url).status_code == 401
        preview_response = team.get(preview_url)
        preview_response.raise_for_status()
        assert "no-store" in preview_response.headers["cache-control"]
        preview = preview_response.json()
        assert team.get(roof_layout + "/shares").json() == []
        public = "/v1/shared/"+team.post(roof_layout+"/shares",json={"revision":1}).json()["token"]
        snapshot = customer.get(public).json()
        assert {k: v for k, v in preview.items() if k != "catalog"} == {k: v for k, v in snapshot.items() if k != "catalog"}
        assert preview["catalog"] and all(p["glb"].startswith("/assets/props/") for p in preview["catalog"])
        assert snapshot["floor"]["name"] == "옥상" and snapshot["floor"]["elevation_m"] == 3.6
        assert [o["id"] for o in snapshot["layout"]["objects"]] == [obj["id"]]
        assert snapshot["walkthrough"] == team.get(roof_layout+"/walkthrough").json()["walkthrough"]
        assert customer.get(public+"/assets/room.glb").content == team.get(roof_layout+"/revisions/1/room.glb").content
        assert team.get(base+"/revisions/0/room.glb").content != customer.get(public+"/assets/room.glb").content
        roof_geom["floors"][0]["elevation_m"] = 4.2
        team.put(version+"/geometry",params=query,json={"revision":updated["revision"],"geometry":roof_geom,"editor":{}}).raise_for_status()
        assert team.get(roof_layout).json()["venue_geometry"]["floors"][0]["elevation_m"] == 4.2
        assert team.get(roof_layout+"/revisions/1").json()["venue_geometry"]["floors"][0]["elevation_m"] == 3.6
        assert team.get(base).json()["layout"]["revision"] == 0
        assert team.get(preview_url).json() == preview
        assert customer.get(public).json() == snapshot


def test_customer_building_freezes_selected_layouts_and_their_models(workspace_app, tmp_path, tmp_path_factory):
    app, config = workspace_app
    with TestClient(app) as team, TestClient(app) as guest, TestClient(app) as other:
        for client, name in ((team, "building"), (other, "another")):
            client.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                                                     "password": "building-test-only"}).raise_for_status()
        main = team.post("/v1/examples/roof-house/projects").json()["layout_id"]
        layout = "/v1/layouts/" + main
        revision = layout + "/revisions/0"
        context = team.get(layout).json()
        version = "/v1/venue-versions/" + context["venue_version_id"]
        [roof] = team.get(revision + "/share-options").json()
        assert roof["floor_id"] == "roof"
        assert guest.get(revision + "/share-options").status_code == 401
        assert other.get(revision + "/share-options").status_code == 404
        other_layout = other.post("/v1/examples/roof-house/projects").json()["layout_id"]
        copy = team.post(version + "/design-layouts", json={"copy_from_layout_id": roof["layout_id"], "name": "정원 설치안"})
        copy.raise_for_status()
        upper_id = copy.json()["id"]
        upper = "/v1/layouts/" + upper_id
        model = public_model("garden-market")
        uploaded = team.post(f"/v1/venues/{context['venue_id']}/assets", data={"kind": "prop_glb"},
                             files={"file": ("garden.glb", model, "model/gltf-binary")})
        uploaded.raise_for_status()
        bench = next(o for o in team.get(upper).json()["layout"]["doc"]["objects"] if o["id"] == "garden_bench")
        bench.update(id="chair_a", label="옥상 전용 가구", model_asset_id=uploaded.json()["id"])
        bench["footprint"]["center"] = [4, 2.2]
        team.post(upper + "/commands", json={"base_revision": 0, "commands": [{"op": "add_object", "object": bench}]}).raise_for_status()
        secret = team.post(version + "/floors", json={"name": "직원 보관층", "elevation_m": 7,
                                                    "revision": team.get(version).json()["revision"]})
        secret.raise_for_status()
        secret_id = secret.json()["geometry"]["floors"][0]["id"]
        secret_layout = team.post(version + "/studio", params={"floor_id": secret_id}).json()["layout_id"]
        assert {o["layout_id"] for o in team.get(revision + "/share-options").json()} == {roof["layout_id"], upper_id}

        def issue(pins, review=False):
            return team.post(layout + "/shares", json={"revision": 0, "additional_layouts": pins, "allow_review": review})

        for key, number, status in [(main, 0, 422), (secret_layout, 0, 422), (other_layout, 0, 404), (upper_id, 9, 404)]:
            assert issue([{"layout_id": key, "revision": number}]).status_code == status
        assert team.get(revision + "/customer-preview", params={"include": "bad"}).status_code == 422
        pins = [{"layout_id": upper_id, "revision": 1}]
        assert issue(pins + pins).status_code == 422
        single = "/v1/shared/" + issue([]).json()["token"]
        assert "building" not in guest.get(single).json() and "garden_bench" not in guest.get(single).text
        issued = issue(pins, review=True)
        issued.raise_for_status()
        token = issued.json()
        scope = token["scope"]
        assert [(f["layout_id"], f["revision"]) for f in scope] == [(main, 0), (upper_id, 1)]
        url = "/v1/shared/" + token["token"]
        snapshot = guest.get(url).json()
        response_text = json.dumps(snapshot, ensure_ascii=False)
        assert all(value not in response_text for value in [main, upper_id, secret_layout, "직원 보관층", "_workspace_scope"])
        [second] = snapshot["building"]["additional_floors"]
        assert snapshot["building"]["venue_name"] == context["venue_name"]
        assert second["floor"]["id"] == "roof" and second["revision"] == 1
        assert snapshot["building"]["flights"][0]["treads"] == 20
        query = {"include": upper_id + ":1"}
        preview = team.get(revision + "/customer-preview", params=query).json()
        assert preview["building"]["additional_floors"][0]["walkthrough"] == second["walkthrough"]
        roof_dxf = guest.get(url + "/installation.dxf", params={"floor_id": "roof"})
        roof_dxf.raise_for_status()
        assert "옥상 전용 가구 [chair_a]" in roof_dxf.text
        assert "옥상 전용 가구 [chair_a]" in team.get(revision + "/installation.dxf", params={**query, "floor_id": "roof"}).text
        assert guest.get(single + "/installation.dxf", params={"floor_id": "roof"}).status_code == 404
        assert "직원 보관층" not in roof_dxf.text
        room = guest.get(url + "/assets/room.glb").content
        assert room == team.get(revision + "/customer-preview/room.glb", params=query).content
        assert room != guest.get(single + "/assets/room.glb").content
        lower_asset, upper_asset = [next(p["glb"] for p in floor["catalog"] if "chair_a" in p["objectIds"])
                                    for floor in (snapshot, second)]
        assert lower_asset != upper_asset and guest.get(url + "/assets/" + upper_asset).content == model
        assert guest.get(url + "/assets/" + lower_asset).content == (tmp_path / "catalog/furniture.glb").read_bytes()
        assert guest.get(single + "/assets/" + upper_asset).status_code == 404
        team.post(upper + "/commands", json={"base_revision": 1, "commands": [
            {"op": "move_object", "id": "chair_a", "center": [4.5, 2.2]}]}).raise_for_status()
        assert guest.get(url).json() == snapshot
        new = issue([{"layout_id": upper_id, "revision": 2}]).json()
        updated = guest.get("/v1/shared/" + new["token"]).json()["building"]["additional_floors"][0]
        assert next(o for o in updated["layout"]["objects"] if o["id"] == "chair_a")["footprint"]["center"] == [4.5, 2.2]
        backup_dir = tmp_path_factory.mktemp("building-backup") / "archive"
        settings = Settings(database_url=config.get_main_option("sqlalchemy.url"), storage_dir=tmp_path, prop_catalog_dir=tmp_path / "catalog")
        files = backup(settings, backup_dir)
        [asset_key] = [key for key in files if key.endswith(f"/shares/{token['id']}/{upper_asset}")]
        assert (backup_dir / asset_key).read_bytes() == model
        guest.post(url + "/review", json={"reviewer": "설치 담당", "decision": "approved", "submission_id": str(uuid.uuid4())}).raise_for_status()
        team.delete(layout + "/shares/" + token["id"]).raise_for_status()
        assert guest.get(url).status_code == guest.get(url + "/assets/" + upper_asset).status_code == 404
        assert team.get(revision + "/reviews").json()[0]["scope"] == team.get(upper + "/revisions/1/reviews").json()[0]["scope"] == scope
        assert team.get(upper + "/revisions/2/reviews").json() == []
        plan = team.get(version, params={"floor_id": "roof"}).json()
        [stair] = plan["vertical_links"]
        team.put(version + "/vertical-links", params={"floor_id": "roof"}, json={
            "revision": plan["revision"], "links": [{**stair, "step_count": 24}]}).raise_for_status()
        latest_upper = team.get(upper).json()["layout"]["revision"]
        current_pin = [{"layout_id": upper_id, "revision": latest_upper}]
        assert issue(current_pin).status_code == 422
        latest_main = team.get(layout).json()["layout"]["revision"]
        changed = team.post(layout + "/shares", json={"revision": latest_main, "additional_layouts": current_pin})
        changed.raise_for_status()
        assert guest.get("/v1/shared/" + changed.json()["token"]).json()["building"]["flights"][0]["treads"] == 24
        assert guest.get("/v1/shared/" + new["token"]).json()["building"]["flights"][0]["treads"] == 20


def test_paired_proposal_freezes_each_option_assets_and_common_floors(workspace_app, tmp_path, tmp_path_factory):
    app, config = workspace_app
    with TestClient(app) as team, TestClient(app) as guest, TestClient(app) as outsider:
        for client, name in ((team, "proposal"), (outsider, "outsider")):
            client.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                                                      "password": "test-proposal-freeze"}).raise_for_status()
        main = team.post("/v1/examples/roof-house/projects").raise_for_status().json()["layout_id"]
        base = "/v1/layouts/" + main
        rev = base + "/revisions/0"
        context = team.get(base).raise_for_status().json()
        other_version = team.post("/v1/examples/roof-house/projects").json()["layout_id"]
        foreign = outsider.post("/v1/examples/roof-house/projects").json()["layout_id"]
        [roof] = team.get(rev + "/share-options").json()
        version = "/v1/venue-versions/" + context["venue_version_id"]
        second = team.post(version + "/design-layouts", json={"copy_from_layout_id": main, "name": "대체 설치안"}).raise_for_status().json()["id"]
        second_base = "/v1/layouts/" + second
        model = public_model("garden-market")
        asset = team.post(f"/v1/venues/{context['venue_id']}/assets", data={"kind": "prop_glb"},
                          files={"file": ("alternate.glb", model, "model/gltf-binary")}).raise_for_status().json()
        chair = next(o for o in context["layout"]["doc"]["objects"] if o["id"] == "chair_a")
        new_item = {**chair, "id": "alt_only", "label": "교체 의자", "model_asset_id": asset["id"]}
        team.post(second_base + "/commands", json={"base_revision": 0, "commands": [
            {"op": "delete_object", "id": "chair_a"}, {"op": "add_object", "object": new_item}]}).raise_for_status()
        share = {"revision": 0, "alternative": {"layout_id": second, "revision": 1},
                 "additional_layouts": [{"layout_id": roof["layout_id"], "revision": 0}]}
        for key, number, status in ((main, 0, 422), (roof["layout_id"], 0, 422), (second, 20, 404),
                                    (other_version, 0, 404), (foreign, 0, 404)):
            invalid = {**share, "alternative": {"layout_id": key, "revision": number}}
            assert team.post(base + "/shares", json=invalid).status_code == status
        assert team.post(base + "/shares", json={**share, "booking_version": 1}).status_code == 422
        assert team.get(rev + "/customer-preview", params={"alternative": "bad"}).status_code == 422
        single = team.post(base + "/shares", json={"revision": 0}).raise_for_status().json()
        old = "/v1/shared/" + single["token"]
        assert "comparison" not in guest.get(old).json()
        assert guest.get(old, params={"option": "b"}).status_code == 404
        issued = team.post(base + "/shares", json=share).raise_for_status().json()
        assert [(p["layout_id"], p["revision"]) for p in issued["scope"]] == [(main, 0), (roof["layout_id"], 0)]
        assert issued["alternative"]["layout_id"] == second
        listed = next(s for s in team.get(base + "/shares").json() if s["id"] == issued["id"])
        assert listed["alternative"] == issued["alternative"] and outsider.get(base + "/shares").json() == []
        url = "/v1/shared/" + issued["token"]
        primary, alternate = (guest.get(url, params={"option": o}).raise_for_status().json() for o in ["a", "b"])
        assert guest.get(url).json() == primary and guest.get(url, params={"option": "c"}).status_code == 422
        assert primary["comparison"] == alternate["comparison"] == {
            "venue_name": context["venue_name"],
            "a": {"name": issued["scope"][0]["layout_name"], "revision": 0}, "b": {"name": "대체 설치안", "revision": 1}}
        preview_pins = {"alternative": second + ":1", "include": roof["layout_id"] + ":0"}
        for option, doc, room in (("a", primary, "room.glb"), ("b", alternate, "b-room.glb")):
            params = {**preview_pins, "option": option}
            preview = team.get(rev + "/customer-preview", params=params).raise_for_status().json()
            assert preview["layout"] == doc["layout"] and preview["comparison"] == doc["comparison"]
            text = json.dumps(doc, ensure_ascii=False)
            assert all(value not in text for value in (main, second, roof["layout_id"], "_alternative", "_workspace_scope"))
            assert doc["building"]["additional_floors"][0]["floor"]["id"] == "roof"
            assert doc.get("room_glb", "room.glb") == room
            assert team.get(rev + "/customer-preview/room.glb", params=params).raise_for_status().content == guest.get(url + "/assets/" + room).raise_for_status().content
            assert ("교체 의자 [alt_only]" in guest.get(url + "/installation.dxf", params={"option": option}).raise_for_status().text) == (option == "b")
            assert ("교체 의자 [alt_only]" in team.get(rev + "/installation.dxf", params=params).raise_for_status().text) == (option == "b")
            assert guest.get(url + "/installation.dxf", params={"option": option, "floor_id": "roof"}).status_code == 200
        assert "alt_only" not in {o["id"] for o in primary["layout"]["objects"]}
        alternate_model = next(e["glb"] for e in alternate["catalog"] if "alt_only" in e["objectIds"])
        assert alternate_model.startswith("b-") and guest.get(url + "/assets/" + alternate_model).raise_for_status().content == model
        assert guest.get(old + "/assets/" + alternate_model).status_code == guest.get(url + "/assets/b-hidden.glb").status_code == 404
        team.post(second_base + "/commands", json={"base_revision": 1, "commands": [{"op": "delete_object", "id": "alt_only"}]}).raise_for_status()
        assert guest.get(url, params={"option": "b"}).json() == alternate
        backup_dir = tmp_path_factory.mktemp("proposal-backup") / "archive"
        files = backup(Settings(database_url=config.get_main_option("sqlalchemy.url"), storage_dir=tmp_path,
                                prop_catalog_dir=tmp_path / "catalog"), backup_dir)
        for name in ("room.glb", "b-room.glb", alternate_model):
            [key] = [key for key in files if key.endswith(f"/shares/{issued['id']}/{name}")]
            assert (backup_dir / key).read_bytes() == guest.get(url + "/assets/" + name).content
        team.delete(base + "/shares/" + issued["id"]).raise_for_status()
        assert guest.get(url, params={"option": "b"}).status_code == guest.get(url + "/assets/" + alternate_model).status_code == 404
        assert not list(tmp_path.glob(f"workspaces/*/shares/{issued['id']}"))
        folders_before = set(tmp_path.glob("workspaces/*/shares/*"))
        [original] = list(tmp_path.glob(f"workspaces/*/venues/{context['venue_id']}/{asset['id']}.glb"))
        original.unlink()
        failed = team.post(base + "/shares", json=share)
        assert failed.status_code == 422 and "교체 의자" in failed.text
        assert set(tmp_path.glob("workspaces/*/shares/*")) == folders_before
        assert [s["id"] for s in team.get(base + "/shares").json()] == [single["id"]]


def test_building_flow_uses_pinned_floor_geometry_and_viewer_access(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as viewer, TestClient(app) as visitor:
        for client, name in [(team, "설계"), (viewer, "검토")]:
            client.post("/v1/account/register", json={"email": f"floor-{id(client)}@example.test",
                        "workspace_name": name, "password": "floor-analysis-test-only"}).raise_for_status()
        main = team.post("/v1/examples/roof-house/projects").raise_for_status().json()["layout_id"]
        other = viewer.post("/v1/examples/roof-house/projects").raise_for_status().json()["layout_id"]
        layout = f"/v1/layouts/{main}"
        endpoint = layout + "/revisions/0/building-flow"
        roof, = team.get(endpoint + "/options").raise_for_status().json()
        pin = {"layout_id": roof["layout_id"], "revision": 0}
        groups = [{"from_floor": "ground", "to_floor": "roof", "count": 8, "from_pos": [1.45, -1], "to_pos": [7.8, -1]},
                  {"from_floor": "roof", "to_floor": "ground", "count": 4, "from_pos": [7.8, -1], "to_pos": [1.45, -1]}]
        body = {"additional_layouts": [pin], "scenario": {"groups": groups}}
        assert visitor.post(endpoint, json=body).status_code == 401
        assert viewer.post(endpoint, json=body).status_code == 404
        assert team.post(endpoint, json={**body, "additional_layouts": [{"layout_id": other, "revision": 0}]}).status_code == 404
        token = team.post("/v1/account/invitations", json={"role": "viewer"}).raise_for_status().json()["token"]
        viewer.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
        assert viewer.get(endpoint + "/options").raise_for_status().json() == [roof]
        usage = team.get("/v1/workspace/simulation-usage").raise_for_status().json()
        run = viewer.post(endpoint, json=body)
        assert run.raise_for_status().headers["cache-control"] == "private, no-store"
        first = run.json()
        assert first == team.post(endpoint, json=body).raise_for_status().json()
        assert [(f["floor_id"], f["revision"]) for f in first["floors"]] == [("ground", 0), ("roof", 0)]
        assert [f["link"]["id"] for f in first["flights"]] == ["garden_stair"]
        assert first["result"]["total"] == first["result"]["completed"] == 12
        assert first["result"]["links"][0]["entered"] == 12
        preview = team.get(layout + "/revisions/0/customer-preview", params={"include": str(roof["layout_id"]) + ":0"}).raise_for_status().json()
        assert first["plans"][0]["polygons"] == preview["walkthrough"]["polygons"]
        assert first["plans"][1]["polygons"] == preview["building"]["additional_floors"][0]["walkthrough"]["polygons"]
        assert team.get("/v1/workspace/simulation-usage").raise_for_status().json() == usage
        assert viewer.post(endpoint, headers={"Origin": "https://other.example.test"}, json=body).status_code == 403
        assert viewer.post(layout + "/commands?read_only=true", json={"base_revision": 0, "commands": []}).status_code == 403

        for pins, status in [([], 422), ([pin] * 8, 422), ([pin, pin], 422), ([{**pin, "revision": 100}], 404)]:
            assert viewer.post(endpoint, json={**body, "additional_layouts": pins}).status_code == status
        assert viewer.post(endpoint, json={**body, "scenario": {"groups": [{**groups[0], "count": 1_000_000}]}}).status_code == 422

        version = "/v1/venue-versions/" + team.get(layout).json()["venue_version_id"]
        plan = team.get(version, params={"floor_id": "roof"}).raise_for_status().json()
        stair, = plan["vertical_links"]
        team.put(version + "/vertical-links", params={"floor_id": "roof"},
                 json={"revision": plan["revision"], "links": [{**stair, "width_m": 1.05}]}).raise_for_status()
        new_pin = {**pin, "revision": 1}
        mixed = {**body, "additional_layouts": [new_pin]}
        assert viewer.post(endpoint, json=mixed).status_code == 422
        assert viewer.post(endpoint, json=body).raise_for_status().json() == first
        new = viewer.post(layout + "/revisions/1/building-flow", json=mixed).raise_for_status().json()
        assert new["flights"][0]["link"]["width_m"] == 1.05
        assert new["result"]["links"][0]["width_m"] == 1.05


def test_rotating_surveyed_floors_preserves_circulation_distance_and_queue(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team:
        team.post("/v1/account/register", json={"workspace_name": "외부 계단 실측", "email": "rotated@example.test",
                                               "password": "rotation-check-test-only"}).raise_for_status()
        results = []
        for angle in (0, 37, 45):
            theta = math.radians(angle)
            def survey(x, y, radians=theta):
                return (10 + x * math.cos(radians) - y * math.sin(radians),
                        -3 + x * math.sin(radians) + y * math.cos(radians))

            venue = team.post("/v1/studio/projects", json={"request_id": str(uuid.uuid4()), "name": f"회전 {angle}도",
                "venue_type": "outdoor", "environment": "outdoor", "width_m": 5, "depth_m": 5}).raise_for_status().json()
            version = "/v1/venue-versions/" + venue["venue_version_id"]
            upper = team.post(version + "/floors", json={"revision": team.get(version).json()["revision"],
                              "name": "상부 데크", "elevation_m": 3}).raise_for_status().json()["geometry"]["floors"][0]["id"]
            for floor_id, x in [("ground", 0), (upper, 9)]:
                params = {"floor_id": floor_id}
                plan = team.get(version, params=params).raise_for_status().json()
                geometry = plan["geometry"]
                geometry["floors"][0]["spaces"] = [{"id": "deck", "name": "5m 정사각 데크", "kind": "outdoor", "ceiling_m": 0,
                    "clear_height_m": 0, "source": "measured", "boundary": [
                        survey(x, 0), survey(x+5, 0), survey(x+5, 5), survey(x, 5)]}]
                team.put(version + "/geometry", params=params, json={"revision": plan["revision"], "geometry": geometry,
                                                                     "editor": {}}).raise_for_status()
                compiled = team.post(version + "/compile", params={**params, "design_preview": True}).raise_for_status().json()
                assert compiled["walkable_area_m2"] == pytest.approx(25, abs=.008)

            link = {"id": "east-steps", "kind": "stairs", "from_floor": "ground", "to_floor": upper, "width_m": 1.30,
                    "step_count": 18, "source": "measured", "from_pos": survey(5, 2.5), "to_pos": survey(9, 2.5)}
            team.put(version + "/vertical-links", json={"revision": team.get(version).json()["revision"], "links": [link]}).raise_for_status()
            team.post(version + "/studio", params={"floor_id": upper}).raise_for_status()
            base = "/v1/layouts/" + venue["layout_id"]
            url = base + f"/revisions/{team.get(base).json()['layout']['revision']}/building-flow"
            roof, = team.get(url + "/options").raise_for_status().json()
            pin = {"layout_id": roof["layout_id"], "revision": roof["revision"]}
            # A group walks diagonally to the lower landing and leaves the upper one in a different direction.
            group = {"from_floor": "ground", "to_floor": upper, "from_pos": survey(1.5, .40), "to_pos": survey(12.25, 3.75), "count": 9}
            reverse = {"from_floor": upper, "to_floor": "ground", "from_pos": group["to_pos"], "to_pos": group["from_pos"], "count": 3}
            near_edge = {**group, "count": 1, "from_pos": survey(1.5, .30)}
            run = team.post(url, json={"additional_layouts": [pin], "scenario": {"groups": [group, reverse, near_edge]}}).raise_for_status().json()
            result = run["result"]
            assert (result["completed"], result["unreachable"], result["links"][0]["entered"]) == (12, 1, 12)
            assert result["groups"][2]["reason"] and result["peak_queue"] > 0
            first = result["groups"][0]
            assert first["links"] == ["east-steps"] and len(first["legs"]) == 3
            expected_parts = [math.hypot(3.5, 2.1), 5, math.hypot(3.25, 1.25)]
            assert [leg["length_m"] for leg in first["legs"]] == pytest.approx(expected_parts, abs=.01)
            assert first["route_m"] == pytest.approx(sum(expected_parts), abs=.01)
            floors = {p["floor_id"]: unary_union([Polygon(poly["outer"], poly["holes"]) for poly in p["polygons"]]) for p in run["plans"]}
            for leg in first["legs"]:
                if leg["link_id"] is None:
                    path = LineString(leg["points"])
                    assert floors[leg["from_floor"]].buffer(.002).covers(path.buffer(.35))
            results.append(result)
        for rotated in results[1:]:
            aligned = results[0]
            assert aligned["peak_queue"] == rotated["peak_queue"]
            assert aligned["finish_s"] == pytest.approx(rotated["finish_s"], abs=.03)
            for before, after in zip(aligned["groups"][:2], rotated["groups"][:2], strict=True):
                assert before["wait_mean_s"] == pytest.approx(after["wait_mean_s"], abs=.03)


def test_shared_gym_seats_keep_the_scoreboard_at_its_issued_position(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest:
        team.post("/v1/account/register", json={"email":"coach@example.test", "password":"test-only-for-practice",
                                               "workspace_name":"체육관 운영팀"}).raise_for_status()
        sample = guest.get("/v1/examples/practice-gym").json()
        assert [(s["status"], s["blocker_id"]) for s in sample["sightlines"]] == [("blocked","scoreboard"),("clear",None)]
        layout = "/v1/layouts/" + team.post("/v1/examples/practice-gym/projects").json()["layout_id"]
        def publish(number):
            issued = team.post(layout + "/shares", json={"revision":number})
            issued.raise_for_status()
            return "/v1/shared/" + issued.json()["token"]
        first = publish(0)
        team.post(layout + "/commands", json={"base_revision":0,"commands":[
            {"op":"move_object","id":"scoreboard","center":[13.65,17.5]}]}).raise_for_status()
        next_view = guest.get(publish(1)).json()
        assert [r["status"] for r in next_view["report"]["sightlines"]] == ["clear","clear"]
        original = guest.get(first).json()
        assert original["report"]["sightlines"] == sample["sightlines"] == team.get(layout + "/revisions/0").json()["report"]["sightlines"]
        assert next(o for o in original["layout"]["objects"] if o["id"] == "scoreboard")["footprint"]["center"] == [13.65,11]
        saved = team.post(layout + "/commands", json={"base_revision":1,"commands":[
            {"op":"delete_sightline","id":"center_view"}]}).json()
        assert [r["id"] for r in saved["report"]["sightlines"]] == ["north_view"]


def test_workspaces_scope_layouts_files_and_permissions(workspace_app):
    app, config = workspace_app
    with TestClient(app) as owner, TestClient(app) as guest:
        assert owner.get("/v1/venues").status_code == 401
        assert owner.get("/v1/examples/hall-terrace").status_code == 200
        for client, name in [(owner, "hotel"), (guest, "stadium")]:
            created = client.post("/v1/account/register", json={
                "email": f"{name}@example.test", "password": "test-only-long-password", "workspace_name": name,
            })
            assert created.status_code == 201, created.text
            assert created.json()["workspaces"][0]["role"] == "owner" and "HttpOnly" in created.headers["set-cookie"]
        project = owner.post("/v1/examples/hall-terrace/projects").json()
        path = "/v1/layouts/" + project["layout_id"]
        context = owner.get(path).json()
        asset = "/v1/artifacts/" + context["glb_artifact_id"] + "/content"
        assert owner.get(asset).content[:4] == b"glTF"
        assert guest.get("/v1/venues").json() == []
        assert guest.get(path).status_code == 404
        assert guest.get(path + "/revisions/0/customer-preview").status_code == 404
        assert guest.get(asset).status_code == 404
        ws = owner.get("/v1/account").json()["active"]
        assert guest.post(f"/v1/account/workspaces/{ws}/select").status_code == 403
        invitation = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()
        result = guest.post("/v1/account/invitations/accept", json={"token": invitation["token"]})
        assert result.status_code == 200 and result.json()["active"] == ws
        assert guest.get(path).status_code == guest.get(asset).status_code == 200
        assert guest.post("/v1/examples/hall-terrace/projects").status_code == 403
        assert guest.post("/v1/account/invitations", json={"role": "editor"}).status_code == 403
        assert guest.post("/v1/account/invitations/accept", json={"token": invitation["token"]}).status_code == 404
        assert owner.post("/v1/examples/hall-terrace/projects", headers={"Origin": "https://other.example.test"}).status_code == 403
        command.upgrade(config, "head")
        assert owner.get(path).status_code == 200
        assert owner.post("/v1/account/logout").status_code == 204
        assert owner.get(asset).status_code == 401
        assert owner.post("/v1/account/login", json={"email": "HOTEL@example.test", "password": "test-only-long-password"}).status_code == 200
        assert owner.get(asset).status_code == 200


def test_recovery_preserves_workspaces_and_revisions_and_consumes_code_once(workspace_app):
    app, _ = workspace_app
    initial = {"email": "pilot@example.test", "password": "first-pilot-password"}
    other_login = {"email": "other@example.test", "password": "other-team-password"}
    with TestClient(app) as pilot, TestClient(app) as second_device, TestClient(app) as other:
        registered = pilot.post("/v1/account/register", json={**initial, "workspace_name": "홀", "issue_recovery_code": True})
        assert registered.status_code == 201 and registered.headers["cache-control"] == "no-store"
        first = registered.json()["recovery_code"]
        assert first and registered.json()["has_recovery_code"]
        assert first not in pilot.get("/v1/account").text
        second_device.post("/v1/account/login", json=initial).raise_for_status()
        other_identity = other.post("/v1/account/register", json={**other_login, "workspace_name": "정원"}).json()
        assert not other_identity["has_recovery_code"]
        invitation = other.post("/v1/account/invitations", json={"role": "viewer"}).json()
        second_device.post("/v1/account/invitations/accept", json={"token": invitation["token"]}).raise_for_status()
        before = pilot.get("/v1/account").json()
        layout = pilot.post("/v1/examples/hotel-banquet/projects").json()["layout_id"]
        path = f"/v1/layouts/{layout}"
        published = pilot.post(path + "/shares", json={"revision": 0}).json()
        shared_path = "/v1/shared/" + published["token"]
        original = other.get(shared_path).json()

        denied = pilot.post("/v1/account/recovery-code", json={"password": other_login["password"]})
        assert denied.status_code == 403
        issued = pilot.post("/v1/account/recovery-code", json={"password": initial["password"]})
        assert issued.status_code == 200 and issued.headers["cache-control"] == "no-store"
        current = issued.json()["recovery_code"]
        assert current != first
        reset_url = "/v1/account/reset-password"
        new_password = "new-password-for-pilot"
        body = {"email": initial["email"].upper(), "recovery_code": current.lower().replace("-", " "), "new_password": new_password}
        assert other.post(reset_url, json={**body, "recovery_code": first}).status_code == 400
        assert other.post(reset_url, json={**body, "email": other_login["email"]}).status_code == 400
        invalid = other.post(reset_url, json={**body, "new_password": "too-short"})
        assert invalid.status_code == 422 and "too-short" not in invalid.text and current not in invalid.text

        def reset(_):
            with TestClient(app) as fresh:
                return fresh.post(reset_url, json=body).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(reset, range(2))) == [204, 400]
        assert pilot.get(path).status_code == second_device.get("/v1/venues").status_code == 401
        assert pilot.post("/v1/account/login", json=initial).status_code == 401
        recovered = pilot.post("/v1/account/login", json={**initial, "password": new_password}).json()
        assert recovered["workspaces"] == before["workspaces"] and not recovered["has_recovery_code"]
        pilot.post(f"/v1/account/workspaces/{before['active']}/select").raise_for_status()
        assert pilot.get(path).json()["layout"]["revision"] == 0
        assert other.get("/v1/account").json()["active"] == other_identity["active"]
        assert other.get(shared_path).json() == original


def test_database_and_models_restore_to_a_separate_installation(workspace_app, tmp_path, tmp_path_factory, monkeypatch):
    from edt_api import recovery
    from edt_api.layout_renders import QUALITY
    from PIL import Image

    app, config = workspace_app
    source_url = config.get_main_option("sqlalchemy.url")
    source = Settings(database_url=source_url, storage_dir=tmp_path, prop_catalog_dir=tmp_path / "catalog",
                      workspace_required=True)
    target_name = "gp_test_" + uuid.uuid4().hex
    scratch = tmp_path_factory.mktemp("isolated_recovery")
    archive, instance = scratch / "archive", scratch / "instance"
    target = replace(source, database_url=source_url.rsplit("/", 1)[0] + "/" + target_name,
                     storage_dir=instance / "storage", prop_catalog_dir=instance / "catalog")
    with TestClient(app) as owner, TestClient(app) as other, TestClient(app) as guest:
        def login(name):
            return {"email": f"{name}@example.test", "password": "restore-fixture-only"}
        for client, name in [(owner, "hotel"), (other, "garden")]:
            client.post("/v1/account/register", json={**login(name), "workspace_name": name}).raise_for_status()
        hotel_code = owner.post("/v1/account/recovery-code", json={"password": login("hotel")["password"]}).json()["recovery_code"]
        hotel = owner.post("/v1/examples/hotel-banquet/projects").json()["layout_id"]
        other.post("/v1/examples/garden-market/projects").raise_for_status()
        layout_url = "/v1/layouts/" + hotel
        context = owner.get(layout_url).json()
        venue = context["venue_id"]
        original = public_model("two-room-home")
        uploaded = owner.post(f"/v1/venues/{venue}/assets", data={"kind": "prop_glb"},
                              files={"file": ("테이블.glb", original, "model/gltf-binary")}).json()["id"]
        owner.post(layout_url + "/commands", json={"base_revision": 0, "commands": [
            {"op": "resize_object", "id": "round_1", "size": [1.5, 1.5]}]}).raise_for_status()
        workspace = owner.get("/v1/account").json()["active"]
        renders = tmp_path / "workspaces" / workspace / "renders" / hotel / "1"
        render_url = layout_url + "/revisions/1/render"
        images = []
        for relative, query, color in (("", "", "red"), ("panorama", "?panorama=true", "green"),
                                       ("point-1/panorama", "?panorama=true&stop=1", "blue")):
            folder = renders / relative
            folder.mkdir(parents=True, exist_ok=True)
            Image.new("RGB", (16, 8), color).save(folder / "result.jpg")
            if relative != "panorama":
                (folder / QUALITY).touch()
            else:
                (folder / "quality-v1").touch()
            url = render_url + "/image" + query
            images.append((url, owner.get(url).raise_for_status().content))
        (renders / "job.lock").touch()
        (renders / "unused.tmp").touch()
        issued = owner.post(layout_url + "/shares", json={"revision": 1, "allow_review": True}).json()
        checks_url = layout_url + "/revisions/1/installation-checks"
        installed = owner.post(checks_url, json={"submission_id": str(uuid.uuid4()), "kind": "stock",
            "key": "preset:banquet_round", "planned": 2, "actual": 1, "tolerance": 0, "measured_by": "복구 검수팀"})
        installed.raise_for_status()
        url = "/v1/shared/" + issued["token"]
        revoked = owner.post(layout_url + "/shares", json={"revision": 0}).json()
        owner.delete(layout_url + "/shares/" + revoked["id"]).raise_for_status()
        guest.post(url + "/review", json={"decision": "approved", "reviewer": "설치팀",
                   "submission_id": str(uuid.uuid4()), "note": "1.50m 원탁 확정"}).raise_for_status()
        shared = guest.get(url).json()
        binaries = {name: guest.get(f"{url}/assets/{name}").content
                    for name in ["room.glb", *(item["glb"] for item in shared["catalog"])]}
        assert all(content.startswith(b"glTF") for content in binaries.values())
        reviews = owner.get(layout_url + "/revisions/1/reviews").json()
        assert reviews[0]["note"] == "1.50m 원탁 확정"

        project, roof = bookable_roof_house(owner, detached_floor=True)
        first, main = [banquet_booking(owner, project, start, end)["layouts"][0]["id"]
                       for start, end in [("09:00", "12:00"), ("10:00", "13:00")]]
        schedules = [booking_stock_url(key) for key in (first, main)]
        owner.put("/v1/furniture-stock/preset:chair_wood",
                  json={"label": "복원 검수 의자", "quantity": 4, "revision": 0}).raise_for_status()
        reserve = {"action": "reserve", "expected_version": 0}
        owner.put(schedules[0], json=reserve).raise_for_status()
        roof0 = [{"layout_id": roof, "revision": 0}]
        owner.put(schedules[1], json={**reserve, "additional_layouts": roof0}).raise_for_status()
        publication = owner.post(f"/v1/layouts/{main}/shares",
            json={"revision": 0, "booking_version": 1, "additional_layouts": roof0}).raise_for_status().json()
        booked_url = "/v1/shared/" + publication["token"]
        booked_snapshot = guest.get(booked_url).raise_for_status().json()
        assert booked_snapshot["supply"] == [{"label": "복원 검수 의자", "required": 3, "shortfall": 1}]
        booked_room = guest.get(booked_url + "/assets/room.glb").raise_for_status().content

        add_roof_chair(owner, roof)
        annex = next(f for f in owner.get(f"/v1/layouts/{main}").json()["floors"] if f["name"] == "별관")
        studio = owner.post(f"/v1/venue-versions/{project['venue_version_id']}/studio", params={"floor_id": annex["id"]})
        annex_id = studio.raise_for_status().json()["layout_id"]
        owner.put(schedules[1], json={"action": "reserve", "expected_version": 1, "additional_layouts": [
            {"layout_id": annex_id, "revision": 0}, {"layout_id": roof, "revision": 1}]}).raise_for_status()
        reports = [owner.get(path, params={"use_reserved": True}).raise_for_status().json() for path in schedules]
        assert [(f["layout_id"], f["revision"]) for f in reports[1]["reserved_scope"]] == [(main, 0), (annex_id, 0), (roof, 1)]
        chairs = [next(r for r in report["rows"] if r["model_key"] == "preset:chair_wood") for report in reports]
        assert [(r["required"], r["reserved_before"], r["reserved_elsewhere"], r["shortfall"]) for r in chairs] == [
            (2, 0, 4, 0), (4, 2, 2, 2)]

        # This write commits after snapshot export but before pg_dump starts.
        run_pg = recovery._pg
        def pg_with_concurrent_update(tool, params, *args):
            if tool == "pg_dump":
                owner.put(schedules[1], json={"action": "release", "expected_version": 2}).raise_for_status()
                owner.post(layout_url + "/commands", json={"base_revision": 1, "commands": [
                    {"op": "resize_object", "id": "round_1", "size": [1.2, 1.2]}]}).raise_for_status()
            return run_pg(tool, params, *args)
        with monkeypatch.context() as patch:
            patch.setattr(recovery, "_pg", pg_with_concurrent_update)
            files = backup(source, archive)
        assert owner.get(layout_url).json()["layout"]["revision"] == 2
        assert owner.get(schedules[1]).json()["reserved_scope"] == []
        assert "catalog/furniture.glb" in files and "database.dump" in files
        assert not any(key.endswith(("unused.tmp", "job.lock")) for key in files)
        assert any(key.endswith("/panorama/quality-v1") for key in files)
        assert restore(source, archive, target_name, instance) == files
        restored = create_app(target)
        try:
            with TestClient(restored) as new_owner, TestClient(restored) as new_other, TestClient(restored) as customer:
                new_owner.cookies.update(dict(owner.cookies))
                assert new_owner.get(layout_url).status_code == 401
                assert owner.get("/v1/account").json()["has_recovery_code"]
                assert new_owner.post("/v1/account/reset-password", json={"email": login("hotel")["email"],
                                      "recovery_code": hotel_code, "new_password": "restored-test-password"}).status_code == 400
                for client, name in [(new_owner, "hotel"), (new_other, "garden")]:
                    client.post("/v1/account/login", json=login(name)).raise_for_status()
                assert new_owner.get(layout_url).json()["layout"]["revision"] == 1
                for image_url, expected in images:
                    assert new_owner.get(image_url).raise_for_status().content == expected
                    assert new_other.get(image_url).status_code == 404
                assert new_owner.get(render_url).json()["legacy"] is False
                assert new_owner.get(render_url + "?panorama=true").json()["legacy"] is True
                assert new_owner.get(f"/v1/assets/{uploaded}/content").content == original
                assert new_other.get(layout_url).status_code == 404
                assert new_other.get(f"/v1/assets/{uploaded}/content").status_code == 404
                assert new_owner.get(layout_url + "/revisions/1/reviews").json() == reviews
                assert new_owner.get(checks_url).json()["records"] == [installed.json()]
                assert new_other.get(checks_url).status_code == 404
                assert customer.get(url).json() == shared
                assert [new_owner.get(path, params={"use_reserved": True}).raise_for_status().json()
                        for path in schedules] == reports
                assert customer.get(booked_url).raise_for_status().json() == booked_snapshot
                assert customer.get(booked_url + "/assets/room.glb").raise_for_status().content == booked_room
                assert customer.get("/v1/shared/" + revoked["token"]).status_code == 404
                for name, content in binaries.items():
                    assert customer.get(f"{url}/assets/{name}").content == content
                # A fresh publication must use the recovered shared catalog too.
                new_owner.post(layout_url + "/shares", json={"revision": 1}).raise_for_status()
            with pytest.raises(ValueError, match="이미 존재하는 DB"):
                restore(source, archive, target_name, scratch / "occupied")
            assert not (scratch / "occupied").exists()
            manifest_path = archive / "manifest.json"
            original_manifest = manifest_path.read_bytes()
            manifest = json.loads(original_manifest)
            missing = next(key for key in files if key.endswith("/room.glb") and "/shares/" in key)
            del manifest["files"][missing]
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            with pytest.raises(ValueError, match="복원 DB가 참조"):
                restore(source, archive, "gp_test_" + uuid.uuid4().hex, scratch / "incomplete")
            assert not (scratch / "incomplete").exists()
            manifest_path.write_bytes(original_manifest)
            model = archive / "catalog/furniture.glb"
            model.write_bytes(model.read_bytes()[:-1])
            with pytest.raises(ValueError, match="체크섬 불일치"):
                restore(source, archive, "gp_test_" + uuid.uuid4().hex, scratch / "damaged")
            assert not (scratch / "damaged").exists()
        finally:
            restored.state.engine.dispose()
            admin = create_engine(source_url, isolation_level="AUTOCOMMIT")
            with admin.connect() as db:
                db.execute(text(f'DROP DATABASE "{target_name}"'))
            admin.dispose()


def test_restore_assigns_the_database_and_workspace_tables_to_the_service_role(workspace_app, tmp_path, tmp_path_factory):
    app, config = workspace_app
    source_url = config.get_main_option("sqlalchemy.url")
    source = Settings(database_url=source_url, storage_dir=tmp_path, prop_catalog_dir=tmp_path / "catalog")
    unique = uuid.uuid4().hex
    database, role = "gp_test_" + unique, "gp_role_" + unique
    scratch = tmp_path_factory.mktemp("service_role_restore")
    with TestClient(app) as client:
        identity = client.post("/v1/account/register", json={
            "email": "recovery-owner@example.test", "password": "test-only-service-role", "workspace_name": "시설팀",
        })
        identity.raise_for_status()
    backup(source, scratch / "archive")
    control = create_engine(source_url, isolation_level="AUTOCOMMIT")
    recovered = create_engine(source_url.rsplit("/", 1)[0] + "/" + database)
    try:
        with control.connect() as conn:
            conn.execute(text(f'CREATE ROLE "{role}"'))
        restore(source, scratch / "archive", database, scratch / "files", owner=role)
        with recovered.begin() as conn:
            conn.execute(text(f'SET LOCAL ROLE "{role}"'))
            assert conn.scalar(text("SELECT datdba = current_user::regrole FROM pg_database WHERE datname=current_database()"))
            assert conn.scalar(text("SELECT count(*) FROM public.gp_account")) == 1
            tables = conn.execute(text("""
                SELECT schemaname, tableowner FROM pg_tables
                WHERE tablename = 'venue' AND schemaname <> 'public'
            """)).all()
            assert len(tables) == 1 and tables[0].tableowner == role
            conn.execute(text(f'SELECT count(*) FROM "{tables[0].schemaname}".venue'))
    finally:
        recovered.dispose()
        with control.connect() as conn:
            conn.execute(text(f'DROP DATABASE IF EXISTS "{database}"'))
            conn.execute(text(f'DROP ROLE IF EXISTS "{role}"'))
        control.dispose()


def test_recovery_keeps_files_when_database_rename_acknowledgement_is_lost(workspace_app, tmp_path, tmp_path_factory, monkeypatch):
    import psycopg

    _, config = workspace_app
    source_url = config.get_main_option("sqlalchemy.url")
    source = Settings(database_url=source_url, storage_dir=tmp_path, prop_catalog_dir=tmp_path / "catalog")
    target = "gp_test_" + uuid.uuid4().hex
    scratch = tmp_path_factory.mktemp("rename_ack")
    archive, runtime = scratch / "archive", scratch / "runtime"
    backup(source, archive)
    execute = psycopg.Connection.execute

    def disconnect_after_rename(conn, query, *args, **kwargs):
        result = execute(conn, query, *args, **kwargs)
        if isinstance(query, psycopg.sql.Composed) and query.as_string(conn).startswith("ALTER DATABASE "):
            raise psycopg.OperationalError("lost acknowledgement")
        return result

    admin = create_engine(source_url, isolation_level="AUTOCOMMIT")
    try:
        with monkeypatch.context() as patch:
            patch.setattr(psycopg.Connection, "execute", disconnect_after_rename)
            with pytest.raises(RuntimeError, match="lost acknowledgement"):
                restore(source, archive, target, runtime)
        with admin.connect() as db:
            assert db.execute(text("SELECT 1 FROM pg_database WHERE datname=:name"), {"name": target}).scalar() == 1
        assert (runtime / "catalog/furniture.glb").read_bytes() == (tmp_path / "catalog/furniture.glb").read_bytes()
    finally:
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE IF EXISTS "{target}"'))
        admin.dispose()


def test_public_measured_trials_copy_the_exact_viewed_plan(workspace_app):
    app, _ = workspace_app
    base = "/v1/examples/"
    with TestClient(app) as visitor, TestClient(app) as team:
        team.post("/v1/account/register", json={"workspace_name": "배치 체험팀", "email": "trial@example.test",
                                                "password": "trial-workspace-only"}).raise_for_status()
        cases = [("hotel-banquet", 30, 1.429072, 1.729072), ("two-room-home", 225, 1.075, .625),
                 ("practice-gym", 200, 1, 2), ("garden-market", 160, 2.4, .8)]
        listed = visitor.get("/v1/examples").json()
        assert {x["slug"] for x in listed if x["has_trial"]} == {s for s, *_ in cases}
        for slug, cm, before, after in cases:
            url = base + slug
            params = {"trial_cm": cm}
            original = visitor.get(url).json()
            trial = visitor.get(url + "/trial", params=params).json()
            assert trial["initial_reading"] == pytest.approx(before) and trial["reading"] == pytest.approx(after)
            assert visitor.get(url, params=params).json()["layout"] == trial["layout"]
            assert visitor.post(url + "/projects", params=params).status_code == 401
            project = team.post(url + "/projects", params=params)
            project.raise_for_status()
            layout = team.get("/v1/layouts/" + project.json()["layout_id"]).json()["layout"]
            assert layout["revision"] == 0 and layout["doc"] == trial["layout"]
            assert layout["report"] == trial["report"]
            assert visitor.get(url).json() == original
        hotel = base + "hotel-banquet"
        warning = visitor.get(hotel + "/trial", params={"trial_cm": 60}).json()
        assert warning["report"]["blocked"] and warning["report"]["issues"][0]["code"] == "L-03"
        for endpoint in [hotel, hotel + "/trial"]:
            assert visitor.get(endpoint, params={"trial_cm": 11}).status_code == 422
        assert team.post(hotel + "/projects", params={"trial_cm": 61}).status_code == 422
        assert visitor.get(base + "roof-house/trial").status_code == 404


def test_round_tables_share_their_model_and_retain_the_issued_diameter(workspace_app, tmp_path):
    app, _ = workspace_app
    with TestClient(app) as planner, TestClient(app) as guest:
        planner.post("/v1/account/register", json={"workspace_name": "연회팀", "email": "banquet@example.test",
                                                   "password": "banquet-test-only"}).raise_for_status()
        project = planner.post("/v1/examples/hotel-banquet/projects").json()
        layout = "/v1/layouts/" + project["layout_id"]
        def issue(revision):
            response = planner.post(layout + "/shares", json={"revision": revision})
            response.raise_for_status()
            return "/v1/shared/" + response.json()["token"]
        first = issue(0)
        data = guest.get(first).json()
        assert not data["report"]["issues"]
        assert data["report"]["aisle_paths"][0]["meets_minimum"]
        model = next(entry for entry in data["catalog"] if "round_1" in entry["objectIds"])
        assert model["objectIds"] == ["round_1", "round_2"]
        assert model["washTint"] == "#efe5d3"
        binary = (tmp_path / "catalog/furniture.glb").read_bytes()
        assert guest.get(first + "/assets/" + model["glb"]).content == binary
        planner.post(layout + "/commands", json={"base_revision": 0, "commands": [
            {"op": "resize_object", "id": "round_1", "size": [1.5, 1.5]},
        ]}).raise_for_status()
        second = issue(1)
        for link, radius in [(first, .9), (second, .75)]:
            doc = guest.get(link).json()["layout"]
            table = next(item for item in doc["objects"] if item["id"] == "round_1")
            assert table["footprint"] == {"shape": "circle", "center": [2.45, 4.8], "radius_m": radius}
            assert sum(item["seat_count"] for item in doc["objects"]) == 12


@pytest.mark.parametrize(("environment", "venue_type", "width", "depth", "ceiling"), [
    ("indoor", "hotel", 7.25, 4.5, 2.75),
    ("outdoor", "garden", 10.5, 6.25, None),
])
def test_dimension_project_edits_and_shares_the_entered_plan(workspace_app, environment, venue_type, width, depth, ceiling):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as customer:
        team.post("/v1/account/register", json={"workspace_name": "설계팀", "email": "design@example.test",
                                                "password": "dimension-project-test"}).raise_for_status()
        spec = {"request_id": str(uuid.uuid4()), "name": " 봄 프로젝트 ", "venue_type": venue_type,
                "environment": environment, "width_m": width, "depth_m": depth}
        if ceiling is not None:
            spec["ceiling_m"] = ceiling
        created = team.post("/v1/studio/projects", json=spec)
        created.raise_for_status()
        ids = created.json()
        base = "/v1/layouts/" + ids["layout_id"]
        ctx = team.get(base).json()
        assert ctx["venue_id"] == ids["venue_id"] and ctx["venue_version_id"] == ids["venue_version_id"]
        assert ctx["event"] is None and team.get("/v1/events").json() == []
        assert ctx["layout"]["revision"] == 0 and ctx["layout"]["doc"]["objects"] == []
        assert not any(issue["severity"] == "error" for issue in ctx["layout"]["report"]["issues"])
        project, = team.get("/v1/studio/projects").json()
        assert project["id"] == ids["venue_id"] and project["name"] == "봄 프로젝트"
        assert project["venue_type"] == venue_type and project["declared_area_m2"] == pytest.approx(width * depth)
        assert [layout["id"] for layout in project["layouts"]] == [ids["layout_id"]]
        version = team.get("/v1/venue-versions/" + ids["venue_version_id"]).json()
        assert version["status"] == "draft" and version["approved_at"] is None and not version["measurements"]
        floor, = version["geometry"]["floors"]
        assert not any(floor[key] for key in ("openings", "columns", "fixed_objects", "floor_zones"))
        space, = floor["spaces"]
        footprint = box(0, 0, width, depth)
        assert Polygon(space["boundary"]).equals(footprint)
        assert space["source"] == "estimated" and (space["kind"] == "outdoor") == (environment == "outdoor")
        assert space["ceiling_m"] == space["clear_height_m"] == (ceiling or 0)

        original = base + "/revisions/0"
        walk = team.get(original + "/walkthrough").json()["walkthrough"]
        polygon, = walk["polygons"]
        assert Polygon(polygon["outer"], polygon["holes"]).equals(footprint)
        assert walk["spawn"]["space_id"] == space["id"] and footprint.contains(Point(walk["spawn"]["pos"]))
        model = team.get(original + "/room.glb")
        model.raise_for_status()
        meshes = trimesh.load(io.BytesIO(model.content), file_type="glb").geometry
        if environment == "indoor":
            assert set(meshes) == {"walls", "floor", "ceiling"}
            assert meshes["walls"].bounds[:, 1] == pytest.approx([0, ceiling])
            assert meshes["ceiling"].bounds[0, 1] == pytest.approx(ceiling)
            slab = meshes["floor"]
        else:
            assert set(meshes) == {"terrace"}
            slab = meshes["terrace"]
        assert slab.bounds[0] == pytest.approx([0, -.05, -depth])
        assert slab.bounds[1] == pytest.approx([width, 0, 0])

        chair = {"id": "lobby-chair", "type": "prop", "label": "의자", "model_preset": "chair_wood", "height_m": .85,
                 "footprint": {"shape": "rect", "center": [2, 2], "size": [.5, .5]}, "blocks_walking": True}
        saved = team.post(base + "/commands", json={"base_revision": 0, "commands": [{"op": "add_object", "object": chair}]})
        saved.raise_for_status()
        assert saved.json()["revision"] == 1
        current = team.get(base + "/walkthrough").json()["walkthrough"]
        free, = current["polygons"]
        assert Polygon(free["outer"], free["holes"]).equals(footprint.difference(box(1.75, 1.75, 2.25, 2.25)))
        assert current["geometry_sha256"] == walk["geometry_sha256"]
        share = team.post(base + "/shares", json={"revision": 1})
        share.raise_for_status()
        link = "/v1/shared/" + share.json()["token"]
        frozen = customer.get(link).json()
        assert frozen["floor"]["spaces"] == floor["spaces"] and frozen["walkthrough"] == current
        assert frozen["layout"]["objects"][0]["footprint"]["center"] == [2, 2]
        assert customer.get(link + "/assets/room.glb").content == model.content
        asset, = frozen["catalog"]
        assert asset["objectIds"] == [chair["id"]]
        assert customer.get(link + "/assets/" + asset["glb"]).content == public_model()
        drawing = customer.get(link + "/installation.dxf")
        drawing.raise_for_status()
        cad = ezdxf.read(io.StringIO(drawing.content.decode("utf-8")))
        assert cad.units == ezdxf.units.MM
        boundary, = cad.modelspace().query(f'LWPOLYLINE[layer=="{environment.upper()}"]')
        assert Polygon(boundary.get_points("xy")).equals(box(0, 0, width * 1000, depth * 1000))

        moved = team.post(base + "/commands", json={"base_revision": 1, "commands": [
            {"op": "move_object", "id": chair["id"], "center": [3.5, 3]}]})
        moved.raise_for_status()
        assert team.get(base).json()["layout"]["doc"]["objects"][0]["footprint"]["center"] == [3.5, 3]
        assert customer.get(link).json() == frozen
        assert team.get(original + "/walkthrough").json()["walkthrough"] == walk
        assert team.post("/v1/studio/projects", json=spec).json() == ids
        assert team.get(base).json()["layout"]["revision"] == 2


def test_dimension_project_retries_are_atomic_and_workspace_scoped(workspace_app):
    app, _ = workspace_app
    url = "/v1/studio/projects"
    spec = {"request_id": str(uuid.uuid4()), "name": "정원", "environment": "outdoor", "venue_type": "park",
            "width_m": 7, "depth_m": 5}
    with TestClient(app) as owner, TestClient(app) as other, TestClient(app) as visitor:
        assert visitor.post(url, json=spec).status_code == 401
        for client, name in [(owner, "north"), (other, "south")]:
            client.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                                                      "password": "isolated-project-test"}).raise_for_status()
        for invalid in ({"width_m": .9}, {"depth_m": 501}, {"venue_type": " "}, {"name": " "},
                        {"request_id": "bad-id"}, {"environment": "indoor"}, {"ceiling_m": 3},
                        {"environment": "indoor", "ceiling_m": 101}):
            assert owner.post(url, json={**spec, **invalid}).status_code == 422
        assert owner.get(url).json() == []

        def reject_revision(conn, cursor, statement, parameters, context, executemany):
            if statement.lstrip().startswith("INSERT INTO") and ".layout_revision " in statement:
                raise RuntimeError("test: revision write interrupted")

        event.listen(app.state.engine, "before_cursor_execute", reject_revision)
        try:
            with pytest.raises(RuntimeError, match="test: revision write interrupted"):
                owner.post(url, json=spec)
        finally:
            event.remove(app.state.engine, "before_cursor_execute", reject_revision)
        assert owner.get(url).json() == [] and owner.get("/v1/venues").json() == []

        started = Barrier(2)

        def submit(_):
            started.wait(timeout=5)
            response = owner.post(url, json=spec)
            response.raise_for_status()
            return response.json()

        with ThreadPoolExecutor(max_workers=2) as pool:
            first, retry = pool.map(submit, range(2))
        assert first == retry and len(owner.get(url).json()) == 1
        assert owner.post(url, json={**spec, "width_m": 8}).status_code == 409
        assert len(owner.get("/v1/venues").json()) == 1
        assert other.get(url).json() == []
        path = "/v1/layouts/" + first["layout_id"]
        assert other.get(path).status_code == 404
        independent = other.post(url, json={**spec, "width_m": 8})
        independent.raise_for_status()
        assert independent.json()["layout_id"] != first["layout_id"] and len(other.get(url).json()) == 1
        token = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()["token"]
        other.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
        other.get(path).raise_for_status()
        assert other.post(url, json=spec).status_code == 403
        assert other.post(url, json={**spec, "request_id": str(uuid.uuid4())}).status_code == 403
        assert len(owner.get(url).json()) == 1


def test_project_library_resumes_saved_plans_and_scopes_their_covers(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as guest, TestClient(app) as anonymous:
        library = "/v1/studio/projects"
        assert anonymous.get(library).status_code == 401
        for client, name in [(owner, "garden"), (guest, "visitor")]:
            client.post("/v1/account/register", json={"workspace_name": name, "email": f"{name}@example.test",
                                                       "password": "project-library-test"}).raise_for_status()
        copied = owner.post("/v1/examples/hotel-banquet/projects").json()
        empty = owner.post("/v1/venues", json={"name": "정원", "venue_type": "outdoor"}).json()
        path = "/v1/layouts/" + copied["layout_id"]
        old = owner.get(path + "/revisions/0/plan.png")
        assert old.headers["content-type"] == "image/png" and old.content.startswith(b"\x89PNG")
        assert guest.get(library).json() == [] and guest.get(path + "/revisions/0/plan.png").status_code == 404
        assert anonymous.get(path + "/revisions/0/plan.png").status_code == 401
        context = owner.get(path).json()
        layout_b = owner.post(f"/v1/venue-versions/{context['venue_version_id']}/design-layouts",
                              json={"name": "가든 리셉션", "copy_from_layout_id": copied["layout_id"]}).json()
        owner.post(path + "/commands", json={"base_revision": 0, "commands": [
            {"op": "move_object", "id": "round_1", "center": [3.4, 4.8]}]}).raise_for_status()
        result = owner.get(library)
        assert "no-store" in result.headers["cache-control"]
        by_id = {p["id"]: p for p in result.json()}
        assert by_id[empty["id"]]["layouts"] == []
        project = by_id[context["venue_id"]]
        first, second = project["layouts"]
        assert project["status"] == "draft" and project["version"] == first["floorplan_version"] == 1
        assert (first["id"], first["revision"], first["object_count"]) == (
            copied["layout_id"], 1, len(context["layout"]["doc"]["objects"]))
        assert second["id"] == layout_b["id"] and second["name"] == "가든 리셉션"
        assert owner.get(path + "/revisions/1/plan.png").content != old.content
        assert owner.get(path + "/revisions/0/plan.png").content == old.content
        assert owner.get(path + "/revisions/40/plan.png").status_code == 404
        endpoint = "/v1/venues/" + project["id"] + "/name"
        change = {"expected_name": project["name"], "name": "봄 연회"}
        assert guest.patch(endpoint, json=change).status_code == 404
        assert owner.patch(endpoint, json=change).json() == "봄 연회"
        assert owner.patch(endpoint, json=change).json() == "봄 연회"
        assert owner.patch(endpoint, json={**change, "name": "여름 연회"}).status_code == 409
        invitation = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()
        guest.post("/v1/account/invitations/accept", json={"token": invitation["token"]}).raise_for_status()
        assert next(p for p in guest.get(library).json() if p["id"] == project["id"])["name"] == "봄 연회"
        assert guest.get(path + "/revisions/0/plan.png").content == old.content
        assert guest.patch(endpoint, json=change).status_code == 403


def test_team_prop_editions_are_opt_in_and_reusable_within_one_workspace(workspace_app, tmp_path):
    app, _ = workspace_app
    model = public_model("hotel-banquet")
    with TestClient(app) as planner, TestClient(app) as other, TestClient(app) as visitor:
        for client, name in [(planner, "hotel"), (other, "other")]:
            client.post("/v1/account/register", json={"workspace_name": name, "email": f"{name}@example.test",
                                                       "password": "furniture-test-only"}).raise_for_status()
        assert visitor.get("/v1/team-props").status_code == 401
        def project(slug):
            path = "/v1/layouts/" + planner.post(f"/v1/examples/{slug}/projects").json()["layout_id"]
            return path, planner.get(path).json()["venue_id"]
        _, origin = project("hotel-banquet")
        layout, garden = project("garden-market")
        response = planner.post(f"/v1/venues/{origin}/assets", data={"kind": "prop_glb"},
                                files={"file": ("round.glb", model, "model/gltf-binary")})
        response.raise_for_status()
        source = response.json()
        assert source["team_prop"] is None and planner.get("/v1/team-props").json() == []
        publish = f"/v1/team-props/{source['id']}"
        use = f"/v1/venues/{garden}/team-props/{source['id']}"
        spec = {"name": "호텔 원탁", "shape": "circle", "category": "tables", "width_m": 1.5,
                "depth_m": 1.5, "height_m": .75, "seat_count": 4, "blocks_walking": True}
        stock_path = "/v1/furniture-stock/asset:" + source["id"]
        stock = {"quantity": 0, "label": spec["name"], "revision": 0}
        assert other.put(stock_path, json=stock).status_code == 404
        planner.put(stock_path, json=stock).raise_for_status()
        body = {"base_revision": 0, "spec": spec}
        assert planner.put(publish, json={**body, "spec": {**spec, "width_m": 1}}).status_code == 422
        assert planner.put(publish, json=body).json()["revision"] == 1
        assert planner.put(publish, json=body).json()["revision"] == 1
        assert planner.get("/v1/team-props").json()[0]["spec"] == spec
        assert other.get("/v1/team-props").json() == []
        assert other.put(publish, json=body).status_code == other.post(use, json={"revision": 1}).status_code == 404
        invitation = planner.post("/v1/account/invitations", json={"role": "viewer"}).json()
        other.post("/v1/account/invitations/accept", json={"token": invitation["token"]}).raise_for_status()
        assert len(other.get("/v1/team-props").json()) == 1
        assert other.put(publish, json=body).status_code == other.post(use, json={"revision": 1}).status_code == 403

        files = set((tmp_path / "workspaces").rglob("*.glb"))
        with ThreadPoolExecutor(max_workers=2) as pool:
            first, retry = pool.map(lambda _: planner.post(use, json={"revision": 1}).json(), range(2))
        assert first == retry and first["id"] != source["id"]
        assert set((tmp_path / "workspaces").rglob("*.glb")) == files
        assert planner.get(f"/v1/assets/{first['id']}/content").content == model
        assert planner.put("/v1/team-props/" + first["id"], json=body).status_code == 404
        obj = {"id": "reused", "type": "table", "label": spec["name"], "footprint": {
            "shape": "circle", "center": [2, 2], "radius_m": .75}, "height_m": .75,
            "seat_count": 4, "model_asset_id": first["id"]}
        planner.post(layout + "/commands", json={"base_revision": 0, "commands": [{"op": "add_object", "object": obj}]}).raise_for_status()
        preview = planner.get(layout + "/revisions/1/customer-preview").json()
        model_path = next(e["glb"] for e in preview["catalog"] if "reused" in e["objectIds"])
        assert model_path == f"/api/v1/assets/{first['id']}/content"
        assert planner.get(model_path.removeprefix("/api")).content == model
        assert visitor.get(model_path.removeprefix("/api")).status_code == 401
        assert set((tmp_path / "workspaces").rglob("*.glb")) == files
        issued = planner.post(layout + "/shares", json={"revision": 1})
        issued.raise_for_status()
        shared = "/v1/shared/" + issued.json()["token"]
        new_spec = {**spec, "width_m": 1.2, "depth_m": 1.2}
        assert planner.put(publish, json={**body, "spec": new_spec}).status_code == 409
        assert planner.put(publish, json={"base_revision": 1, "spec": new_spec}).json()["revision"] == 2
        assert planner.post(use, json={"revision": 1}).status_code == 409
        second = planner.post(use, json={"revision": 2}).json()
        assert second["id"] != first["id"] and second["team_prop"]["spec"] == new_spec
        different_edition = {**obj, "id": "second", "label": "안내 테이블", "model_asset_id": second["id"]}
        updated = planner.post(layout + "/commands", json={"base_revision": 1, "commands": [{"op": "add_object", "object": different_edition}]})
        [stock_row] = [r for r in updated.json()["stock"] if r["model_key"].startswith("asset:")]
        assert stock_row["required"] == 2 and stock_row["quantity"] == 0
        planner.put(stock_path, json={**stock, "revision": 1, "quantity": 4}).raise_for_status()
        planner.put(publish, json={"base_revision": 2, "spec": new_spec, "listed": False}).raise_for_status()
        assert planner.get("/v1/team-props").json() == [] and planner.post(use, json={"revision": 3}).status_code == 404
        assets = {a["id"]: a for a in planner.get(layout).json()["prop_assets"]}
        assert assets[first["id"]]["team_prop"]["spec"] == spec
        frozen = visitor.get(shared).json()
        assert frozen["supply"] == [{"label": spec["name"], "required": 1, "shortfall": 1}]
        item = next(o for o in frozen["layout"]["objects"] if o["id"] == "reused")
        assert item["footprint"]["radius_m"] == .75 and item["seat_count"] == 4
        glb = next(e["glb"] for e in frozen["catalog"] if "reused" in e["objectIds"])
        assert visitor.get(f"{shared}/assets/{glb}").content == model


def test_customer_model_choice_follows_source_and_issued_specs_stay_frozen(workspace_app, tmp_path):
    app, _ = workspace_app
    model = public_model("practice-gym")
    assert model not in (public_model(), public_model("garden-market"))
    with TestClient(app) as team, TestClient(app) as guest:
        team.post("/v1/account/register", json={"workspace_name": "연회팀", "email": "spec@example.test",
                                                "password": "measured-model-spec"}).raise_for_status()
        def project(slug):
            path = "/v1/layouts/" + team.post(f"/v1/examples/{slug}/projects").json()["layout_id"]
            return path, team.get(path).json()["venue_id"]

        origin_layout, origin = project("hotel-banquet")
        layout, site = project("garden-market")
        uploaded = team.post(f"/v1/venues/{origin}/assets", data={"kind": "prop_glb"},
                             files={"file": ("team-original.glb", model, "model/gltf-binary")}).json()["id"]
        endpoint = f"/v1/team-props/{uploaded}"
        spec = {"name": "납품 원탁", "category": "tables", "shape": "circle", "width_m": 1.8, "depth_m": 1.8,
                "height_m": .75, "measurement_basis": "site", "measurement_note": "TEAM-ONLY-REFERENCE",
                "model_credit": "팀 제작"}
        team.put(endpoint, json={"base_revision": 0, "spec": spec}).raise_for_status()
        ctx = team.get(origin_layout).json()
        existing_id = ctx["layout"]["doc"]["objects"][0]["id"]
        bind = {"base_revision": 0, "commands": [{"op": "update_object", "id": existing_id, "model_asset_id": uploaded}]}
        trial = team.post(origin_layout + "/commands", json={**bind, "dry_run": True}).json()
        assert len(team.get(origin_layout).json()["prop_assets"]) == len(ctx["prop_assets"])
        result = team.post(origin_layout + "/commands", json=bind).json()
        assert result["doc"] == trial["doc"] and result["prop_specs"] == trial["prop_specs"]
        own = team.post(f"/v1/venues/{origin}/team-props/{uploaded}", json={"revision": 1}).json()
        assert next(o for o in result["doc"]["objects"] if o["id"] == existing_id)["model_asset_id"] == own["id"]
        assert own["id"] != uploaded and own["team_prop"]["spec"]["measurement_note"] == spec["measurement_note"]
        local = team.post(f"/v1/venues/{site}/team-props/{uploaded}", json={"revision": 1}).json()["id"]
        obj = {"id": "hotel_table", "type": "table", "label": "현장 원탁", "model_asset_id": local, "height_m": .75,
               "footprint": {"shape": "circle", "center": [2, 2], "radius_m": .75}}
        saved = team.post(layout + "/commands", json={"base_revision": 0, "commands": [{"op": "add_object", "object": obj}]}).json()
        baseline = saved["prop_specs"][obj["id"]]
        assert baseline["revision"] == 1 and baseline["width_m"] == 1.8 and baseline["measurement_basis"] == "site"
        def issue():
            response = team.post(layout + "/shares", json={"revision": 1})
            response.raise_for_status()
            return "/v1/shared/" + response.json()["token"], response.json()["id"]

        original, _ = issue()
        first = guest.get(original).json()
        handle = next(e["glb"] for e in first["catalog"] if obj["id"] in e["objectIds"])
        assert guest.get(f"{original}/assets/{handle}").content == model
        updated = {**spec, "width_m": 2, "depth_m": 2, "model_credit": "시설팀 디자인", "customer_model": "footprint"}
        team.put(endpoint, json={"base_revision": 1, "spec": updated}).raise_for_status()
        assert team.get(origin_layout).json()["layout"]["prop_specs"][existing_id]["width_m"] == 1.8
        private, share_id = issue()
        second = guest.get(private).json()
        for view in (second, team.get(layout + "/revisions/1/customer-preview").json()):
            assert view["prop_specs"][obj["id"]] == {**baseline, "customer_model": "footprint", "model_credit": "시설팀 디자인"}
            assert not any(obj["id"] in e["objectIds"] for e in view["catalog"])
            placed = next(o for o in view["layout"]["objects"] if o["id"] == obj["id"])
            assert placed["model_asset_id"] is None and placed["model_preset"] == "dimension_block"
            assert placed["footprint"]["radius_m"] == .75 and placed["height_m"] == .75
            assert spec["measurement_note"] not in json.dumps(view)
        files = list((tmp_path / "workspaces").glob(f"*/shares/{share_id}/*.glb"))
        assert any(p.name == "room.glb" for p in files) and all(p.read_bytes() != model for p in files)
        assert guest.get(original).json()["prop_specs"][obj["id"]] == baseline
        assert guest.get(f"{original}/assets/{handle}").content == model
        team.put(endpoint, json={"base_revision": 2, "spec": spec}).raise_for_status()
        assert guest.get(private).json()["prop_specs"][obj["id"]]["customer_model"] == "footprint"
        fresh, _ = issue()
        assert any(obj["id"] in e["objectIds"] for e in guest.get(fresh).json()["catalog"])


def test_installation_drawing_keeps_real_cad_dimensions_and_revision(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest, TestClient(app) as other:
        for client, name in ((team, "plan-export"), (other, "other-export")):
            client.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                                                       "password": "drawing-export-test"}).raise_for_status()
        path = "/v1/layouts/" + team.post("/v1/examples/hotel-banquet/projects").json()["layout_id"]
        original = path + "/revisions/0/installation.dxf"
        share = team.post(path + "/shares", json={"revision": 0}).json()
        issued = "/v1/shared/" + share["token"] + "/installation.dxf"
        assert guest.get(original).status_code == 401 and other.get(original).status_code == 404
        team.post(path + "/commands", json={"base_revision": 0, "commands": [
            {"op": "resize_object", "id": "round_1", "size": [1.5, 1.5]}]}).raise_for_status()
        for response, radius in ((team.get(original), 900), (guest.get(issued), 900),
                                 (team.get(path + "/revisions/1/installation.dxf"), 750)):
            response.raise_for_status()
            assert response.headers["content-type"] == "application/dxf"
            assert "filename*=UTF-8''" in response.headers["content-disposition"]
            drawing = ezdxf.read(io.StringIO(response.content.decode("utf-8")))
            audit = drawing.audit()
            assert not audit.has_errors and not audit.has_fixes
            model = drawing.modelspace()
            assert drawing.units == ezdxf.units.MM
            assert model.query('LWPOLYLINE[layer=="INDOOR"]') and model.query('LWPOLYLINE[layer=="OUTDOOR"]')
            assert drawing.layers.get("INDOOR").is_off()
            walls = [Polygon(w.get_points("xy")) for w in model.query('LWPOLYLINE[layer=="WALL"]')]
            assert any(w.covers(Point(9050, 1500)) for w in walls)
            assert not any(w.covers(Point(9050, 4000)) for w in walls)
            assert any(portal.dxf.start.distance(portal.dxf.end) == pytest.approx(3200)
                       for portal in model.query('LINE[layer=="DOOR-OPEN"]'))
            tables = model.query('CIRCLE[layer=="FURNITURE"]')
            first = next(t for t in tables if tuple(t.dxf.center)[:2] == (2450, 4800))
            assert first.dxf.radius == radius
            dims = model.query('DIMENSION[layer=="DIMENSIONS"]')
            assert len(dims) == 2 and all(d.dxf.geometry in drawing.blocks for d in dims)
            assert any(d.get_measurement() == pytest.approx(1429, abs=1) for d in dims)
        team.delete(path + "/shares/" + share["id"]).raise_for_status()
        assert guest.get(issued).status_code == 404


def test_source_cad_placement_uses_the_issued_floor_and_unit(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest:
        team.post("/v1/account/register", json={"workspace_name": "WCS", "email": "cad-wcs@example.test",
                                                "password": "coordinate-frame-test"}).raise_for_status()
        base = "/v1/layouts/" + team.post("/v1/examples/hotel-banquet/projects").json()["layout_id"]
        context = team.get(base).json()
        version = "/v1/venue-versions/" + context["venue_version_id"]

        def underlay(code, x, y, size):
            source = ezdxf.new("R2010", units=code)
            source.modelspace().add_lwpolyline([(x,y),(x+size,y),(x+size,y+size),(x,y+size)], close=True)
            stream = io.StringIO()
            source.write(stream)
            upload = team.post("/v1/venues/" + context["venue_id"] + "/assets", data={"kind": "floor_plan"},
                               files={"file": ("base.dxf", stream.getvalue().encode(), "application/dxf")})
            upload.raise_for_status()
            plan = team.get(version).json()
            editor = {**plan["editor"], "underlay": {"asset_id": upload.json()["id"], "image_size": [0, 0]}}
            saved = team.put(version + "/geometry", json={"geometry": plan["geometry"], "revision": plan["revision"], "editor": editor})
            saved.raise_for_status()
            return team.get(base).json()["layout"]["revision"]

        def check(client, url, unit, center, radius, aisle):
            response = client.get(url + "/installation.dxf", params={"coordinates": "source"})
            response.raise_for_status()
            document = ezdxf.read(io.StringIO(response.content.decode()))
            assert document.units == unit and not document.audit().has_errors
            model = document.modelspace()
            table = next(t for t in model.query('CIRCLE[layer=="FURNITURE"]') if t.dxf.center.x == pytest.approx(center[0]))
            assert table.dxf.center.y == pytest.approx(center[1]) and table.dxf.radius == pytest.approx(radius)
            assert any(d.get_measurement() == pytest.approx(aisle, rel=.001) for d in model.query("DIMENSION"))

        r1 = underlay(5, 3250, -812, 1600)
        original = f"{base}/revisions/{r1}"
        share = lambda allow: team.post(base + "/shares", json={"revision": r1, "include_cad_reference": allow}).json()
        plain, included = share(False), share(True)
        ordinary, published = ("/v1/shared/" + s["token"] for s in (plain, included))
        assert "cad_reference" not in guest.get(ordinary).json()["floor"]
        assert guest.get(ordinary + "/installation.dxf?coordinates=source").status_code == 422
        assert included["includes_cad_reference"] and any(s.get("includes_cad_reference") for s in team.get(base + "/shares").json())
        assert "cad_reference" not in team.get(original + "/customer-preview").json()["floor"]
        assert team.get(original + "/customer-preview?include_cad_reference=1").json()["floor"]["cad_reference"]["unit_code"] == 5
        r2 = underlay(6, -50, 120, 16)
        proposal = {"revision": r1, "alternative": {"layout_id": base.split("/")[-1], "revision": r2}}
        for consent in (False, True):
            issued = team.post(base + "/shares", json={**proposal, "include_cad_reference": consent}).raise_for_status().json()
            link = "/v1/shared/" + issued["token"]
            for option, unit in (("a", 5), ("b", 6)):
                floor = guest.get(link, params={"option": option}).raise_for_status().json()["floor"]
                sheet = guest.get(link + "/installation.dxf", params={"coordinates": "source", "option": option})
                if consent:
                    assert floor["cad_reference"]["unit_code"] == ezdxf.read(io.StringIO(sheet.raise_for_status().content.decode())).units == unit
                else:
                    assert "cad_reference" not in floor and sheet.status_code == 422
        check(team, f"{base}/revisions/{r2}", 6, (-47.55, 124.8), .9, 1.429)
        check(team, original, 5, (3495, -332), 90, 142.9)
        check(guest, published, 5, (3495, -332), 90, 142.9)
        r3 = underlay(0, 0, 0, 16000)
        assert "cad_reference" not in team.get(version).json()["geometry"]["floors"][0]
        assert team.get(f"{base}/revisions/{r3}/installation.dxf?coordinates=source").status_code == 422
        assert team.get(f"{base}/revisions/{r3}/installation.dxf").status_code == 200
        team.delete(base + "/shares/" + included["id"]).raise_for_status()
        assert guest.get(published + "/installation.dxf?coordinates=source").status_code == 404


def test_field_installation_readings_belong_to_a_revision_and_workspace(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as viewer, TestClient(app) as guest:
        for client, name in [(team, "hotel-install"), (viewer, "another-team")]:
            client.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                                                      "password": "measured-field-test"}).raise_for_status()
        path = "/v1/layouts/" + team.post("/v1/examples/hotel-banquet/projects").json()["layout_id"]
        log = path + "/revisions/0/installation-checks"
        assert guest.get(log).status_code == 401 and viewer.get(log).status_code == 404
        initial = team.get(log).json()
        assert initial["records"] == [] and {t["kind"] for t in initial["targets"]} == {"aisle", "dimension", "stock"}
        aisle = next(t for t in initial["targets"] if t["kind"] == "aisle")
        assert aisle["planned"] == 1429 and len(aisle["section"]) == 2
        reading = {"submission_id": str(uuid.uuid4()), "kind": "aisle", "key": aisle["key"], "planned": aisle["planned"],
                   "actual": 1409, "tolerance": 20, "measured_by": "설치 A팀", "note": "PRIVATE-FIELD-MEASUREMENT"}
        with ThreadPoolExecutor(max_workers=2) as pool:
            first, retry = pool.map(lambda _: team.post(log, json=reading).json(), range(2))
        assert first == retry and first["within_tolerance"] and first["difference"] == -20
        assert team.post(log, json={**reading, "actual": 1}).status_code == 409
        for changes, code in [({"planned": 1500}, 409), ({"key": "not-a-target"}, 422), ({"actual": 1.5}, 422),
                              ({"tolerance": -1}, 422), ({"measured_by": " "}, 422)]:
            assert team.post(log, json={**reading, "submission_id": str(uuid.uuid4()), **changes}).status_code == code
        stock = next(t for t in initial["targets"] if t["key"] == "preset:banquet_round")
        assert stock["unit"] == "count" and stock["planned"] == 2 and stock["object_ids"] == ["round_1", "round_2"]
        recheck = team.post(log, json={**reading, "kind": "stock", "key": stock["key"], "planned": 2, "actual": 1,
                                       "tolerance": 0, "submission_id": str(uuid.uuid4())}).json()
        assert recheck["difference"] == -1 and not recheck["within_tolerance"]
        assert team.get(log).json()["records"] == [recheck, first]
        team.post(path + "/commands", json={"base_revision": 0, "commands": [{"op": "delete_object", "id": "round_1"}]}).raise_for_status()
        changed = team.get(path + "/revisions/1/installation-checks").json()
        assert not changed["records"] and next(t for t in changed["targets"] if t["key"] == stock["key"])["planned"] == 1
        assert team.get(log).json()["records"][0]["target"]["planned"] == 2
        narrow = team.post(log, json={**reading, "submission_id": str(uuid.uuid4()),
                                      "actual": 1190, "tolerance": 250}).json()
        assert narrow["within_tolerance"] and narrow["target"]["minimum"] == 1200 and narrow["meets_minimum"] is False
        invitation = team.post("/v1/account/invitations", json={"role": "viewer"}).json()
        viewer.post("/v1/account/invitations/accept", json={"token": invitation["token"]}).raise_for_status()
        assert viewer.get(log).json()["records"] == [narrow, recheck, first] and viewer.post(log, json=reading).status_code == 403
        share = team.post(path + "/shares", json={"revision": 0}).json()
        public = guest.get("/v1/shared/" + share["token"])
        public.raise_for_status()
        assert reading["note"] not in public.text and "installation_checks" not in public.json()


def test_team_stock_isolated_and_shared_across_the_selected_floors(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as other, TestClient(app) as guest:
        paths = []
        for client, name in ((team, "installation"), (other, "other")):
            client.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                                                     "password": "stock-test-only"}).raise_for_status()
            paths.append("/v1/layouts/" + client.post("/v1/examples/roof-house/projects").json()["layout_id"])
        main, elsewhere = paths
        model_key = "preset:chair_wood"
        path = "/v1/furniture-stock/" + model_key
        value = {"revision": 0, "quantity": 2, "label": "우드 체어"}
        assert guest.put(path, json=value).status_code == 401
        assert team.put(path, json={**value, "quantity": -1}).status_code == 422
        assert team.put(path, json={**value, "quantity": 1.5}).status_code == 422
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda n: team.put(path, json={**value, "quantity": n}), [2, 4]))
        assert sorted(r.status_code for r in responses) == [200, 409]
        first = next(r.json() for r in responses if r.is_success)
        saved = team.put(path, json={**value, "revision": first["revision"]}).json()
        def chairs(client, layout):
            return next(r for r in client.get(layout).json()["layout"]["stock"] if r["model_key"] == model_key)
        assert chairs(team, main)["required"] == 2
        assert chairs(other, elsewhere)["quantity"] is None
        [roof] = team.get(main + "/revisions/0/share-options").json()
        assert chairs(team, "/v1/layouts/" + roof["layout_id"])["quantity"] == 2
        body = {"revision": 0, "additional_layouts": [{"layout_id": roof["layout_id"], "revision": 0}]}
        issued = team.post(main + "/shares", json=body)
        issued.raise_for_status()
        url = "/v1/shared/" + issued.json()["token"]
        recorded_at = guest.get(url).json()["supply_as_of"]
        assert guest.get(url).json()["supply"] == [{"label": value["label"], "required": 3, "shortfall": 1}]
        assert team.get(main + "/revisions/0/customer-preview").json()["supply"][0]["shortfall"] == 0
        none_left = team.put(path, json={**saved, "quantity": 0}).json()
        assert team.get(main + "/revisions/0/customer-preview").json()["supply"][0]["shortfall"] == 2
        cleared = team.put(path, json={**none_left, "quantity": None}).json()
        assert cleared["quantity"] is None and "supply" not in team.get(main + "/revisions/0/customer-preview").json()
        assert guest.get(url).json()["supply"][0]["shortfall"] == 1
        assert guest.get(url).json()["supply_as_of"] == recorded_at
        assert team.put(path, json=saved).status_code == 409
        invitation = team.post("/v1/account/invitations", json={"role": "viewer"}).json()
        other.post("/v1/account/invitations/accept", json={"token": invitation["token"]}).raise_for_status()
        assert other.put(path, json=value).status_code == 403


def bookable_hotel(team):
    design = team.post("/v1/examples/hotel-banquet/projects").raise_for_status().json()["layout_id"]
    version = team.get(f"/v1/layouts/{design}").raise_for_status().json()["venue_version_id"]
    base = f"/v1/venue-versions/{version}"
    team.put(base + "/measurements", json={"measurements": [
        {"target_ref": "space/hall/edge/0", "measured_m": 9},
        {"target_ref": "space/hall/edge/1", "measured_m": 8},
    ]}).raise_for_status()
    team.post(base + "/compile").raise_for_status()
    team.post(base + "/approve").raise_for_status()
    return {"venue_version_id": version, "design_layout_id": design, "design_revision": 0}


def banquet_booking(team, hotel, start, end, date="2027-01-15"):
    return team.post("/v1/events", json={**hotel, "name": f"{date} {start} 연회", "event_type": "banquet",
        "event_date": date, "starts_at": start, "ends_at": end, "expected_participants": 12}).raise_for_status().json()


def booking_stock_url(layout, revision=0):
    return f"/v1/layouts/{layout}/revisions/{revision}/booking-stock"


def bookable_roof_house(team, *, detached_floor=False):
    ground = team.post("/v1/examples/roof-house/projects").raise_for_status().json()["layout_id"]
    context = team.get(f"/v1/layouts/{ground}").raise_for_status().json()
    version = context["venue_version_id"]
    base = f"/v1/venue-versions/{version}"
    measured = [("ground", "living", 5.4), ("roof", "roof_deck", 6.6)]
    if detached_floor:
        from edt_api.design_examples import example_documents

        created = team.post(base + "/floors", json={"revision": team.get(base).json()["revision"],
                                                    "name": "별관", "elevation_m": 7.2}).raise_for_status().json()
        annex_id = created["geometry"]["floors"][0]["id"]
        drawing, _ = example_documents("two-room-home")
        floor = drawing.floors[0].model_copy(update={"id": annex_id, "name": "별관", "elevation_m": 7.2})
        geometry = drawing.model_copy(update={"floors": [floor]}).model_dump(mode="json")
        team.put(base + "/geometry", params={"floor_id": annex_id}, json={"revision": created["revision"],
                 "geometry": geometry, "editor": {}}).raise_for_status()
        measured.append((annex_id, "living", 5.4))
    for floor, room, width in measured:
        params = {"floor_id": floor}
        team.put(base + "/measurements", params=params, json={"measurements": [
            {"target_ref": f"space/{room}/edge/0", "measured_m": width},
            {"target_ref": f"space/{room}/edge/1", "measured_m": 5},
        ]}).raise_for_status()
        team.post(base + "/compile", params=params).raise_for_status()
    team.post(base + "/approve").raise_for_status()
    roof = team.post(base + "/studio", params={"floor_id": "roof"}).raise_for_status().json()
    assert roof["event_id"] is None
    revision = team.get(f"/v1/layouts/{ground}").raise_for_status().json()["layout"]["revision"]
    return {"venue_version_id": version, "design_layout_id": ground, "design_revision": revision}, roof["layout_id"]


def add_roof_chair(team, roof):
    path = f"/v1/layouts/{roof}"
    source = team.get(path).raise_for_status().json()["layout"]["doc"]["objects"]
    chair = next(o for o in source if o["id"] == "garden_seat")
    chair["id"] = "second_terrace_seat"
    chair["footprint"]["center"] = [4.5, 2.2]
    edited = team.post(path + "/commands", json={"base_revision": 0, "commands": [{"op": "add_object", "object": chair}]})
    assert edited.raise_for_status().json()["revision"] == 1


def test_booking_stock_building_pins_freeze_combined_demand_and_customer_sheet(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest:
        team.post("/v1/account/register", json={"workspace_name": "복층 설치팀", "email": "floors@example.test",
                                                "password": "booking-floor-test"}).raise_for_status()
        project, roof = bookable_roof_house(team)
        bookings = [banquet_booking(team, project, start, end)
                    for start, end in [("09:00", "12:00"), ("10:00", "13:00"), ("11:00", "14:00")]]
        first, main, observer = [event["layouts"][0]["id"] for event in bookings]
        alternative = team.post(f"/v1/events/{bookings[1]['id']}/layouts", json={"name": "빈 대안"}).raise_for_status().json()["id"]
        team.put("/v1/furniture-stock/preset:chair_wood", json={"label": "우드 체어", "quantity": 4, "revision": 0}).raise_for_status()
        reserve = {"action": "reserve", "expected_version": 0}
        team.put(booking_stock_url(first), json=reserve).raise_for_status()
        url = booking_stock_url(main)
        shares = f"/v1/layouts/{main}/shares"
        roof0 = [{"layout_id": roof, "revision": 0}]
        roof1 = [{"layout_id": roof, "revision": 1}]

        def chairs(report):
            return next(r for r in report["rows"] if r["model_key"] == "preset:chair_wood")

        def competing_demand():
            return chairs(team.get(booking_stock_url(observer)).raise_for_status().json())["reserved_elsewhere"]

        def publish(version, additional):
            return team.post(shares, json={"revision": 0, "additional_layouts": additional, "booking_version": version})

        before = team.get(url, params={"include": f"{roof}:0"}).raise_for_status().json()
        assert [(f["floor_id"], f["revision"]) for f in before["selected_scope"]] == [("ground", 0), ("roof", 0)]
        assert before["version"] == 0 and before["reserved_scope"] == []
        assert [(f["layout_id"], f["revision"]) for f in before["options"]] == [(roof, 0)]
        assert (chairs(before)["required"], chairs(before)["reserved_before"], chairs(before)["shortfall"]) == (3, 2, 1)
        assert competing_demand() == 2  # Previewing the three chairs has not reserved them.
        assert publish(1, roof0).status_code == 409
        combined = team.put(url, json={**reserve, "additional_layouts": roof0}).raise_for_status().json()
        assert combined["reserved_scope"] == before["selected_scope"] and combined["version"] == 1
        as_reserved = team.get(booking_stock_url(alternative), params={"use_reserved": True}).raise_for_status().json()
        assert as_reserved["selected_scope"] == combined["reserved_scope"] and as_reserved["rows"] == combined["rows"]
        assert team.get(url, params={"use_reserved": True, "include": f"{roof}:0"}).status_code == 422
        assert team.put(url, json={**reserve, "additional_layouts": roof0}).raise_for_status().json()["version"] == 1
        assert competing_demand() == 5
        assert publish(1, []).status_code == 409
        manual = team.post(shares, json={"revision": 0}).raise_for_status().json()
        assert guest.get("/v1/shared/" + manual["token"]).json()["supply"] == [{"label": "우드 체어", "required": 2, "shortfall": 0}]
        team.delete(shares + "/" + manual["id"]).raise_for_status()
        issued = publish(1, roof0).raise_for_status().json()
        public = "/v1/shared/" + issued["token"]
        frozen = guest.get(public).raise_for_status().json()
        assert frozen["supply"] == [{"label": "우드 체어", "required": 3, "shortfall": 1}]
        assert all(name not in frozen for name in ("reserved_scope", "booking_version", "reserved_before"))

        # The venue's roof design is independently editable. Its new head must not
        # change the frozen allocation or publication until an operator replaces it.
        add_roof_chair(team, roof)
        preview = team.get(url, params={"include": f"{roof}:1"}).raise_for_status().json()
        assert preview["version"] == 1 and preview["reserved_scope"] == before["selected_scope"]
        assert (chairs(preview)["required"], chairs(preview)["shortfall"], competing_demand()) == (4, 2, 5)
        assert publish(1, roof1).status_code == 409
        newer = team.put(url, json={"action": "reserve", "expected_version": 1, "additional_layouts": roof1}).raise_for_status().json()
        assert newer["reserved_scope"] == preview["selected_scope"] and newer["version"] == 2
        assert competing_demand() == 6
        assert publish(1, roof0).status_code == 409
        reissued = publish(2, roof1).raise_for_status().json()
        assert guest.get("/v1/shared/" + reissued["token"]).json()["supply"] == [{"label": "우드 체어", "required": 4, "shortfall": 2}]
        assert guest.get(public).json() == frozen and len(team.get(shares).json()) == 2

        assert team.put(url, json={"action": "reserve", "expected_version": 2}).status_code == 409
        single = team.put(url, json={"action": "reserve", "expected_version": 2, "additional_layouts": []}).raise_for_status().json()
        assert single["version"] == 3 and [f["floor_id"] for f in single["reserved_scope"]] == ["ground"]
        assert competing_demand() == 4
        released = team.put(url, json={"action": "release", "expected_version": 3}).raise_for_status().json()
        assert released["reserved_scope"] == [] and competing_demand() == 2
        assert team.get(f"/v1/layouts/{roof}").json()["layout"]["revision"] == 1


def test_booking_stock_building_rejects_partial_and_stale_replacements(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as other:
        for client, name in [(team, "rooftop"), (other, "outside")]:
            client.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                                                      "password": "building-concurrent-test"}).raise_for_status()
        project, roof = bookable_roof_house(team)
        main = banquet_booking(team, project, "10:00", "12:00")["layouts"][0]["id"]
        url = booking_stock_url(main)
        observer = banquet_booking(team, project, "11:00", "14:00")["layouts"][0]["id"]
        other_event = banquet_booking(team, {**project, "design_layout_id": roof}, "16:00", "19:00")["layouts"][0]["id"]
        outside = []
        for client in (team, other):
            house = client.post("/v1/examples/roof-house/projects").raise_for_status().json()["layout_id"]
            [option] = client.get(f"/v1/layouts/{house}/revisions/0/share-options").raise_for_status().json()
            outside.append(option["layout_id"])
        add_roof_chair(team, roof)
        def selection(n):
            return {"layout_id": roof, "revision": n}

        def reserve(pins, expected=0):
            return team.put(url, json={"action": "reserve", "expected_version": expected, "additional_layouts": pins})

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda n: reserve([selection(n)]), [0, 1]))
        assert sorted(r.status_code for r in responses) == [200, 409]
        pinned = next(r.json() for r in responses if r.is_success)
        assert pinned["version"] == 1
        [ground, upper] = pinned["reserved_scope"]
        assert ground["layout_id"] == main and upper["layout_id"] == roof
        rev = upper["revision"]
        assert reserve([selection(rev)]).raise_for_status().json()["version"] == 1
        rows = team.get(booking_stock_url(observer)).raise_for_status().json()["rows"]
        assert next(r["reserved_elsewhere"] for r in rows if r["model_key"] == "preset:chair_wood") == 3 + rev
        invalid_scopes = [
            ([selection(0), selection(1)], 422),  # A single physical floor cannot be counted twice.
            ([selection(rev), {"layout_id": project["design_layout_id"], "revision": 0}], 422),
            ([selection(rev), {"layout_id": other_event, "revision": 0}], 404),
            ([selection(rev), {"layout_id": outside[0], "revision": 0}], 404),
            ([selection(rev), {"layout_id": outside[1], "revision": 0}], 404),
            ([selection(60)], 404),
        ]
        for bad, status in invalid_scopes:
            assert reserve(bad, expected=1).status_code == status
            params = [("include", f"{p['layout_id']}:{p['revision']}") for p in bad]
            assert team.get(url, params=params).status_code == status
        current = team.get(url).raise_for_status().json()
        assert current["version"] == 1 and current["reserved_scope"] == pinned["reserved_scope"]
        assert team.get(booking_stock_url(observer)).json()["rows"] == rows
        assert other.get(url).status_code == 404


def test_booking_stock_building_can_allocate_a_separate_floor_without_promising_a_tour(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team:
        team.post("/v1/account/register", json={"workspace_name": "별관 운영", "email": "annex@example.test",
                                                "password": "detached-stock-test"}).raise_for_status()
        project, roof = bookable_roof_house(team, detached_floor=True)
        primary = banquet_booking(team, project, "10:00", "12:00")["layouts"][0]["id"]
        layout = f"/v1/layouts/{primary}"
        annex = next(f for f in team.get(layout).json()["floors"] if f["name"] == "별관")
        studio = team.post(f"/v1/venue-versions/{project['venue_version_id']}/studio", params={"floor_id": annex["id"]})
        annex_layout = studio.raise_for_status().json()["layout_id"]
        source = team.get(f"/v1/layouts/{roof}").json()["layout"]
        chair = next(o for o in source["doc"]["objects"] if o["id"] == "garden_seat")
        chair["footprint"]["center"] = [2, 2]
        team.post(f"/v1/layouts/{annex_layout}/commands", json={"base_revision": 0,
            "commands": [{"op": "add_object", "object": chair}]}).raise_for_status()
        url = booking_stock_url(primary)
        options = team.get(url).json()["options"]
        assert {o["floor_id"] for o in options} == {"roof", annex["id"]}
        assert {o["floor_id"] for o in team.get(layout + "/revisions/0/share-options").json()} == {"roof"}
        pins = [{"layout_id": o["layout_id"], "revision": o["revision"]} for o in options]
        body = {"action": "reserve", "expected_version": 0, "additional_layouts": pins}
        stock = team.put(url, json=body).raise_for_status().json()
        assert stock["version"] == 1 and len(stock["reserved_scope"]) == 3
        assert next(r["required"] for r in stock["rows"] if r["model_key"] == "preset:chair_wood") == 4
        retried = team.put(url, json={**body, "additional_layouts": list(reversed(pins))}).raise_for_status().json()
        assert retried["version"] == 1 and retried["reserved_scope"] == stock["reserved_scope"]
        failed_share = team.post(layout + "/shares", json={"revision": 0, "booking_version": 1, "additional_layouts": pins})
        assert failed_share.status_code == 422
        assert team.get(layout + "/shares").json() == []
        assert team.get(url).json()["reserved_scope"] == stock["reserved_scope"]


def test_booking_stock_peak_by_model_and_published_procurement(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest:
        team.post("/v1/account/register", json={"workspace_name": "시설 운영", "email": "peak@example.test",
                                                "password": "booking-stock-peak"}).raise_for_status()
        main_hall, garden_hall = bookable_hotel(team), bookable_hotel(team)
        for preset, label, amount in [("banquet_chair", "연회 의자", 17), ("banquet_round", "원탁", 6)]:
            team.put("/v1/furniture-stock/preset:" + preset, json={
                "label": label, "quantity": amount, "revision": 0}).raise_for_status()
        main = banquet_booking(team, main_hall, "10:00", "14:00")["layouts"][0]["id"]
        base = f"/v1/layouts/{main}"
        state = booking_stock_url(main)
        seats = [f"seat_{table}_{seat}" for table in (1, 2) for seat in range(1, 7)]

        def reserve(hotel, start, end, *, chairs=12, date="2027-01-15"):
            layout = banquet_booking(team, hotel, start, end, date)["layouts"][0]["id"]
            revision = 0
            if chairs != len(seats):
                commands = [{"op": "delete_object", "id": key} for key in seats[chairs:]]
                changed = team.post(f"/v1/layouts/{layout}/commands", json={"base_revision": 0, "commands": commands})
                revision = changed.raise_for_status().json()["revision"]
            pin = booking_stock_url(layout, revision)
            team.put(pin, json={"action": "reserve", "expected_version": 0}).raise_for_status()
            return pin

        early = reserve(garden_hall, "09:00", "11:00")
        reserve(main_hall, "11:00", "13:00", chairs=6)
        reserve(garden_hall, "12:00", "13:30", chairs=3)
        reserve(garden_hall, "08:00", "10:00")  # Touches the beginning.
        reserve(garden_hall, "14:00", "16:00")  # Touches the end.
        reserve(garden_hall, "10:00", "14:00", date="2027-01-16")

        allocated = team.put(state, json={"action": "reserve", "expected_version": 0}).raise_for_status().json()
        rows = {r["model_key"]: r for r in allocated["rows"]}
        chair = rows["preset:banquet_chair"]
        assert (chair["quantity"], chair["required"], chair["reserved_elsewhere"], chair["available"], chair["shortfall"]) == (17, 12, 12, 5, 7)
        table = rows["preset:banquet_round"]
        assert (table["reserved_elsewhere"], table["available"], table["shortfall"]) == (4, 2, 0)
        assert (chair["reserved_before"], table["reserved_before"]) == (12, 4)
        untracked = rows["preset:table_high_round"]
        assert (untracked["required"], untracked["reserved_elsewhere"]) == (2, 4)
        assert untracked["quantity"] is untracked["available"] is untracked["shortfall"] is None

        publication = team.post(base + "/shares", json={"revision": 0}).raise_for_status().json()
        public_url = "/v1/shared/" + publication["token"]
        frozen = guest.get(public_url).raise_for_status().json()
        supply = {r["label"]: r for r in frozen["supply"]}
        assert supply == {"연회 의자": {"label": "연회 의자", "required": 12, "shortfall": 7},
                          "원탁": {"label": "원탁", "required": 2, "shortfall": 0}}
        team.put(early, json={"action": "release", "expected_version": 1}).raise_for_status()
        preview = team.get(base + "/revisions/0/customer-preview").raise_for_status().json()
        assert next(r["shortfall"] for r in preview["supply"] if r["label"] == "연회 의자") == 4
        team.put("/v1/furniture-stock/preset:banquet_chair", json={"label": "연회 의자", "quantity": 1, "revision": 1}).raise_for_status()
        row = next(r for r in team.get(state).json()["rows"] if r["model_key"] == "preset:banquet_chair")
        assert (row["reserved_elsewhere"], row["available"], row["shortfall"]) == (9, 0, 12)
        team.put("/v1/furniture-stock/preset:table_high_round", json={
            "label": "스탠딩 테이블", "quantity": 5, "revision": 0}).raise_for_status()
        newly_tracked = next(r for r in team.get(state).json()["rows"] if r["model_key"] == "preset:table_high_round")
        assert (newly_tracked["reserved_elsewhere"], newly_tracked["available"], newly_tracked["shortfall"]) == (4, 1, 1)
        assert guest.get(public_url).json() == frozen
        with app.state.engine.begin() as conn:
            conn.execute(text("UPDATE gp_shared_design SET expires_at = CURRENT_TIMESTAMP WHERE id = :id"), {"id": publication["id"]})
        assert guest.get(public_url).status_code == 404
        assert team.get(state).json()["reserved_layout_id"] == main


def test_booking_stock_first_confirmed_priority_does_not_duplicate_procurement(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as guest:
        team.post("/v1/account/register", json={"workspace_name": "설치 운영", "email": "priority@example.test",
                                                "password": "booking-priority-test"}).raise_for_status()
        hotel = bookable_hotel(team)
        team.put("/v1/furniture-stock/preset:banquet_chair", json={
            "label": "보유 의자", "quantity": 15, "revision": 0}).raise_for_status()
        # The earlier event was created first but its team confirms the chairs second.
        second = banquet_booking(team, hotel, "10:00", "12:00")["layouts"][0]["id"]
        first_event = banquet_booking(team, hotel, "11:00", "13:00")
        first = first_event["layouts"][0]["id"]
        reserve = {"action": "reserve", "expected_version": 0}

        def chair_values(layout, revision=0):
            report = team.get(booking_stock_url(layout, revision)).raise_for_status().json()
            row = next(r for r in report["rows"] if r["model_key"] == "preset:banquet_chair")
            return row["reserved_elsewhere"], row["reserved_before"], row["available"], row["shortfall"]

        team.put(booking_stock_url(first), json=reserve).raise_for_status()
        assert chair_values(second) == (12, 12, 3, 9)
        team.put(booking_stock_url(second), json=reserve).raise_for_status()
        assert team.put(booking_stock_url(first), json=reserve).raise_for_status().json()["version"] == 1
        assert chair_values(first) == (12, 0, 15, 0)
        assert chair_values(second) == (12, 12, 3, 9)
        links = []
        for layout in [first, second]:
            issue = team.post(f"/v1/layouts/{layout}/shares", json={"revision": 0}).raise_for_status().json()
            links.append("/v1/shared/" + issue["token"])

        def customer_shortages():
            return [guest.get(link).raise_for_status().json()["supply"][0]["shortfall"] for link in links]

        assert customer_shortages() == [0, 9]
        alternative = team.post(f"/v1/events/{first_event['id']}/layouts", json={
            "name": "의자 11개", "copy_from_layout_id": first}).raise_for_status().json()["id"]
        team.post(f"/v1/layouts/{alternative}/commands", json={
            "base_revision": 0, "commands": [{"op": "delete_object", "id": "seat_1_1"}]}).raise_for_status()
        pin = booking_stock_url(alternative, 1)
        team.put(pin, json={"action": "reserve", "expected_version": 1}).raise_for_status()
        assert chair_values(alternative, 1) == (12, 0, 15, 0)
        assert chair_values(second) == (11, 11, 4, 8)
        team.put(pin, json={"action": "release", "expected_version": 2}).raise_for_status()
        team.put(pin, json={"action": "reserve", "expected_version": 3}).raise_for_status()
        assert chair_values(second) == (11, 0, 15, 0)
        assert chair_values(alternative, 1) == (12, 12, 3, 8)
        assert customer_shortages() == [0, 9]

        simultaneous = [banquet_booking(team, hotel, "12:00", "15:00", "2027-01-16")["layouts"][0]["id"] for _ in range(2)]
        with ThreadPoolExecutor(max_workers=2) as pool:
            for response in pool.map(lambda layout: team.put(booking_stock_url(layout), json=reserve), simultaneous):
                response.raise_for_status()
        assert sorted(chair_values(layout) for layout in simultaneous) == [(12, 0, 15, 0), (12, 12, 3, 9)]


def test_booking_stock_pinned_revisions_alternatives_and_roles(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as team, TestClient(app) as other, TestClient(app) as guest:
        for client, name in [(team, "planner"), (other, "outsider")]:
            client.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                                                      "password": "booking-stock-test"}).raise_for_status()
        hotel = bookable_hotel(team)
        event = banquet_booking(team, hotel, "12:00", "14:00")
        main = event["layouts"][0]["id"]
        first = booking_stock_url(main)
        alternative = team.post(f"/v1/events/{event['id']}/layouts",
            json={"name": "리셉션 B", "copy_from_layout_id": main}).raise_for_status().json()["id"]
        second = booking_stock_url(alternative)
        team.post(f"/v1/layouts/{main}/commands", json={"base_revision": 0,
            "commands": [{"op": "delete_object", "id": "seat_1_1"}]}).raise_for_status()
        booked = {"action": "reserve", "expected_version": 0}
        assert guest.get(first).status_code == guest.put(first, json=booked).status_code == 401
        assert other.get(first).status_code == other.put(first, json=booked).status_code == 404
        assert team.get(booking_stock_url(hotel["design_layout_id"])).status_code == 422
        assert team.get(booking_stock_url(main, 30)).status_code == 404

        # The two editors submit different pins based on the same unreserved event.
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda url: team.put(url, json=booked), [first, second]))
        assert sorted(r.status_code for r in responses) == [200, 409]
        winner = next(r.json()["reserved_layout_id"] for r in responses if r.is_success)
        current = booking_stock_url(winner)
        assert team.put(current, json=booked).json()["version"] == 1
        empty_id = team.post(f"/v1/events/{event['id']}/layouts", json={"name": "빈 대안"}).raise_for_status().json()["id"]
        empty = booking_stock_url(empty_id)
        assert team.get(empty).json()["rows"] == []
        assert team.put(empty, json={"action": "reserve", "expected_version": 1}).status_code == 422
        prior = team.get(empty).json()
        assert (prior["reserved_layout_id"], prior["reserved_revision"], prior["version"]) == (winner, 0, 1)
        # The first plan's r1 has eleven chairs; both r0 alternatives have twelve.
        next_revision = booking_stock_url(main, 1)
        following = banquet_booking(team, {**hotel, "design_layout_id": main}, "13:00", "15:00")["layouts"][0]["id"]
        incoming = booking_stock_url(following)
        for unrelated in (hotel["design_layout_id"], following):
            assert team.post(f"/v1/layouts/{main}/shares", json={
                "revision": 0, "alternative": {"layout_id": unrelated, "revision": 0}}).status_code == 404

        def other_chairs():
            report = team.get(incoming).raise_for_status().json()
            assert report["version"] == 0 and report["reserved_layout_id"] is None
            return next(r["reserved_elsewhere"] for r in report["rows"] if r["model_key"] == "preset:banquet_chair")

        assert other_chairs() == 12
        foreign_layout = banquet_booking(other, bookable_hotel(other), "12:00", "14:00")["layouts"][0]["id"]
        foreign_pin = other.put(booking_stock_url(foreign_layout), json=booked).raise_for_status().json()
        assert all(row["reserved_elsewhere"] == 0 for row in foreign_pin["rows"])
        assert other_chairs() == 12
        changed = team.put(next_revision, json={"action": "reserve", "expected_version": 1}).raise_for_status().json()
        assert (changed["reserved_layout_id"], changed["reserved_revision"], changed["version"]) == (main, 1, 2)
        assert other_chairs() == 11
        assert team.put(current, json=booked).status_code == 409
        assert team.put(current, json={"action": "release", "expected_version": 2}).status_code == 409
        release = {"action": "release", "expected_version": 2}
        for _ in range(2):
            cleared = team.put(next_revision, json=release).raise_for_status().json()
            assert cleared["reserved_layout_id"] is cleared["reserved_revision"] is None and cleared["version"] == 3
        assert other_chairs() == 0
        assert team.put(first, json=booked).status_code == 409

        token = team.post("/v1/account/invitations", json={"role": "viewer"}).raise_for_status().json()["token"]
        other.post("/v1/account/invitations/accept", json={"token": token}).raise_for_status()
        assert other.get(first).json() == team.get(first).json()
        assert other.put(first, json={"action": "reserve", "expected_version": 3}).status_code == 403


def test_oversized_model_upload_keeps_the_previous_download(workspace_app, tmp_path, monkeypatch):
    app, _ = workspace_app
    model = public_model("hall-terrace")
    monkeypatch.setattr("edt_api.main.PLAN_LIMIT_BYTES", len(model))
    with TestClient(app) as owner:
        account = owner.post("/v1/account/register", json={
            "workspace_name": "설치팀", "email": "models@example.test", "password": "model-test-only",
        })
        assert account.status_code == 201
        venue = owner.post("/v1/venues", json={"name": "홀", "venue_type": "hall"})
        assert venue.status_code == 201
        endpoint = f"/v1/venues/{venue.json()['id']}/assets"

        def upload(data):
            return owner.post(endpoint, data={"kind": "prop_glb"}, files={"file": ("prop.glb", data, "model/gltf-binary")})

        first = upload(model)
        assert first.status_code == 201
        content = f"/v1/assets/{first.json()['id']}/content"
        workspace_files = tmp_path / "workspaces"
        before = {p for p in workspace_files.rglob("*") if p.is_file()}
        assert len(before) == 1
        assert upload(model + b" ").status_code == 413
        assert {p for p in workspace_files.rglob("*") if p.is_file()} == before
        assert owner.get(content).content == model
        assert upload(model).status_code == 201


def test_workspace_upload_budget_handles_parallel_requests_legacy_files_and_replay(workspace_app, tmp_path):
    from edt_api.workspaces import schema_name

    app, _ = workspace_app
    model = public_model("hotel-banquet")
    size = len(model)
    with TestClient(app) as team, TestClient(app) as other, TestClient(app) as guest:
        def register(client, name):
            return client.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                               "password": "budget-test-only"}).json()["active"]
        ws = register(team, "venue-upload")
        register(other, "separate-upload")
        budget = f"/v1/account/workspaces/{ws}/upload-budget"
        def set_limit(client, old, new):
            return client.put(budget, json={"previous_bytes": old, "limit_bytes": new})
        usage = "/v1/workspace/storage"
        assert guest.get(usage).status_code == 401
        assert other.get(usage).json()["source_bytes"] == 0
        assert set_limit(other, None, size).status_code == 403
        set_limit(team, None, size).raise_for_status()
        assert set_limit(team, None, size + 1).status_code == 409
        venue = team.post("/v1/venues", json={"name":"호텔", "venue_type":"hotel"}).json()["id"]
        endpoint = f"/v1/venues/{venue}/assets"
        keys = [str(uuid.uuid4()), str(uuid.uuid4())]
        def upload(key, payload=model):
            return team.post(endpoint, data={"kind":"prop_glb", "upload_id":key}, files={"file":("table.glb", payload, "model/gltf-binary")})
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(upload, keys))
        assert sorted(r.status_code for r in results) == [201, 413]
        index = next(i for i, r in enumerate(results) if r.is_success)
        asset = results[index].json()
        assert upload(keys[index]).json()["id"] == asset["id"]
        assert upload(keys[index], model + b"x").status_code == 409
        assert team.get(f"/v1/venues/{venue}/upload-capacity", params={"kind":"prop_glb"}).json()["remaining_bytes"] == 0
        assert other.get(f"/v1/venues/{venue}/upload-capacity", params={"kind":"prop_glb"}).status_code == 404
        measured = team.get(usage).json()
        assert (measured["source_files"], measured["source_bytes"], measured["venue_files_bytes"]) == (1, size, size)
        assert measured["by_kind"] == {"prop_glb":size}
        assert other.get(usage).json()["limit_bytes"] is None
        # A team catalog edition in another venue references the original file.
        team.put("/v1/team-props/" + asset["id"], json={"base_revision":0, "spec":{"name":"원탁","shape":"circle",
            "category":"tables","width_m":1.5,"depth_m":1.5,"height_m":.75}}).raise_for_status()
        second = team.post("/v1/venues", json={"name":"정원", "venue_type":"garden"}).json()["id"]
        team.post(f"/v1/venues/{second}/team-props/{asset['id']}", json={"revision":1}).raise_for_status()
        assert team.get(usage).json()["source_files"] == 1
        schema = schema_name(uuid.UUID(ws))
        with app.state.engine.begin() as conn:
            conn.execute(text(f'UPDATE "{schema}".venue_asset SET source_bytes = NULL'))
        assert team.get(usage).json()["source_bytes"] == size
        set_limit(team, size, size * 2).raise_for_status()
        next_key = str(uuid.uuid4())
        with ThreadPoolExecutor(max_workers=2) as pool:
            retries = list(pool.map(upload, [next_key, next_key]))
        assert all(r.status_code == 201 for r in retries) and retries[0].json()["id"] == retries[1].json()["id"]
        with app.state.engine.connect() as conn:
            assert conn.scalar(text(f'SELECT source_bytes FROM "{schema}".venue_asset WHERE id=:id'), {"id":asset["id"]}) == size
        assert team.get(usage).json()["source_bytes"] == size * 2
        set_limit(team, size * 2, 0).raise_for_status()
        assert team.get("/v1/assets/" + asset["id"] + "/content").content == model
        invite = team.post("/v1/account/invitations", json={"role":"editor"}).json()
        other.post("/v1/account/invitations/accept", json={"token":invite["token"]}).raise_for_status()
        assert other.get(usage).json()["source_bytes"] == size * 2 and set_limit(other, 0, None).status_code == 403
        set_limit(team, 0, None).raise_for_status()
        assert upload(str(uuid.uuid4())).is_success


def test_service_cap_applies_with_or_without_a_team_budget(workspace_app, tmp_path):
    _, config = workspace_app
    model = public_model()
    app = create_app(Settings(database_url=config.get_main_option("sqlalchemy.url"), storage_dir=tmp_path,
                              workspace_required=True, workspace_upload_limit_bytes=len(model)))
    try:
        with TestClient(app) as team:
            ws = team.post("/v1/account/register", json={"workspace_name":"서비스 한도","email":"cap@example.test",
                                                        "password":"cap-test-only"}).json()["active"]
            path = f"/v1/account/workspaces/{ws}/upload-budget"
            assert team.put(path, json={"previous_bytes":None,"limit_bytes":len(model)+1}).status_code == 422
            team.put(path, json={"previous_bytes":None,"limit_bytes":1}).raise_for_status()
            assert team.get("/v1/workspace/storage").json()["limit_bytes"] == 1
            team.put(path, json={"previous_bytes":1,"limit_bytes":None}).raise_for_status()
            assert team.get("/v1/workspace/storage").json()["limit_bytes"] == len(model)
    finally:
        app.state.engine.dispose()


def test_pending_invites_owner_revocation_and_stale_team_tabs(workspace_app):
    app, _ = workspace_app
    credentials = {"email": "operator@example.test", "password": "test-operator-password"}
    with TestClient(app) as owner, TestClient(app) as guest:
        team = owner.post("/v1/account/register", json={
            "workspace_name": "연회장", "email": "hotel@example.test", "password": "test-manager-password",
        }).raise_for_status().json()["active"]
        original = guest.post("/v1/account/register", json={
            "workspace_name": "행사팀", **credentials,
        }).raise_for_status().json()["active"]
        invites = f"/v1/account/workspaces/{team}/invitations"
        link = owner.post("/v1/account/invitations", json={"role": "editor"}).raise_for_status().json()
        pending = owner.get(invites).raise_for_status()
        assert pending.headers["cache-control"] == "no-store" and link["token"] not in pending.text
        assert pending.json() == [{"id": link["id"], "role": "editor", "expires_at": link["expires_at"]}]
        accept = "/v1/account/invitations/accept"
        assert guest.post(accept, json={"token": link["id"]}).status_code == 404
        assert guest.delete(f"/v1/account/workspaces/{original}/invitations/{link['id']}").status_code == 404
        assert guest.get(invites).status_code == 403
        assert guest.delete(invites + "/" + link["id"]).status_code == 403
        assert owner.post(accept, json={"token": link["token"]}).status_code == 409
        assert owner.delete(invites + "/" + link["id"]).status_code == 204
        assert owner.get(invites).json() == []
        assert guest.post(accept, json={"token": link["token"]}).status_code == 404

        token = owner.post("/v1/account/invitations", json={"role": "editor"}).json()["token"]
        assert guest.post(accept, json={"token": token}).raise_for_status().json()["active"] == team
        assert guest.get(invites).status_code == 403
        bad_tab = {"X-Workspace-Id": original}
        assert guest.get("/v1/venues", headers=bad_tab).status_code == 409
        assert guest.post("/v1/examples/hotel-banquet/projects", headers=bad_tab).status_code == 409
        assert owner.get("/v1/venues").json() == []
        guest.post(f"/v1/account/workspaces/{original}/select", headers={"X-Workspace-Id": team}).raise_for_status()
        assert guest.post("/v1/account/invitations", json={}, headers={"X-Workspace-Id": team}).status_code == 409
        assert guest.get(f"/v1/account/workspaces/{original}/invitations").json() == []
        guest.post("/v1/account/logout").raise_for_status()
        assert guest.post("/v1/account/login", json=credentials).json()["active"] == original


def test_simultaneous_team_invites_use_one_membership_and_preserve_other_link(workspace_app):
    app, _ = workspace_app
    credentials = {"email": "editor@example.test", "password": "test-team-password"}
    with TestClient(app) as owner, TestClient(app) as editor:
        team = owner.post("/v1/account/register", json={
            "email": "owner@example.test", "password": "test-owner-password", "workspace_name": "행사팀",
        }).raise_for_status().json()["active"]
        editor.post("/v1/account/register", json={"workspace_name": "설계팀", **credentials}).raise_for_status()
        links = [owner.post("/v1/account/invitations", json={"role": role}).json() for role in ("viewer", "editor")]
        barrier = Barrier(2)

        def join(link):
            with TestClient(app) as device:
                device.post("/v1/account/login", json=credentials).raise_for_status()
                barrier.wait(timeout=10)
                return device.post("/v1/account/invitations/accept", json={"token": link["token"]}).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(join, links))
        assert sorted(outcomes) == [200, 409]
        pending = owner.get(f"/v1/account/workspaces/{team}/invitations").json()
        assert [i["id"] for i in pending] == [links[outcomes.index(409)]["id"]]
        assert len(owner.get(f"/v1/account/workspaces/{team}/members").json()) == 2


def test_owner_controls_team_access_for_existing_sessions(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as teammate:
        for client, label in [(owner, "venue"), (teammate, "planner")]:
            assert client.post("/v1/account/register", json={"workspace_name": label, "email": f"{label}@example.test",
                               "password": "team-membership-test"}).status_code == 201
        workspace = owner.get("/v1/account").json()["active"]
        own_workspace = teammate.get("/v1/account").json()["active"]
        path = f"/v1/account/workspaces/{workspace}/members"
        invite = owner.post("/v1/account/invitations", json={"role": "viewer"}).json()
        assert teammate.post("/v1/account/invitations/accept", json={"token": invite["token"]}).status_code == 200
        rows = owner.get(path).json()
        assert len(rows) == 2 and teammate.get(path).status_code == 403
        admin = next(m for m in rows if m["role"] == "owner")
        member = next(m for m in rows if m["role"] == "viewer")
        assert owner.delete(path + "/" + admin["id"]).status_code == 409
        assert owner.patch(path + "/" + member["id"], json={"role": "editor"}).status_code == 204
        project = teammate.post("/v1/examples/practice-gym/projects")
        assert project.status_code == 201
        layout = "/v1/layouts/" + project.json()["layout_id"]
        assert owner.patch(path + "/" + member["id"], json={"role": "viewer"}).status_code == 204
        assert teammate.post("/v1/examples/practice-gym/projects").status_code == 403
        assert teammate.get(layout).status_code == 200
        assert owner.delete(path + "/" + member["id"]).status_code == 204
        assert teammate.get(layout).status_code == 401
        signed_in = teammate.post("/v1/account/login", json={"email": "planner@example.test", "password": "team-membership-test"})
        assert signed_in.json()["active"] == own_workspace and teammate.get(layout).status_code == 404


def test_tour_stops_follow_walkable_space_and_shared_revision(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as editor, TestClient(app) as visitor:
        editor.post("/v1/account/register", json={"workspace_name": "투어", "email": "tour@example.test",
                                                  "password": "tour-revision-test"}).raise_for_status()
        project = editor.post("/v1/examples/hall-terrace/projects").json()
        path = "/v1/layouts/" + project["layout_id"]
        stops = editor.get(path).json()["layout"]["doc"]["tour"]
        ordered = list(reversed(stops))
        def edit(revision, command):
            return editor.post(path + "/commands", json={"base_revision": revision, "commands": [command]})
        assert edit(0, {"op": "set_tour", "stops": [{**stops[0], "pos": [999, 999]}]}).status_code == 422
        assert edit(0, {"op": "set_tour", "stops": ordered}).json()["revision"] == 1
        token = editor.post(path + "/shares", json={"revision": 1}).json()["token"]
        assert edit(1, {"op": "move_object", "id": "bench", "center": ordered[0]["pos"]}).status_code == 200
        result = editor.post(path + "/shares", json={"revision": 2})
        assert result.status_code == 422 and ordered[0]["label"] in result.json()["detail"]
        assert visitor.get("/v1/shared/" + token).json()["layout"]["tour"] == ordered
        assert edit(2, {"op": "set_tour", "stops": []}).json()["doc"]["tour"] == []
        assert editor.post(path + "/shares", json={"revision": 3}).status_code == 201


def test_measured_path_follows_furniture_and_doors_but_customer_keeps_issued_width(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as editor, TestClient(app) as guest:
        editor.post("/v1/account/register", json={"workspace_name": "설치팀", "email": "aisles@example.test",
                                                   "password": "aisle-revision-test"}).raise_for_status()
        project = editor.post("/v1/examples/hall-terrace/projects").json()
        path = "/v1/layouts/" + project["layout_id"]
        start = editor.get(path).json()["layout"]["revision"]
        aisle = {"id": "table-aisle", "label": "홀 중앙 통로", "points": [[5.1, 2.9], [5.1, 4.7]]}

        def measurement(report, key):
            return next(item for item in report["aisle_paths"] if item["id"] == key)

        def move_table(x):
            return {"op": "move_object", "id": "table_1", "center": [x, 3.8]}

        def apply(revision, *commands):
            response = editor.post(path + "/commands", json={"base_revision": revision, "commands": commands})
            response.raise_for_status()
            return response.json()

        recorded = apply(start, {"op": "set_aisle_path", "path": aisle}, move_table(6.2))
        narrow = measurement(recorded["report"], aisle["id"])
        assert narrow["width_m"] == 1.2 and narrow["meets_minimum"]
        issued = editor.post(path + "/shares", json={"revision": recorded["revision"]})
        issued.raise_for_status()
        widened = apply(recorded["revision"], move_table(6.5))
        assert measurement(widened["report"], aisle["id"])["width_m"] == 1.5
        closed = apply(widened["revision"], {"op": "set_door_state", "state": {"opening_id": "patio", "passable": False}})
        blocked = measurement(closed["report"], "patio_approach")
        assert blocked["status"] == "blocked" and blocked["along_m"] == pytest.approx(blocked["at"][0] - 8.1)
        assert measurement(closed["report"], aisle["id"])["width_m"] == 1.5
        historical = editor.get(path + "/revisions/" + str(recorded["revision"])).json()
        shared = guest.get("/v1/shared/" + issued.json()["token"]).json()
        assert measurement(historical["report"], aisle["id"]) == measurement(shared["report"], aisle["id"]) == narrow
        assert measurement(shared["report"], "patio_approach")["width_m"] == 3.2


def test_terrace_door_is_versioned_and_preserves_entry_and_exit_roles(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as editor, TestClient(app) as guest:
        editor.post("/v1/account/register", json={"workspace_name": "연결문", "email": "doors@example.test",
                                                   "password": "door-passage-test"}).raise_for_status()
        project = editor.post("/v1/examples/hall-terrace/projects").json()
        path = "/v1/layouts/" + project["layout_id"]

        def change(revision, opening, passable, use=None):
            return editor.post(path + "/commands", json={"base_revision": revision, "commands": [
                {"op": "set_door_state", "state": {"opening_id": opening, "passable": passable, "use": use}}]})

        assert change(0, "missing", True).status_code == 422
        closed = change(0, "patio", False).json()
        assert [p["opening_id"] for p in closed["report"]["closed_doors"]] == ["patio"]
        assert any(i["ref"] == "bench" and i["code"] == "L-05" for i in closed["report"]["issues"])
        blocked_share = editor.post(path + "/shares", json={"revision": 1})
        assert blocked_share.status_code == 422 and "정원 테라스" in blocked_share.text
        editor.post(path + "/commands", json={"base_revision": 1, "commands": [{"op": "set_tour", "stops": []}]}).raise_for_status()
        issued = editor.post(path + "/shares", json={"revision": 2}).json()
        token = issued["token"]
        reopened = change(2, "patio", None).json()
        assert reopened["doc"]["door_states"] == [] and not reopened["report"].get("closed_doors")
        archived = guest.get("/v1/shared/" + token).json()
        assert archived["walkthrough"]["closed_doors"][0]["height_m"] == 2.5
        assert archived["report"]["closed_doors"] == archived["walkthrough"]["closed_doors"]
        with app.state.engine.begin() as conn:
            conn.execute(text("UPDATE gp_shared_design SET snapshot = snapshot #- '{walkthrough,closed_doors}'"
                              " #- '{report,closed_doors}' WHERE id = :id"), {"id": uuid.UUID(issued["id"])})
        legacy = guest.get("/v1/shared/" + token).json()
        assert legacy["walkthrough"]["closed_doors"] == archived["report"]["closed_doors"] == legacy["report"]["closed_doors"]
        # A role-only override inherits the drawing's open door.
        role_only = change(3, "entrance", None, ["entry", "exit"]).json()
        assert not role_only["report"].get("closed_doors")
        assert role_only["doc"]["door_states"][0]["use"] == ["entry", "exit"]


def test_customer_decision_is_single_use_and_stays_with_issued_revision(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as editor, TestClient(app) as other, TestClient(app) as customer:
        for client, name in ((editor, "hall"), (other, "arena")):
            client.post("/v1/account/register", json={"workspace_name": name, "email": name + "@example.test",
                        "password": "design-review-testing"}).raise_for_status()
        project = editor.post("/v1/examples/hall-terrace/projects").json()
        layout = "/v1/layouts/" + project["layout_id"]
        revision = editor.get(layout).json()["layout"]["revision"]
        history = layout + f"/revisions/{revision}/reviews"

        def share(options):
            response = editor.post(layout + "/shares", json={"revision": revision, **options})
            response.raise_for_status()
            return response.json()

        approval = {"decision": "approved", "reviewer": " 연회 담당 ", "note": "  이 배치로 설치  ",
                    "submission_id": str(uuid.uuid4())}
        read_only = "/v1/shared/" + share({})["token"]
        assert customer.get(read_only).json()["allow_review"] is False
        assert customer.post(read_only + "/review", json=approval).status_code == 403
        invitation = share({"allow_review": True})
        url = "/v1/shared/" + invitation["token"]
        assert customer.get(url).json()["receipt"] is None
        assert customer.post(url + "/review", json=approval, headers={"Origin": "https://other.example.test"}).status_code == 403
        correction = {**approval, "decision": "changes_requested", "note": " ", "submission_id": str(uuid.uuid4())}
        assert customer.post(url + "/review", json=correction).status_code == 422
        assert customer.post(url + "/review", json={**approval, "note": "bad\x00text"}).status_code == 422
        correction["note"] = "테라스 입구에 30cm 여유를 주세요."
        with ThreadPoolExecutor(max_workers=2) as pool:
            replies = list(pool.map(lambda body: customer.post(url + "/review", json=body), [approval, correction]))
        assert sorted(r.status_code for r in replies) == [200, 409]
        winner = next(body for response, body in zip(replies, [approval, correction]) if response.is_success)
        receipt = customer.post(url + "/review", json=winner)
        assert receipt.status_code == 200 and set(receipt.json()) == {"decision", "submitted_at"}
        assert customer.get(url).json()["receipt"] == receipt.json()
        assert customer.get(history).status_code == 401 and other.get(history).status_code == 404
        assert other.get("/v1/design-reviews/recent").json() == []
        edit = editor.post(layout + "/commands", json={"base_revision": revision,
            "commands": [{"op": "move_object", "id": "table_1", "center": [6.5, 3.8]}]}).json()
        assert editor.get(layout + f"/revisions/{edit['revision']}/reviews").json() == []
        rows = editor.get(history).json()
        assert len(rows) == 1 and rows[0]["reviewer"] == "연회 담당" and rows[0]["revision"] == revision
        assert rows[0]["note"] == winner["note"].strip() and rows[0]["decision"] == winner["decision"]
        editor.delete(layout + "/shares/" + invitation["id"]).raise_for_status()
        assert customer.get(url).status_code == customer.post(url + "/review", json=approval).status_code == 404
        assert editor.get(history).json() == rows
        invite = editor.post("/v1/account/invitations", json={"role": "viewer"}).json()
        other.post("/v1/account/invitations/accept", json={"token": invite["token"]}).raise_for_status()
        assert other.get(history).json() == rows
        [recent] = other.get("/v1/design-reviews/recent").json()
        assert recent["layout_id"] == project["layout_id"] and recent["revision"] == revision
        assert recent["decision"] == winner["decision"] and recent["venue_name"] and recent["layout_name"]
        assert other.post(layout + "/shares", json={"revision": revision, "allow_review": True}).status_code == 403
        expired = share({"allow_review": True})
        with app.state.engine.begin() as db:
            db.execute(text("UPDATE gp_shared_design SET expires_at = CURRENT_TIMESTAMP WHERE id = :id"), {"id": expired["id"]})
        assert customer.post("/v1/shared/" + expired["token"] + "/review", json=approval).status_code == 404
        assert editor.get(history).json() == rows


def test_shared_plan_inventory_and_models_match_requested_revision(workspace_app):
    app, _ = workspace_app
    with TestClient(app) as owner, TestClient(app) as guest:
        assert owner.post("/v1/account/register", json={"email": "design@example.test", "password": "test-only-secret",
                                                        "workspace_name": "홀 설치팀"}).status_code == 201
        project = owner.post("/v1/examples/hall-terrace/projects").json()
        layout = f"/v1/layouts/{project['layout_id']}"
        context = owner.get(layout).json()
        version = f"/v1/venue-versions/{context['venue_version_id']}"
        plan = owner.get(version).json()
        door = plan["geometry"]["floors"][0]["openings"][1]
        old_width = door["width_m"]
        door["width_m"] = 1.5
        moved = owner.post(layout + "/commands", json={"base_revision": 0, "commands": [
            {"op": "move_object", "id": "bench", "center": [13, 5.8]}]})
        assert moved.json()["revision"] == 1
        assert owner.put(version + "/geometry", json={k: plan[k] for k in ("geometry", "editor", "revision")}).status_code == 200
        changed = owner.get(layout).json()
        assert changed["layout"]["revision"] == 2 and changed["glb_artifact_id"] is None
        assert owner.get(layout + "/revisions/1").json()["venue_geometry"]["floors"][0]["openings"][1]["width_m"] == old_width
        assert owner.get(layout + "/revisions/2").json()["venue_geometry"]["floors"][0]["openings"][1]["width_m"] == 1.5
        links = []
        for revision, width, x in [(0, old_width, 12.7), (1, old_width, 13), (2, 1.5, 13)]:
            issued = owner.post(layout + "/shares", json={"revision": revision})
            assert issued.status_code == 201, issued.text
            item = issued.json()
            url = "/v1/shared/" + item["token"]
            links.append((url, item["id"]))
            frozen = guest.get(url).json()
            assert frozen["floor"]["openings"][1]["width_m"] == width
            private_revision = layout + f"/revisions/{revision}"
            assert owner.get(private_revision + "/walkthrough").json()["walkthrough"] == frozen["walkthrough"]
            assert owner.get(private_revision + "/room.glb").content == guest.get(url + "/assets/room.glb").content
            assert guest.get(private_revision + "/room.glb").status_code == 401
            assert next(o for o in frozen["layout"]["objects"] if o["id"] == "bench")["footprint"]["center"][0] == x
            assert frozen["report"] == owner.get(layout + f"/revisions/{revision}").json()["report"]
            assert {p["rotationDeg"] for p in frozen["catalog"]} == {0, 90}
            assert all(guest.get(url + "/assets/" + p["glb"]).content[:4] == b"glTF" for p in frozen["catalog"])
        assert guest.get(links[0][0] + "/assets/room.glb").content != guest.get(links[2][0] + "/assets/room.glb").content
        assert owner.delete(layout + "/shares/" + links[0][1]).status_code == 204
        assert guest.get(links[0][0] + "/assets/room.glb").status_code == 404
        assert guest.get(links[2][0]).status_code == 200
