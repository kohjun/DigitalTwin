"""공간 등록 API 시험. 로컬 PostgreSQL(infra/docker-compose.yml)의 별도 시험 DB를 사용합니다."""

import ctypes
import io
import itertools
import json
from pathlib import Path

import ezdxf
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_raw
import pytest
from edt_api.main import create_app
from edt_api.settings import Settings
from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).parents[3]
SAMPLE = json.loads((ROOT / "fixtures" / "venues" / "sample_hall" / "venue.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def client(database_url, tmp_path_factory):
    app = create_app(Settings(database_url=database_url, storage_dir=tmp_path_factory.mktemp("storage")))
    with TestClient(app) as test_client:
        yield test_client
    app.state.engine.dispose()


def new_venue(client, name="시험 홀"):
    response = client.post("/v1/venues", json={"name": name, "venue_type": "hall"})
    assert response.status_code == 201
    return response.json()


def ready_version(client):
    """샘플 구조를 저장하고 Standard 조건을 채운 초안을 돌려줍니다."""
    venue = new_venue(client)
    version_id = venue["versions"][0]["id"]
    saved = client.put(
        f"/v1/venue-versions/{version_id}/geometry",
        json={"revision": 0, "geometry": SAMPLE, "editor": {"confirmations": {"fixtures_reviewed": True}}},
    )
    assert saved.status_code == 200, saved.text
    measured = {
        "space/sp_hall/edge/0": 20.0,
        "space/sp_hall/edge/1": 15.0,
        "space/sp_hall/ceiling": 5.0,
        "space/sp_lobby/ceiling": 2.7,
        "opening/op_street/width": 2.0,
        "opening/op_main/width": 2.0,
        "opening/op_exit_e/width": 2.0,
        "span/1,6,1,9": 3.0,
    }
    body = {"measurements": [{"target_ref": k, "measured_m": v} for k, v in measured.items()]}
    response = client.put(f"/v1/venue-versions/{version_id}/measurements", json=body)
    assert response.status_code == 200, response.text
    return venue, response.json()


def test_new_venue_starts_with_an_empty_draft(client):
    venue = new_venue(client)
    assert [(v["number"], v["status"]) for v in venue["versions"]] == [(1, "draft")]
    version = client.get(f"/v1/venue-versions/{venue['versions'][0]['id']}").json()
    assert version["report"]["compiled_ok"] is False
    assert version["report"]["quality"]["tier"] is None


def test_measurements_produce_standard_tier(client):
    _, version = ready_version(client)
    assert version["report"]["compiled_ok"] is True
    assert version["report"]["quality"]["tier"] == "standard"


def test_stale_revision_is_rejected(client):
    venue = new_venue(client)
    version_id = venue["versions"][0]["id"]
    body = {"revision": 0, "geometry": SAMPLE, "editor": {}}
    assert client.put(f"/v1/venue-versions/{version_id}/geometry", json=body).status_code == 200
    assert client.put(f"/v1/venue-versions/{version_id}/geometry", json=body).status_code == 409


def test_invalid_geometry_is_rejected(client):
    venue = new_venue(client)
    body = {"revision": 0, "geometry": {**SAMPLE, "units": "cm"}, "editor": {}}
    assert client.put(f"/v1/venue-versions/{venue['versions'][0]['id']}/geometry", json=body).status_code == 422


def test_approval_requires_a_current_3d_model(client):
    _, version = ready_version(client)
    url = f"/v1/venue-versions/{version['id']}"
    floor_id = version["floors"][0]["id"]
    assert version["unbuilt_floor_ids"] == [floor_id]
    assert client.post(url + "/approve").status_code == 422
    assert client.post(url + "/compile").json()["unbuilt_floor_ids"] == []
    assert client.get(url).json()["unbuilt_floor_ids"] == []
    geometry = version["geometry"]
    geometry["floors"][0]["spaces"][0]["ceiling_m"] += 0.3
    updated = client.put(url + "/geometry", json={
        "revision": version["revision"], "geometry": geometry, "editor": version["editor"]
    })
    assert updated.status_code == 200, updated.text
    assert updated.json()["unbuilt_floor_ids"] == [floor_id]
    assert client.post(url + "/approve").status_code == 422


def test_compile_returns_a_downloadable_glb_and_is_cached(client):
    _, version = ready_version(client)
    first = client.post(f"/v1/venue-versions/{version['id']}/compile").json()
    second = client.post(f"/v1/venue-versions/{version['id']}/compile").json()
    assert first["artifacts"][0]["id"] == second["artifacts"][0]["id"]
    assert first["walkable_area_m2"] > 250
    glb = client.get(f"/v1/artifacts/{first['artifacts'][0]['id']}/content")
    assert glb.status_code == 200
    assert glb.content[:4] == b"glTF"


def test_model_readiness_identifies_the_unbuilt_floor(client):
    _, version = ready_version(client)
    url = f"/v1/venue-versions/{version['id']}"
    ground = version["floors"][0]["id"]
    added = client.post(url + "/floors", json={"revision": version["revision"], "name": "2층", "elevation_m": 3.6})
    added.raise_for_status()
    upper = added.json()["geometry"]["floors"][0]["id"]
    assert set(added.json()["unbuilt_floor_ids"]) == {ground, upper}
    result = client.post(url + "/compile", params={"floor_id": ground})
    result.raise_for_status()
    assert result.json()["unbuilt_floor_ids"] == [upper]
    assert client.get(url, params={"floor_id": upper}).json()["unbuilt_floor_ids"] == [upper]


def test_approved_version_is_immutable_and_new_version_supersedes(client):
    venue, version = ready_version(client)
    client.post(f"/v1/venue-versions/{version['id']}/compile")
    approved = client.post(f"/v1/venue-versions/{version['id']}/approve")
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "approved"
    assert approved.json()["fidelity_tier"] == "standard"

    locked = client.put(
        f"/v1/venue-versions/{version['id']}/geometry", json={"revision": version["revision"], "geometry": SAMPLE, "editor": {}}
    )
    assert locked.status_code == 409

    second = client.post(f"/v1/venues/{venue['id']}/versions", json={"parent_version_id": version["id"]}).json()
    assert (second["number"], second["status"], second["report"]["quality"]["tier"]) == (2, "draft", "standard")
    assert client.post(f"/v1/venues/{venue['id']}/versions", json={"parent_version_id": version["id"]}).status_code == 409

    client.post(f"/v1/venue-versions/{second['id']}/compile")
    assert client.post(f"/v1/venue-versions/{second['id']}/approve").status_code == 200
    brief = client.get(f"/v1/venues/{venue['id']}").json()["versions"]
    assert [v["status"] for v in brief] == ["superseded", "approved"]


def test_image_plan_upload_reports_size_and_serves_content(client):
    venue = new_venue(client)
    buffer = io.BytesIO()
    Image.new("RGB", (640, 480), "white").save(buffer, format="PNG")
    response = client.post(
        f"/v1/venues/{venue['id']}/assets",
        data={"kind": "floor_plan"},
        files={"file": ("plan.png", buffer.getvalue(), "image/png")},
    )
    assert response.status_code == 201, response.text
    asset = response.json()
    assert asset["meta"]["image_size"] == [640, 480]
    assert client.get(f"/v1/assets/{asset['id']}/content").headers["content-type"] == "image/png"


def test_file_type_is_decided_by_content_not_name(client):
    venue = new_venue(client)
    response = client.post(
        f"/v1/venues/{venue['id']}/assets",
        data={"kind": "floor_plan"},
        files={"file": ("plan.png", b"this is not an image at all", "image/png")},
    )
    assert response.status_code == 415


def test_pdf_plan_is_rendered_to_an_image(client):
    venue = new_venue(client)
    buffer = io.BytesIO()
    Image.new("RGB", (200, 100), "white").save(buffer, format="PDF")
    asset = client.post(
        f"/v1/venues/{venue['id']}/assets",
        data={"kind": "floor_plan"},
        files={"file": ("plan.pdf", buffer.getvalue(), "application/pdf")},
    ).json()
    assert asset["meta"]["image_size"][0] > 100
    content = client.get(f"/v1/assets/{asset['id']}/content")
    assert content.content[:4] == b"\x89PNG"


def vector_pdf(scale_text: str | None = "SCALE 1:200", strokes: int = 60) -> bytes:
    """CAD에서 내보낸 것 같은 벡터 PDF: 1:200 축척의 20m x 15m 외곽선 + 선 여러 개 + 축척 글자."""
    document = pdfium.PdfDocument.new()
    page = document.new_page(1190, 842)

    def path(points, close=True):
        obj = pdfium_raw.FPDFPageObj_CreateNewPath(*points[0])
        for point in points[1:]:
            pdfium_raw.FPDFPath_LineTo(obj, *point)
        if close:
            pdfium_raw.FPDFPath_Close(obj)
        pdfium_raw.FPDFPath_SetDrawMode(obj, pdfium_raw.FPDF_FILLMODE_NONE, True)
        pdfium_raw.FPDFPage_InsertObject(page.raw, obj)

    mm = 72 / 25.4
    path([(100, 100), (100 + 100 * mm, 100), (100 + 100 * mm, 100 + 75 * mm), (100, 100 + 75 * mm)])
    for i in range(strokes):
        path([(105 + i, 105), (105 + i, 120)], close=False)
    if scale_text:
        label = pdfium_raw.FPDFPageObj_NewTextObj(document.raw, b"Helvetica", 12.0)
        encoded = (scale_text + "\x00").encode("utf-16-le")
        pdfium_raw.FPDFText_SetText(label, ctypes.cast(ctypes.c_char_p(encoded), ctypes.POINTER(ctypes.c_ushort)))
        pdfium_raw.FPDFPageObj_Transform(label, 1, 0, 0, 1, 900, 60)
        pdfium_raw.FPDFPage_InsertObject(page.raw, label)
    page.gen_content()
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def upload(client, venue, name, data, mime):
    response = client.post(f"/v1/venues/{venue['id']}/assets", data={"kind": "floor_plan"}, files={"file": (name, data, mime)})
    assert response.status_code == 201, response.text
    return response.json()


def png(size):
    buffer = io.BytesIO()
    Image.new("RGB", size, "white").save(buffer, format="PNG")
    return buffer.getvalue()


def test_vector_pdf_gets_scale_and_room_outlines(client):
    venue = new_venue(client)
    asset = upload(client, venue, "plan.pdf", vector_pdf(), "application/pdf")
    meta = asset["meta"]
    assert (meta["pdf_kind"], meta["scale_denominator"], meta["warnings"]) == ("vector", 200, [])
    # 300dpi 렌더링: 1px = 200 x 25.4mm / 300
    assert meta["m_per_px"] == pytest.approx(200 * 0.0254 / 300)
    outline = client.get(f"/v1/assets/{asset['id']}/dxf").json()
    (room,) = outline["polygons"]
    xs, ys = [p[0] for p in room], [p[1] for p in room]
    assert (max(xs) - min(xs), max(ys) - min(ys)) == (pytest.approx(20.0, abs=0.01), pytest.approx(15.0, abs=0.01))


def test_vector_pdf_without_scale_asks_for_calibration(client):
    venue = new_venue(client)
    asset = upload(client, venue, "plan.pdf", vector_pdf(scale_text=None), "application/pdf")
    assert asset["meta"]["pdf_kind"] == "vector"
    assert [w["code"] for w in asset["meta"]["warnings"]] == ["NO_SCALE"]
    assert client.get(f"/v1/assets/{asset['id']}/dxf").status_code == 404


def test_scanned_pdf_is_treated_as_an_image_and_judged_by_scan_resolution(client):
    venue = new_venue(client)
    sharp, blurry = io.BytesIO(), io.BytesIO()
    Image.new("RGB", (3000, 2000), "white").save(sharp, format="PDF")
    Image.new("RGB", (800, 600), "white").save(blurry, format="PDF")
    sharp_meta = upload(client, venue, "scan.pdf", sharp.getvalue(), "application/pdf")["meta"]
    blurry_meta = upload(client, venue, "scan.pdf", blurry.getvalue(), "application/pdf")["meta"]
    assert sharp_meta["pdf_kind"] == blurry_meta["pdf_kind"] == "raster"
    assert sharp_meta["source_px"] == [3000, 2000]
    assert [w["code"] for w in sharp_meta["warnings"]] == ["SCAN_PDF"]
    assert [w["code"] for w in blurry_meta["warnings"]] == ["SCAN_PDF", "LOW_RES"]


def test_low_resolution_image_is_accepted_with_a_warning(client):
    venue = new_venue(client)
    small = upload(client, venue, "plan.png", png((640, 480)), "image/png")["meta"]
    large = upload(client, venue, "plan.png", png((2400, 1600)), "image/png")["meta"]
    assert [w["code"] for w in small["warnings"]] == ["LOW_RES"]
    assert large["warnings"] == []


def test_dxf_upload_extracts_rooms_in_metres(client, tmp_path):
    document = ezdxf.new(units=4)  # 밀리미터
    modelspace = document.modelspace()
    modelspace.add_lwpolyline([(1000, 1000), (21000, 1000), (21000, 16000), (1000, 16000)], close=True)
    modelspace.add_line((1000, 1000), (21000, 16000))
    path = tmp_path / "plan.dxf"
    document.saveas(path)

    venue = new_venue(client)
    asset = client.post(
        f"/v1/venues/{venue['id']}/assets",
        data={"kind": "floor_plan"},
        files={"file": ("plan.dxf", path.read_bytes(), "application/dxf")},
    ).json()
    preview = client.get(f"/v1/assets/{asset['id']}/dxf").json()
    assert preview["unit_to_m"] == 0.001
    assert preview["polygons"] == [[[0.0, 0.0], [20.0, 0.0], [20.0, 15.0], [0.0, 15.0]]]
    assert preview["lines"] == [[0.0, 0.0, 20.0, 15.0]]


@pytest.mark.parametrize(("code", "factor"), [(1, 0.0254), (2, 0.3048), (4, .001), (5, .01), (6, 1)])
def test_source_dxf_matches_known_world_points_for_declared_units(tmp_path, code, factor):
    from edt_api.design_examples import hotel_banquet
    from edt_api.floorplan import parse_dxf
    from edt_api.installation_dxf import installation_dxf
    from edt_domain.layout_report import validate_layout
    from edt_domain.schema import DxfReference
    from edt_domain.walkthrough import geometry_digest

    x, y = 11000.5, -3005.25
    imported = ezdxf.new(units=code)
    imported.modelspace().add_lwpolyline([(x,y), (x+9/factor,y), (x+9/factor,y+8/factor), (x,y+8/factor)], close=True)
    path = tmp_path / "base.dxf"
    imported.saveas(path)
    ref = DxfReference.model_validate(parse_dxf(str(path))["cad_reference"])
    geometry, layout = hotel_banquet()
    floor = geometry.floors[0].model_copy(update={"cad_reference": ref})
    assert geometry_digest(geometry) == geometry_digest(geometry.model_copy(update={"floors": [floor]}))
    data = installation_dxf(floor, layout, validate_layout(geometry, layout, require_portals=False), "호텔", 0, source_coordinates=True)
    result = ezdxf.read(io.StringIO(data.body.decode()))
    assert result.units == code
    ring = result.modelspace().query('LWPOLYLINE[layer=="INDOOR"]').first
    assert ring.get_points("xy")[0] == pytest.approx((x,y))
    assert ring.get_points("xy")[2] == pytest.approx((x+9/factor,y+8/factor))
    circle = result.modelspace().query('CIRCLE[layer=="FURNITURE"]').first
    assert tuple(circle.dxf.center)[:2] == pytest.approx((x+2.45/factor, y+4.8/factor))
    assert circle.dxf.radius == pytest.approx(.9/factor)


def hall_dxf(path):
    """CAD 관례를 흉내 낸 전시홀: mm 단위, 이중선 외벽(300), 창고 칸막이(150), 문 블록 3개, 기둥, 치수, 실 이름."""
    from shapely.geometry import box
    from shapely.ops import unary_union

    document = ezdxf.new("R2018", setup=True)
    document.header["$INSUNITS"] = 4
    modelspace = document.modelspace()
    gaps = [box(18800, -10, 21200, 310), box(39690, 14100, 40010, 15900), box(6290, 25000, 6460, 25900)]
    walls = (
        box(0, 0, 40000, 30000)
        .difference(box(300, 300, 39700, 29700))
        .union(unary_union([box(300, 23850, 6450, 24000), box(6300, 23850, 6450, 29700)]))
        .difference(unary_union(gaps))
    )
    for polygon in getattr(walls, "geoms", [walls]):
        for ring in [polygon.exterior, *polygon.interiors]:
            points = list(ring.coords)
            for a, b in itertools.pairwise(points):
                modelspace.add_line(a, b, dxfattribs={"layer": "A-WALL"})
    door = document.blocks.new("DOOR")
    door.add_line((0, 0), (0, 1000))
    door.add_arc((0, 0), 1000, 0, 90)
    for start, width, rotation in (((18800, 150), 2400, 0), ((39850, 14100), 1800, 90), ((6375, 25900), 900, 270)):
        modelspace.add_blockref("DOOR", start, dxfattribs={"layer": "A-DOOR", "xscale": width / 1000, "yscale": width / 1000, "rotation": rotation})
    for x in (16000, 24000):
        modelspace.add_lwpolyline([(x - 300, 9700), (x + 300, 9700), (x + 300, 10300), (x - 300, 10300)], close=True, dxfattribs={"layer": "COLUMN"})
    for base, p1, p2, angle, shown in (
        ((0, -2000), (0, 0), (40000, 0), 0, "<>"),
        ((42000, 0), (40000, 0), (40000, 30000), 90, "<>"),
        ((0, -1000), (8000, 0), (16000, 0), 0, "7500"),  # 덮어쓴 치수(실제 8000)
    ):
        modelspace.add_linear_dim(base=base, p1=p1, p2=p2, angle=angle, text=shown, dxfattribs={"layer": "DIM"}).render()
    for label, position, height in (("전시홀 A", (20000, 14000), 1000), ("창고", (3300, 26800), 500), ("주출입구", (20000, -800), 400), ("비상구", (41000, 15000), 400)):
        modelspace.add_text(label, height=height, dxfattribs={"layer": "TEXT"}).set_placement(position, align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)
    modelspace.add_lwpolyline([(10000, 5000), (11800, 5000), (11800, 5800), (10000, 5800)], close=True, dxfattribs={"layer": "FURN"})
    document.saveas(path)


def test_public_sample_returns_to_its_original_door_and_column(client):
    sample = client.get("/v1/examples/plans/hall-cm.dxf")
    sample.raise_for_status()
    venue = new_venue(client)
    asset = upload(client, venue, "hall-cm.dxf", sample.content, "application/dxf")
    path = "/v1/venue-versions/" + venue["versions"][0]["id"]
    imported = client.post(path + "/import-draft", json={"asset_id": asset["id"], "revision": 0}).json()
    floor = imported["geometry"]["floors"][0]
    assert floor["cad_reference"] == {"unit_code": 5, "origin": [3250, -812]}
    assert len(floor["columns"]) == 1 and floor["openings"][0]["width_m"] == 1.6
    layout = client.post(path + "/studio").json()["layout_id"]
    response = client.get(f"/v1/layouts/{layout}/revisions/0/installation.dxf?coordinates=source")
    response.raise_for_status()
    result = ezdxf.read(io.StringIO(response.content.decode())).modelspace()
    original = ezdxf.read(io.StringIO(sample.content.decode())).modelspace()
    door = result.query('LINE[layer=="DOOR-OPEN"]').first
    base = original.query("INSERT").first.dxf.insert
    assert {tuple(door.dxf.start)[:2], tuple(door.dxf.end)[:2]} == {(base.x, base.y), (base.x + 160, base.y)}
    column = result.query('LWPOLYLINE[layer=="FIXED"]').first
    assert set(column.get_points("xy")) == set(original.query('LWPOLYLINE[layer=="COLUMN"]').first.get_points("xy"))


def test_dxf_upload_builds_a_venue_draft_that_can_be_imported(client, tmp_path):
    hall_dxf(tmp_path / "hall.dxf")
    venue = new_venue(client)
    asset = upload(client, venue, "hall.dxf", (tmp_path / "hall.dxf").read_bytes(), "application/dxf")
    summary = asset["meta"]["draft_summary"]
    assert (summary["spaces"], summary["doors"], summary["columns"], summary["doors_unmatched"]) == (2, 3, 2, 0)
    assert summary["overridden_dimensions"] == [{"shown_m": 7.5, "actual_m": 8.0}]

    version = client.get(f"/v1/venue-versions/{venue['versions'][0]['id']}").json()
    imported = client.post(f"/v1/venue-versions/{version['id']}/import-draft", json={"asset_id": asset["id"], "revision": version["revision"]})
    assert imported.status_code == 200, imported.text
    result = imported.json()
    assert result["geometry"]["floors"][0]["cad_reference"] == {"origin": [0, 0], "unit_code": 4}
    assert result["editor"]["underlay"]["asset_id"] == asset["id"]
    floor = result["geometry"]["floors"][0]
    assert [s["name"] for s in floor["spaces"]] == ["전시홀 A", "창고"]
    roles = {o["width_m"]: (o["connects_to"], o["roles"]) for o in floor["openings"]}
    assert roles[2.4] == ("outside", ["main_entrance", "entrance", "exit"])
    assert roles[1.8] == ("outside", ["exit", "emergency_exit"])
    assert roles[0.9][0] == "sp_2"
    # 바깥 전체 치수 40m·30m로 가로·세로 실측이 인정되고, 덮어쓴 치수는 잔차 초과로 드러납니다.
    assert result["report"]["quality"]["tier"] == "basic"
    assert [i["code"] for i in result["report"]["issues"]] == ["G-04"]


def test_draft_from_another_venue_is_rejected(client, tmp_path):
    hall_dxf(tmp_path / "hall.dxf")
    owner, other = new_venue(client), new_venue(client)
    asset = upload(client, owner, "hall.dxf", (tmp_path / "hall.dxf").read_bytes(), "application/dxf")
    version = client.get(f"/v1/venue-versions/{other['versions'][0]['id']}").json()
    response = client.post(f"/v1/venue-versions/{version['id']}/import-draft", json={"asset_id": asset["id"], "revision": version["revision"]})
    assert response.status_code == 422


def test_broken_dxf_is_a_client_error_not_a_crash(client):
    venue = new_venue(client)
    response = client.post(
        f"/v1/venues/{venue['id']}/assets",
        data={"kind": "floor_plan"},
        files={"file": ("plan.dxf", b"0\nSECTION\n2\nHEADER\ngarbage", "application/dxf")},
    )
    assert response.status_code == 422
