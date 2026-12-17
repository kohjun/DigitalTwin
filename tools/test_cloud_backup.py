"""Full command lifecycle with synthetic assets and no access to local services."""
import json
import sqlite3
from contextlib import closing

import pytest

from tools import cloud_backup as backup


@pytest.fixture()
def source(tmp_path, monkeypatch):
    repo = tmp_path / "project"
    catalog = repo / backup.cloud_assets.CATALOG
    catalog.parent.mkdir(parents=True)
    catalog.write_text('{"entries":[{"glb":"chair.glb"}]}', encoding="utf8")
    (catalog.parent / "chair.glb").write_bytes(b"glTF")
    qa = repo / "var/archviz-qa/pytest-user/1"
    qa.mkdir(parents=True)
    with closing(sqlite3.connect(qa / "places.sqlite3")) as db:
        db.execute("CREATE TABLE test(id INTEGER)")
        db.execute("INSERT INTO test VALUES (14)")
        db.commit()
    monkeypatch.setattr(backup, "REPO", repo)
    for key in ("EDT_STORAGE_DIR", "EDT_PLACE_INDEX", "EDT_PROP_CATALOG_DIR", "EDT_DATABASE_URL"):
        monkeypatch.delenv(key, raising=False)
    return repo


def test_full_command_restore_verify_no_overwrite(source, tmp_path, capsys):
    out = tmp_path / "백업"
    backup.main(["inventory", "--no-docker"])
    assert json.loads(capsys.readouterr().out)["assets"]["catalog_glbs"] == 1
    backup.main(["run", "--no-docker", "--destination", str(out)])
    archive = out / "archive"
    report = json.loads((out / "restored/verified.json").read_bytes())
    assert not report["docker_scanned"]
    assert report["index_sha256"] == backup._hash(archive / "index.json")
    assert report["assets"]["files"] == 3
    backup.main(["verify", str(archive)])
    second = tmp_path / "second"
    backup.main(["restore", str(archive), "--destination", str(second)])
    with closing(sqlite3.connect(second / "assets" / report["assets"]["sqlite"][0])) as db:
        assert db.execute("SELECT id FROM test").fetchall() == [(14,)]
    with pytest.raises(FileExistsError):
        backup.inspect(archive, second)
    with pytest.raises(FileExistsError):
        backup.capture(out, [], [], True)
    for path in [archive / "bad", source / "bad"]:
        with pytest.raises(ValueError):
            backup.inspect(archive, path)
        assert not path.exists()


@pytest.mark.parametrize("bad", ["assets/manifest.json", "offline/manifest.json", "history/manifest.json",
                                 "index.json", "assets/data/apps/web/public/assets/props/chair.glb"])
def test_bad_archive_never_creates_success_marker(source, tmp_path, bad):
    archive = backup.capture(tmp_path / "out", [], [], True)
    (archive / bad).write_bytes(b'{"altered":true}')
    with pytest.raises((ValueError, KeyError)):
        backup.inspect(archive, tmp_path / "check")
    assert not (tmp_path / "check/verified.json").exists()


def test_incomplete_write_does_not_publish_verification(tmp_path, monkeypatch):
    def fail(_):
        raise OSError("disk full")

    report = tmp_path / "verified.json"
    monkeypatch.setattr(backup.os, "fsync", fail)
    with pytest.raises(OSError):
        backup._write(report, {"status": True})
    assert not report.exists()


def test_missing_cluster_and_failed_docker_cannot_succeed(source, tmp_path, monkeypatch):
    def fail():
        raise RuntimeError("Docker offline")
    monkeypatch.setattr(backup.cloud_docker, "discover", fail)
    with pytest.raises(RuntimeError, match="offline"):
        backup.capture(tmp_path / "out", [], [], False)
    monkeypatch.setattr(backup.cloud_docker, "discover", lambda: {"digitaltwin": {}})

    def capture_without_database(plan, db, files, dump):
        files.mkdir()

    monkeypatch.setattr(backup.cloud_docker, "capture", capture_without_database)
    with pytest.raises(ValueError, match="DB 백업"):
        backup.capture(tmp_path / "out", [], [], False)
    assert not (tmp_path / "out/archive/index.json").exists()


def test_local_environment_scope_and_credentials(source, tmp_path, monkeypatch):
    monkeypatch.setenv("EDT_DATABASE_URL", "postgresql://app:hush@remote.example/db")
    with pytest.raises(ValueError, match="--database-env"):
        backup._sources([], [])
    with pytest.raises(ValueError, match="로컬 호스트") as exc:
        backup._sources([], ["EDT_DATABASE_URL"])
    assert "hush" not in str(exc.value)
    monkeypatch.setenv("EDT_DATABASE_URL", "postgresql+psycopg://app@127.0.0.1/demo")
    external = tmp_path / "art"
    external.mkdir()
    monkeypatch.setenv("EDT_STORAGE_DIR", str(external))
    assets, dsn = backup._sources([], ["EDT_DATABASE_URL"])
    assert assets == {"EDT_STORAGE_DIR": external} and dsn["EDT_DATABASE_URL"][1] == "demo"
    with pytest.raises(ValueError):
        backup._new(external / "backup", *assets.values())
    with pytest.raises(ValueError):
        backup._sources(["docker-files=x"], [])


def test_failed_restore_does_not_mark_archive_verified(source, tmp_path, monkeypatch):
    archive = backup.capture(tmp_path / "out", [], [], True)

    def fail(*args):
        raise RuntimeError("disk full")

    monkeypatch.setattr(backup.cloud_assets, "restore", fail)
    with pytest.raises(RuntimeError, match="disk full"):
        backup.inspect(archive, tmp_path / "check")
    assert not (tmp_path / "check/verified.json").exists()
