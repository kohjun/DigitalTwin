"""Compose inventory and capture failure cases, using only simulated Docker replies."""

import json
import subprocess
from unittest.mock import Mock

import pytest

from tools import cloud_docker as docker

PROJECT = "groundplan-rehearsal"
DATABASE = PROJECT + "_database"
FILES = PROJECT + "_files"
READER = "b" * 64


@pytest.fixture(autouse=True)
def no_engine(monkeypatch):
    monkeypatch.delenv("DOCKER_CONTEXT", raising=False)
    monkeypatch.setenv("DOCKER_HOST", "unix:///mock.sock")
    monkeypatch.setattr(subprocess, "run", Mock(side_effect=AssertionError("Unexpected process")))


def _inventory(monkeypatch, volumes, *, owner=PROJECT, ids="", mounts=()):
    def reply(*args):
        if args[:2] == ("context", "inspect"):
            return "unix:///mock.sock"
        if args[:2] == ("volume", "ls"):
            return "\n".join(volumes)
        if args[:2] == ("volume", "inspect"):
            assert args[-1] in volumes
            return json.dumps({"com.docker.compose.project": owner})
        if args[0] == "ps":
            return ids
        if args[0] == "inspect":
            return json.dumps(mounts)
        pytest.fail(f"Unexpected Docker operation {args[0]}")

    monkeypatch.setattr(docker, "_docker", reply)
    return docker.discover()


@pytest.mark.parametrize("endpoint", ["tcp://remote.invalid:2375", "npipe:////remote/pipe/docker_engine"])
def test_remote_endpoint_rejected_before_listing_volumes(monkeypatch, endpoint):
    monkeypatch.setenv("DOCKER_HOST", endpoint)
    with pytest.raises(ValueError):
        docker.discover()


def test_active_remote_context_cannot_hide_behind_local_host(monkeypatch):
    monkeypatch.setenv("DOCKER_CONTEXT", "remote")
    call = Mock(return_value="ssh://remote.invalid")
    monkeypatch.setattr(docker, "_docker", call)
    with pytest.raises(ValueError):
        docker.discover()
    assert call.call_count == 1 and call.call_args.args[:2] == ("context", "inspect")


def test_errors_do_not_expose_credentials(monkeypatch):
    failed = subprocess.CompletedProcess(["docker"], 1, stderr=b"tcp://user:example-test-password@host")
    monkeypatch.setattr(subprocess, "run", Mock(return_value=failed))
    with pytest.raises(RuntimeError, match="Docker volume") as exc:
        docker._docker("volume", "inspect", "test")
    assert "example-test-password" not in str(exc.value)


def test_windows_local_pipe_and_complete_volume_inventory(monkeypatch):
    monkeypatch.setenv("DOCKER_HOST", "npipe:////./pipe/dockerDesktopLinuxEngine")
    mount = {"Destination": "/srv/files", "Type": "volume", "Name": FILES}
    plan = _inventory(monkeypatch, [DATABASE, FILES], ids="abc", mounts=[mount])
    assert plan[PROJECT]["files"] == FILES and plan[PROJECT]["bind"] is None


def test_inventory_accounts_for_api_bind_and_ignores_unrelated_projects(monkeypatch):
    bind = {"Destination": "/srv/files", "Type": "bind", "Source": "/data/rehearsal"}
    plan = _inventory(monkeypatch, [DATABASE, "other_database"], ids="abc", mounts=[bind])
    assert list(plan) == [PROJECT]
    assert plan[PROJECT]["database"] == DATABASE
    assert plan[PROJECT]["bind"] == bind["Source"]
    assert plan[PROJECT]["api"] == "abc"
    assert plan[PROJECT]["files"] is None


@pytest.mark.parametrize(("volumes", "options"), [
    ([FILES], {}),
    ([DATABASE], {}),
    ([DATABASE, FILES], {"owner": "unrelated"}),
    ([DATABASE, FILES], {"ids": "abc\ndef"}),
    ([DATABASE, FILES], {"ids": "abc", "mounts": []}),
    ([DATABASE], {"ids": "abc", "mounts": [{"Destination": "/srv/files", "Type": "bind", "Source": ""}]}),
    ([DATABASE], {"ids": "abc", "mounts": [{"Destination": "/srv/files", "Type": "tmpfs"}]}),
    ([DATABASE], {"ids": "abc", "mounts": [{"Destination": "/srv/files", "Type": "volume", "Name": FILES}]}),
    ([DATABASE, FILES], {"ids": "abc", "mounts": [
        {"Destination": "/srv/files", "Type": "volume", "Name": "other_files"}]}),
])
def test_inventory_rejects_incomplete_or_ambiguous_sources(monkeypatch, volumes, options):
    with pytest.raises((RuntimeError, ValueError)):
        _inventory(monkeypatch, volumes, **options)


def test_capture_refuses_active_database_before_creating_reader(monkeypatch, tmp_path):
    plan = _inventory(monkeypatch, [DATABASE, FILES])
    call = Mock(return_value="active-db")
    monkeypatch.setattr(docker, "_docker", call)
    dump = Mock()
    with pytest.raises(RuntimeError, match=DATABASE):
        docker.capture(plan, tmp_path / "db", tmp_path / "files", dump)
    assert call.call_count == 1 and "volume=" + DATABASE in call.call_args.args
    dump.assert_not_called()


@pytest.mark.parametrize("ready", [True, False])
def test_failed_capture_stops_only_isolated_reader(monkeypatch, tmp_path, ready):
    plan = _inventory(monkeypatch, [DATABASE, FILES])
    call = Mock(side_effect=["", READER, READER, ""])
    monkeypatch.setattr(docker, "_docker", call)
    monkeypatch.setattr(subprocess, "run", Mock(return_value=Mock(returncode=0 if ready else 125)))
    dump = Mock(side_effect=RuntimeError("dump failed"))
    with pytest.raises(RuntimeError):
        docker.capture(plan, tmp_path / "db", tmp_path / "files", dump)
    check, run, status, stop = [c.args for c in call.call_args_list]
    assert check[0] == "ps" and status[0] == "ps"
    assert run[0] == "run" and {"--network=none", "--read-only", "--pull=never"} <= set(run)
    mount = run[run.index("--mount") + 1].split(",")
    assert {"source=" + DATABASE, "readonly", "volume-nocopy"} <= set(mount)
    assert stop[0] == "stop" and stop[-1] == READER
    if ready:
        dump.assert_called_once_with(tmp_path / "db" / PROJECT, READER, user="postgres")
    else:
        dump.assert_not_called()
    assert not (tmp_path / "files").exists()


@pytest.mark.parametrize("key", ["../outside.glb", "missing.glb"])
def test_catalog_requires_present_local_models(tmp_path, key):
    catalog = tmp_path / "catalog"
    catalog.mkdir()
    (tmp_path / "outside.glb").write_bytes(b"glTF")
    (catalog / "catalog.json").write_text(json.dumps({"entries": [{"glb": key}]}))
    with pytest.raises(ValueError):
        docker._check_catalog(catalog, required=True)
