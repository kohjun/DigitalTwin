"""Cloud bootstrap contracts. Does not need Docker or a live DB."""

import json
from pathlib import Path
from unittest.mock import Mock

import pytest
from sqlalchemy.engine import make_url

from scripts import cloud_dev as dev


def test_preview_waits_for_api_and_aborts_if_it_exits(monkeypatch):
    api = Mock()
    api.poll.return_value = None
    connection = Mock()
    connection.request.side_effect = [ConnectionRefusedError(), None, None]
    connection.getresponse.side_effect = [Mock(status=503), Mock(status=200)]
    client = Mock(return_value=connection)
    monkeypatch.setattr(dev, "HTTPConnection", client)
    monkeypatch.setattr(dev.time, "sleep", lambda _: None)
    dev.wait_for_api(api)
    assert client.call_count == connection.close.call_count == 3
    client.assert_called_with("127.0.0.1", 4320, timeout=2)
    connection.request.assert_called_with("GET", "/v1/health")
    api.poll.return_value = 1
    with pytest.raises(RuntimeError, match="API"):
        dev.wait_for_api(api)


def catalog(tmp_path):
    props = tmp_path / "props"
    props.mkdir()
    (props / "catalog.json").write_text(json.dumps({"entries": [
        {"id": "lamp", "glb": "lamp.glb"}, {"id": "chair", "glb": "chair.glb"},
    ]}))
    return props


def test_development_does_not_reuse_live_database_or_credentials(tmp_path):
    env = dev.dev_env({
        "PATH": "bin", "EDT_DATABASE_URL": "external", "EDT_TEST_ADMIN_URL": "external",
        "EDT_STORAGE_DIR": "/live", "EDT_DATABASE_PASSWORD_FILE": "external",
        "EDT_PRIVATE_BETA": "1", "EDT_BILLING_MODE": "live", "PGPASSWORD": "secret",
        "NEXT_PUBLIC_API_URL": "external", "EDT_API_URL": "external",
        "CODESPACE_NAME": "pine-abc", "GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN": "app.github.dev",
    }, "/tmp/test-cloud", tmp_path / "state", catalog(tmp_path))
    assert "secret" not in env.values() and "external" not in env.values()
    assert "EDT_BILLING_MODE" not in env and "EDT_PRIVATE_BETA" not in env
    assert env["EDT_WEB_ORIGINS"].split(",")[0] == "https://pine-abc-4310.app.github.dev"
    assert env["EDT_CLOUD_DEV_HOST"] == "pine-abc-4310.app.github.dev"
    assert Path(env["EDT_STORAGE_DIR"]).is_relative_to(tmp_path)
    for var, expected in (("EDT_DATABASE_URL", "studio_dev"), ("EDT_TEST_ADMIN_URL", "postgres")):
        url = make_url(env[var])
        assert url.database == expected and url.host is None and url.query["host"] == "/tmp/test-cloud"


def test_fallback_resumes_catalog_after_restoring_private_assets(tmp_path):
    props = catalog(tmp_path)
    original = (props / "catalog.json").read_bytes()
    state = tmp_path / "state"
    active, missing = dev.available_props(props, state)
    assert missing == "lamp,chair"
    assert json.loads((active / "catalog.json").read_text())["entries"] == []
    (props / "lamp.glb").write_bytes(b"model")
    active, missing = dev.available_props(props, state)
    assert missing == "chair"
    assert json.loads((active / "catalog.json").read_text())["entries"] == [{"id": "lamp", "glb": "lamp.glb"}]
    assert (active / "lamp.glb").read_bytes() == b"model"
    (props / "chair.glb").write_bytes(b"model")
    assert dev.available_props(props, state) == (props, "")
    assert (props / "catalog.json").read_bytes() == original


@pytest.mark.parametrize("bad", ["../secret.glb", "/live.glb", "https://example.org/a.glb"])
def test_dev_assets_stay_in_catalog(tmp_path, bad):
    props = catalog(tmp_path)
    (props / "catalog.json").write_text(json.dumps({"entries": [{"id": "lamp", "glb": bad}]}))
    with pytest.raises(ValueError):
        dev.available_props(props, tmp_path / "state")


def test_origin_validation_and_private_forwarding():
    assert dev.preview_host({}) == ""
    for bad in ["*.dev", "project.com,extra.example", "project.example/other", "example.org:4320"]:
        with pytest.raises(ValueError):
            dev.preview_host({"CODESPACE_NAME": "space", "GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN": bad})
    config = json.loads((dev.ROOT / ".devcontainer/devcontainer.json").read_text())
    assert config["forwardPorts"] == [4310] and config["otherPortsAttributes"]["onAutoForward"] == "ignore"
    assert config["postCreateCommand"] == ["bash", "scripts/cloud-dev.sh", "setup"]
