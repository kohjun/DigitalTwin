"""Cold snapshot checks on synthetic directories. No real clusters, sockets or pg_ctl."""

import io
import subprocess
import tarfile
from unittest.mock import MagicMock, Mock

import pytest

from tools import cloud_local as local


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    def ctl(command, **kwargs):
        assert command[0] == "pg_ctl" and command[-1] in {"status", "start", "stop"}
        return subprocess.CompletedProcess(command, 3 if command[-1] == "status" else 0)

    monkeypatch.setattr(subprocess, "run", Mock(side_effect=ctl))
    monkeypatch.setattr(local.psycopg, "connect", Mock(side_effect=AssertionError("Unexpected connection")))
    monkeypatch.setattr(local, "backup_cluster", Mock(side_effect=AssertionError("Unexpected dump")))
    probe = MagicMock()
    probe.return_value.__enter__.return_value.getsockname.return_value = ("127.0.0.1", 43210)
    monkeypatch.setattr(local.socket, "socket", probe)


def _cluster(pg):
    (pg / "global").mkdir(parents=True)
    (pg / "pg_tblspc").mkdir()
    (pg / "PG_VERSION").write_text("17\n")
    (pg / "global/pg_control").write_bytes(b"synthetic")
    (pg / "postgresql.auto.conf").write_text("# empty\n")
    return pg


def _capture(repo, sources):
    return local.capture(repo, sources, repo / "cold", repo / "scratch", repo / "databases")


def test_inventory_and_rehearsal_never_start_original_or_restore_old_locks(tmp_path):
    pg = _cluster(tmp_path / "var/qa/pg")
    _cluster(tmp_path / "var/test-cloud-postgres-copy/pg")
    _cluster(tmp_path / "var/node_modules/pg")
    _cluster(tmp_path / "elsewhere")
    for key in ("postmaster.pid", "postmaster.opts"):
        (pg / key).write_text("stale")
    assert local.discover(tmp_path) == [pg]
    entries = _capture(tmp_path, [pg])
    cold = tmp_path / "cold"
    assert entries["001.tar"]["origin"] == "var/qa/pg"
    assert local.verify(cold, tmp_path / "restore") == entries
    copy = tmp_path / "restore/001/pg"
    assert (copy / "global/pg_control").read_bytes() == b"synthetic"
    assert (copy / "pg_tblspc").is_dir()
    for key in ("postmaster.pid", "postmaster.opts"):
        assert not (copy / key).exists() and (pg / key).read_text() == "stale"
    assert not (pg / "cloud-check.conf").exists()
    assert "reject" in (copy / "cloud-hba.conf").read_text()
    commands = [call.args[0] for call in subprocess.run.call_args_list]
    assert [(cmd[2], cmd[-1]) for cmd in commands if cmd[-1] != "status"] == [
        (str(copy), "start"), (str(copy), "stop")]
    with pytest.raises(FileExistsError):
        local.verify(cold, tmp_path / "restore")
    with pytest.raises(FileExistsError):
        _capture(tmp_path, [pg])


@pytest.mark.parametrize("marker", ["standby.signal", "recovery.signal", "backup_label", "pg_tblspc/1234"])
def test_refuse_recovery_state_and_external_tablespaces(tmp_path, marker):
    pg = _cluster(tmp_path / "var/qa/pg")
    (pg / marker).touch()
    with pytest.raises(ValueError):
        _capture(tmp_path, [pg])
    assert not list((tmp_path / "cold").iterdir())


@pytest.mark.parametrize("status", [0, 1, 4])
def test_only_stopped_status_is_safe(tmp_path, monkeypatch, status):
    pg = _cluster(tmp_path / "var/qa/pg")
    monkeypatch.setattr(subprocess, "run", Mock(return_value=Mock(returncode=status)))
    with pytest.raises(RuntimeError):
        _capture(tmp_path, [pg])
    assert not list((tmp_path / "cold").iterdir())


@pytest.mark.parametrize("new_cluster", [False, True])
def test_no_complete_manifest_after_data_or_inventory_drift(tmp_path, monkeypatch, new_cluster):
    pg = _cluster(tmp_path / "var/qa/pg")
    offline = local._offline

    def change_on_second_check(source):
        offline(source)
        if (tmp_path / "cold/001.tar").exists():
            if new_cluster:
                _cluster(tmp_path / "var/other/pg")
            else:
                (source / "global/pg_control").write_bytes(b"changed")

    monkeypatch.setattr(local, "_offline", change_on_second_check)
    with pytest.raises(ValueError):
        _capture(tmp_path, [pg])
    assert not (tmp_path / "cold/manifest.json").exists()


def test_wrong_joinus_target_stops_copy_without_publishing_or_dumping(tmp_path, monkeypatch, capsys):
    pg = _cluster(tmp_path / "var/joinus-server/pg")
    (pg.parent / "password").write_text("example-only-test-password")
    connect = MagicMock()
    connect.return_value.__enter__.return_value.execute.return_value.fetchone.return_value = (str(pg),)
    monkeypatch.setattr(local.psycopg, "connect", connect)
    with pytest.raises(RuntimeError, match="대상"):
        _capture(tmp_path, [pg])
    local.backup_cluster.assert_not_called()
    assert "example-only-test-password" not in str(capsys.readouterr())
    assert not (tmp_path / "cold/manifest.json").exists()
    stop = subprocess.run.call_args.args[0]
    assert stop[-1] == "stop" and stop[2] == str(tmp_path / "scratch/joinus/pg")


@pytest.mark.parametrize(("key", "kind"), [
    ("../outside", tarfile.REGTYPE), ("..\\outside", tarfile.REGTYPE),
    ("C:/outside", tarfile.REGTYPE), ("data:stream", tarfile.REGTYPE),
    ("pointer", tarfile.SYMTYPE), ("pointer", tarfile.LNKTYPE), ("pipe", tarfile.FIFOTYPE),
])
def test_invalid_archive_members_cannot_escape_or_create_links(tmp_path, key, kind):
    archive = tmp_path / "test.tar"
    with tarfile.open(archive, "x:") as out:
        entry = tarfile.TarInfo(key)
        entry.type = kind
        entry.linkname = "../outside"
        out.addfile(entry, io.BytesIO())
    with pytest.raises(ValueError):
        local._extract(archive, tmp_path / "copy")
    assert not (tmp_path / "outside").exists()
    assert not list((tmp_path / "copy").iterdir())


@pytest.mark.parametrize("key", ["001.tar", "unexpected.tar"])
def test_tampering_detected_before_starting_recovery(tmp_path, key):
    pg = _cluster(tmp_path / "var/qa/pg")
    _capture(tmp_path, [pg])
    (tmp_path / "cold" / key).write_bytes(b"altered")
    with pytest.raises(ValueError):
        local.verify(tmp_path / "cold", tmp_path / "restore")
    assert not (tmp_path / "restore").exists()
