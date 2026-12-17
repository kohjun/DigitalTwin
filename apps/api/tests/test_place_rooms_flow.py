"""Exercise discovery through saved navigation using authored CAD layers and real geometry."""
import io
import uuid

import ezdxf
import pytest
from edt_api import place_reconstruction
from edt_api.place_sources import Credit, Material
from fastapi.testclient import TestClient
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union


def connected_cafe_dxf():
    drawing = ezdxf.new("R2010", units=6)
    space = drawing.modelspace()

    def rect(layer, x, y, w, h):
        space.add_lwpolyline([(x, y), (x+w, y), (x+w, y+h), (x, y+h)], close=True,
                             dxfattribs={"layer": layer})

    rect("ROOM", 0, 0, 6, 6)
    rect("ROOM", 6, 0, 4, 4)
    space.add_line((1.4, 0), (2.6, 0), dxfattribs={"layer": "DOOR"})
    space.add_line((6, 1.4), (6, 2.6), dxfattribs={"layer": "DOOR"})
    rect("COLUMN", 4, 4, .4, .4)
    rect("PARTITION", 7, 3, 2, .12)
    rect("TABLE", 1.2, 4, 1.6, .8)
    rect("CHAIR", 8, .6, .5, .5)
    stream = io.StringIO()
    drawing.write(stream)
    return stream.getvalue().encode()


def test_connected_cafe_preserves_structure_coverage_and_walkway_after_save(workspace_app, monkeypatch):
    app, _ = workspace_app
    drawing = Material(Credit(kind="plan", title="연결 카페", author="QA", license="자체 작성"),
                       connected_cafe_dxf(), ".dxf")
    monkeypatch.setattr(place_reconstruction, "discover", lambda _: place_reconstruction.Discovery([drawing]))
    with TestClient(app) as client:
        draft = {"name": "연결 카페", "category": "cafe", "width_m": 12, "depth_m": 9}
        result = client.post("/v1/places/reconstruct", json=draft).raise_for_status().json()
        floor, evidence = result["floor"], result["evidence"]
        assert evidence["status"] == "applied" and evidence["scaled"] and evidence["observed"] == 2
        mapped = evidence["coverage"]
        assert mapped["shape"] == "l" and mapped["rooms"] == 2
        assert mapped["connections"] == mapped["columns"] == mapped["partitions"] == 1
        assert mapped["method"] == "plan" and mapped["visible_percent"] == 0
        unseen = unary_union([Polygon(ring) for ring in mapped["unseen"]])
        assert unseen.area == pytest.approx(52 - .4*.4 - 2*.12)
        assert not unseen.covers(Point(8, 5))  # L-shaped notch
        first, second = floor["spaces"]
        entry, door = floor["openings"]
        assert entry["connects_to"] == "outside" and door["passable"]
        assert door["space_id"] == first["id"] and door["connects_to"] == second["id"]
        assert floor["fixed_objects"][0]["kind"] == "partition" and len(floor["columns"]) == 1

        sketch = {"place": result["place"], "reconstruction_id": result["reconstruction_id"]}
        assert client.post("/v1/places/preview", json={**sketch, "measured_width_m": 10}).status_code == 422
        assert client.post("/v1/places/preview", json=sketch).raise_for_status().json()["floor"] == floor
        client.post("/v1/account/register", json={
            "workspace_name": "연결 검수", "email": "connected@example.test", "password": "media-local-test-456",
        }).raise_for_status()
        saved = client.post("/v1/studio/place-projects", json={
            **sketch, "request_id": str(uuid.uuid4()),
        }).raise_for_status().json()
        path = "/v1/layouts/" + saved["layout_id"]
        reopened = client.get(path).raise_for_status().json()
        assert reopened["venue_geometry"]["floors"][0] == floor
        assert reopened["layout"]["doc"] == result["doc"] and reopened["place_evidence"] == evidence
        walk = client.get(path + "/revisions/0/walkthrough").raise_for_status().json()["walkthrough"]
        traversable = unary_union([Polygon(p["outer"], p["holes"]) for p in walk["polygons"]])
        assert walk["spawn"] is not None and traversable.covers(Point(walk["spawn"]["pos"]))
        assert traversable.covers(LineString([(2, 1), (2, 2), (8, 2)]))
        for blocked in [(6, 3.2), (4.2, 4.2), (8, 3.06), (8, 5)]:
            assert not traversable.covers(Point(blocked))
