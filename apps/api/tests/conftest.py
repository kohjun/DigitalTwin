"""PostgreSQL workspace fixture shared by tenant-level API integration tests."""

import json

import pytest
from edt_api.design_examples import public_model
from edt_api.main import create_app
from edt_api.settings import Settings


@pytest.fixture
def workspace_app(tmp_path, workspace_database):
    url, config = workspace_database
    catalog_dir = tmp_path / "catalog"
    catalog_dir.mkdir()
    (catalog_dir / "furniture.glb").write_bytes(public_model())
    (catalog_dir / "catalog.json").write_text(json.dumps({"entries": [
        {"id": "chair", "presets": ["chair_wood"], "glb": "furniture.glb", "rotationDeg": 0},
        {"id": "bench", "presets": ["terrace_bench"], "glb": "furniture.glb", "rotationDeg": 90},
        {"id": "linen", "presets": ["banquet_round"], "glb": "furniture.glb", "washTint": "#efe5d3"},
    ]}), encoding="utf-8")
    app = create_app(Settings(database_url=url, storage_dir=tmp_path, workspace_required=True, prop_catalog_dir=catalog_dir))
    try:
        yield app, config
    finally:
        app.state.engine.dispose()
