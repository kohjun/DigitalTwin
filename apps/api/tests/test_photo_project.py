"""Freeform reconstruction must survive project creation, mesh generation and walking."""

import io
import uuid

import pytest
import trimesh
from edt_domain.geometry import door_frame
from edt_domain.schema import Floor
from fastapi.testclient import TestClient
from shapely.geometry import Point, Polygon

URL = "/v1/studio/projects"
RING = [[0, 0], [7, 0], [7, 3], [3, 3], [2.5, 6], [0, 6]]
DOOR = {"kind": "door", "edge_index": 0, "offset_m": .7, "width_m": .9, "height_m": 2.1, "sill_m": 0}
WINDOW = {"kind": "window", "edge_index": 2, "offset_m": 1, "width_m": 1.5, "height_m": 1.2, "sill_m": .8}


def test_freeform_photo_project(workspace_app):
    app, _ = workspace_app
    spec = {"request_id": str(uuid.uuid4()), "name": "안쪽으로 꺾인 벽", "environment": "indoor", "venue_type": "other",
            "width_m": 7, "depth_m": 6, "ceiling_m": 2.8, "boundary_m": RING, "openings": [DOOR, WINDOW]}
    with TestClient(app) as team:
        team.post("/v1/account/register", json={"workspace_name": "사진 복원", "email": "capture@example.test",
                                                "password": "reconstruction-project-test"}).raise_for_status()
        for invalid in (
            {"boundary_m": RING[::-1]}, {"boundary_m": RING + [RING[0]]},
            {"boundary_m": [[0, 0], [7, 6], [7, 0], [0, 6]]}, {"boundary_m": None},
            {"boundary_m": [[0, 0], [.01, 0], *RING[1:]]}, {"width_m": 6},
            {"boundary_m": [[x + 1, y] for x, y in RING], "width_m": 8},
            {"environment": "outdoor", "ceiling_m": None}, {"openings": [WINDOW, WINDOW]},
            *({"openings": [{**DOOR, **params}]} for params in (
                {"edge_index": 6}, {"edge_index": -1}, {"offset_m": 6.2}, {"width_m": 0},
                {"sill_m": .8}, {"passable": True}, {"height_m": 3}, {"offset_m": "1"})),
            {"openings": [{**WINDOW, "sill_m": 2}]},
        ):
            assert team.post(URL, json={**spec, **invalid}).status_code == 422, invalid
        assert team.get(URL).json() == []
        ids = team.post(URL, json=spec).raise_for_status().json()
        assert team.post(URL, json=spec).raise_for_status().json() == ids
        assert team.post(URL, json={**spec, "openings": []}).status_code == 409
        project, = team.get(URL).json()
        assert project["declared_area_m2"] == pytest.approx(Polygon(RING).area)
        version = team.get("/v1/venue-versions/" + ids["venue_version_id"]).raise_for_status().json()
        floor = Floor.model_validate(version["geometry"]["floors"][0])
        space, = floor.spaces
        assert space.boundary == list(map(tuple, RING))
        assert space.ceiling_m == space.clear_height_m == 2.8
        door, window = floor.openings
        assert door.passable and door.connects_to == "outside" and not door.roles
        assert not window.passable and window.sill_m == .8
        frame = door_frame(space.boundary, window)
        assert frame.start == (6, 3) and frame.end == (4.5, 3)
        base = "/v1/layouts/" + ids["layout_id"] + "/revisions/0"
        walk = team.get(base + "/walkthrough").raise_for_status().json()["walkthrough"]
        assert Polygon(RING).covers(Point(walk["spawn"]["pos"]))
        assert not any(Polygon(p["outer"], p["holes"]).contains(Point(5, 5)) for p in walk["polygons"])
        model = team.get(base + "/room.glb").raise_for_status()
        meshes = trimesh.load(io.BytesIO(model.content), file_type="glb").geometry
        assert meshes["floor"].volume == pytest.approx(Polygon(RING).area * .05)
        assert meshes["walls"].bounds[:, 1] == pytest.approx([0, 2.8])
