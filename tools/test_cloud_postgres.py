"""Self-contained rehearsal using new local clusters only. No user DB or files."""

import json
import os
import shutil
from pathlib import Path

import pytest
from psycopg.conninfo import make_conninfo

from tools import cloud_postgres as pg


def test_credentials_do_not_enter_command_or_error(monkeypatch, tmp_path):
    monkeypatch.setenv("PGHOSTADDR", "192.0.2.1")
    client = pg._Client(params={"user": "owner", "password": "not-on-command-line"})
    args, env = client.command("pg_dump", "example")
    assert "not-on-command-line" not in str(args)
    assert "not-on-command-line" not in repr(client)
    assert env["PGPASSWORD"] == "not-on-command-line" and "PGHOSTADDR" not in env
    with pytest.raises(ValueError) as exc:
        pg.backup_cluster(tmp_path / "out", "postgresql://u:not-on-command-line@db:bad-port/?bad_key=x")
    assert "not-on-command-line" not in str(exc.value)


def test_docker_uses_container_local_socket_and_read_only_transactions(tmp_path):
    with pytest.raises(ValueError):
        pg.backup_docker_cluster(tmp_path / "docker", "--privileged")
    client = pg._Client(params={"user": "edt"}, container="dev-db-1")
    args, _ = client.command("pg_dump", "digitaltwin")
    assert args[:3] == ["docker", "exec", "-i"]
    assert "PGOPTIONS=-c default_transaction_read_only=on" in args
    assert args[-4:-1] == ["dev-db-1", "pg_dump", "--dbname"]
    assert "user=edt" in args[-1] and "dbname=digitaltwin" in args[-1]


def test_refuse_unexpected_archive_path_and_damaged_files(tmp_path):
    entry = {"name": "a", "file": "../outside.dump", "tables": [], "size": 1, "sha256": "wrong"}
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps({"format": 1, "databases": [entry]}))
    with pytest.raises(ValueError, match="파일 목록"):
        pg.verify_cluster(tmp_path)
    (tmp_path / "0001.dump").write_bytes(b"a")
    entry["file"] = "0001.dump"
    manifest.write_text(json.dumps({"format": 1, "databases": [entry]}))
    with pytest.raises(ValueError, match="체크섬"):
        pg.verify_cluster(tmp_path)
    with pytest.raises(ValueError, match="경로"):
        pg.restore_cluster(tmp_path, tmp_path / "rehearsal")
    with pytest.raises(FileExistsError):
        pg.backup_cluster(tmp_path, "host=127.0.0.1 dbname=test")


def test_restore_separate_schemas_and_non_template_databases(tmp_path):
    directory = os.getenv("EDT_PG_BIN")
    if not directory and shutil.which("initdb"):
        directory = str(Path(shutil.which("initdb")).parent)
    if not directory:
        pytest.skip("Set EDT_PG_BIN to run the isolated PostgreSQL integration test")
    pg_bin = Path(directory)
    archive = tmp_path / "archive"
    with pg._isolated(tmp_path / "sample", pg_bin) as client:
        client.query("postgres", b"CREATE TABLE public.venue(id integer); INSERT INTO public.venue VALUES (7);")
        client.query("postgres", b'CREATE DATABASE "team demo";')
        client.query("team demo", """
            CREATE SCHEMA "팀";
            CREATE TABLE "팀".venue(id integer);
            INSERT INTO "팀".venue VALUES (2), (3);
            CREATE TABLE public.venue(id integer);
        """.encode())
        dsn = make_conninfo(**client.params, dbname="postgres")
        manifest = pg.backup_cluster(archive, dsn, pg_bin=pg_bin)
        assert [d["name"] for d in manifest["databases"]] == ["postgres", "team demo"]
        assert client.params["password"] not in json.dumps(manifest)
        assert pg.verify_cluster(archive, pg_bin=pg_bin) == manifest
        with pytest.raises(ValueError, match="누락"):
            pg.backup_cluster(tmp_path / "missing", dsn, databases=["not-a-database"], pg_bin=pg_bin)
    target = tmp_path / "recovery"
    result = pg.restore_cluster(archive, target, pg_bin=pg_bin)
    assert result["databases"] == [
        {"name": "postgres", "tables": 1, "rows": 1, "verified": True},
        {"name": "team demo", "tables": 2, "rows": 2, "verified": True},
    ]
    assert not (target / "pg/postmaster.pid").exists()
    with pytest.raises(FileExistsError):
        pg.restore_cluster(archive, target, pg_bin=pg_bin)
