"""Synthetic filesystem exercises. Do not use the operator's DB or assets."""

import json
import os
import sqlite3
import stat
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace

import pytest

from tools import cloud_assets as assets


def _put(path: Path, data=b"pose"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "source"
    catalog = root / assets.CATALOG
    _put(catalog, json.dumps({"entries": [{"glb": "table.glb"}, {"glb": "off.glb", "enabled": False}]}).encode())
    _put(catalog.parent / "table.glb", b"glTFtable")
    _put(catalog.parent / "personal.glb", b"glTFchair")
    return root


def test_round_trip_includes_drafts_detached_glbs_walk_sources_and_extra_roots(repo, tmp_path):
    paths = ["output/완성본.mp4", ".playwright-mcp/설계안.glb", ".playwright-mcp/둘러보기.webm",
             "spikes/indoor_lookdev/output/blender/room_source.blend",
             "spikes/indoor_lookdev/input/현장.png", "var/floorplans/도면.dxf", "var/gs11/trained/out.ply",
             "var/lingbot-v1/full/cameras.json", "var/joinus-server/files/renders/plan.jpg",
             "apps/web/public/walkthrough/venue/walk.glb", "apps/web/public/runs/v1/alignment.bin",
             "var/storage/workspaces/test/versions/a.glb", "apps/web/public/assets/props/personal.glb"]
    for key in paths[:-1]:
        _put(repo / key, key.encode())
    excluded = [".playwright-mcp/page-10.jpeg", ".playwright-mcp/storageState.json", ".playwright-mcp/log.yml",
                "var/joinus-server/pg/PG_VERSION", "var/gs11/venv/bin/python",
                "var/lingbot-v1/lingbot-map.pt", "var/lingbot-v1/source/library.py",
                "var/storage/api.key", "var/storage/credentials.json", "spikes/.env.local",
                "spikes/viewer/node_modules/helper.js", "var/joinus-server/files/job.lock"]
    for key in excluded:
        _put(repo / key, b"skip")
    external = _put(tmp_path / "모델 원본" / "현장 1.obj", b"mock object")
    tex = _put(tmp_path / "external-textures" / "map.exr", b"mock texture")
    sources = {"추가": external, "textures": tex.parent}
    archive, restored = tmp_path / "archive", tmp_path / "restored"
    report = assets.inventory(repo, sources)
    assert report["catalog_glbs"] == 1
    assert assets.backup(repo, archive, sources) == report
    assert assets.verify(archive) == report
    assert assets.restore(archive, restored) == report
    for key in paths:
        assert (repo / key).read_bytes() == (restored / key).read_bytes()
    assert not any((restored / key).exists() for key in excluded)
    assert (restored / "external/추가/현장 1.obj").read_bytes() == external.read_bytes()
    assert (restored / "external/textures/map.exr").read_bytes() == tex.read_bytes()
    assert str(tmp_path) not in (archive / "manifest.json").read_text(encoding="utf-8")


def test_sqlite_wal_snapshot_restores_committed_rows_and_no_journal_files(repo, tmp_path):
    key = "var/places/korea.sqlite3"
    db_file = repo / key
    db_file.parent.mkdir(parents=True)
    archive = tmp_path / "archive"
    with closing(sqlite3.connect(db_file)) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA wal_autocheckpoint=0")
        db.execute("CREATE TABLE locations (name text)")
        db.execute("INSERT INTO locations VALUES ('서울')")
        db.commit()
        assert Path(str(db_file) + "-wal").stat().st_size > 0
        db.execute("INSERT INTO locations VALUES ('보류')")
        result = assets.backup(repo, archive)
        assert result["sqlite"] == [key]
        db.commit()
        assert db.execute("SELECT count(*) FROM locations").fetchone()[0] == 2
    restored = tmp_path / "restored"
    assert assets.restore(archive, restored) == result
    assert [p.name for p in (restored / key).parent.iterdir()] == ["korea.sqlite3"]
    with closing(sqlite3.connect((restored / key).as_uri() + "?mode=ro", uri=True)) as saved:
        assert saved.execute("SELECT * FROM locations").fetchall() == [("서울",)]


def test_discovery_finds_models_and_rehearsal_stores_and_skips_prior_archives(repo, tmp_path):
    kept = [
        "var/groundplan-qa/hillside-models/cafe.glb", "var/groundplan-qa/assets9/photo.jpg",
        "var/phase-qa/camera18/poses.json", "var/edition-api-qa/web-storage/render/8123.json",
        "var/place-start-qa/storage/venue/geometry.bin", "var/release/rehearsal-output/set01/storage/image.jpg",
        "var/cloud-dev/storage/model.glb",
    ]
    ignored = [
        "var/phase-qa/owner.json", "var/phase-qa/.env", "var/phase-qa/secrets/scene.json",
        "var/phase-qa/pg/PG_VERSION", "var/phase-qa/pg/base/14.bin", "var/phase-qa/web/package.json",
        "var/phase-qa/web/public/runs/test.bin", "var/backup-old/renders/v1.glb",
        "var/phase-qa/archive/storage/model.glb", "var/release/secrets/owner.json",
        "var/release/before-installation-checks/catalog/table.glb", "var/joinus-beta/backups/v1/desk.glb",
        "var/cloud-dev/tools/toolkit/README.jpg", "var/cloud-dev/available-props/duplicate.glb",
    ]
    for key in kept + ignored:
        _put(repo / key)
    archive, restored = repo / "var/cloud-backups/one", tmp_path / "restored"
    first = assets.backup(repo, archive)
    assert first["files"] == len(kept) + 3
    assert assets.backup(repo, repo / "var/cloud-backups/two") == first
    assets.restore(archive, restored)
    assert all((restored / key).exists() for key in kept)
    assert not any((restored / key).exists() for key in ignored)


def test_postgresql_data_not_allowed_as_an_extra_root(repo, tmp_path):
    pg = tmp_path / "postgres"
    _put(pg / "PG_VERSION", b"17")
    with pytest.raises(ValueError, match="추가 자료"):
        assets.inventory(repo, {"db": pg})


def test_missing_catalog_glbs_and_missing_explicit_source_stop_before_writes(repo, tmp_path):
    archive = tmp_path / "archive"
    with pytest.raises(FileNotFoundError):
        assets.backup(repo, archive, {"originals": tmp_path / "missing"})
    _put(repo / assets.CATALOG, b'{"entries":[{"glb":"missing.glb"}]}')
    with pytest.raises(ValueError, match="missing.glb"):
        assets.backup(repo, archive)
    assert not archive.exists()


def test_destinations_never_overwrite_or_overlap(repo, tmp_path):
    archive = tmp_path / "archive"
    with pytest.raises(ValueError, match="겹칩니다"):
        assets.backup(repo, repo / "var/storage/archive")
    assets.backup(repo, archive)
    with pytest.raises(FileExistsError):
        assets.backup(repo, archive)
    with pytest.raises(ValueError, match="겹칩니다"):
        assets.restore(archive, archive / "unpack")
    with pytest.raises(FileExistsError):
        assets.restore(archive, repo)
    assert assets.verify(archive)["catalog_glbs"] == 1


@pytest.mark.parametrize("key", ["../client", "/usr", "C:/etc", r"dir\file", "thing:stream", "COM1", "name.", ""])
def test_unsafe_manifest_and_extra_names_rejected_before_restore(repo, tmp_path, key):
    archive = tmp_path / "archive"
    with pytest.raises(ValueError):
        assets.inventory(repo, {key: _put(tmp_path / "test.obj")})
    assets.backup(repo, archive)
    manifest = archive / "manifest.json"
    record = json.loads(manifest.read_bytes())
    record["files"][key] = record["files"][assets.CATALOG]
    manifest.write_text(json.dumps(record), encoding="utf-8")
    with pytest.raises(ValueError):
        assets.restore(archive, tmp_path / "restored")
    assert not (tmp_path / "restored").exists()


@pytest.mark.parametrize("change", ["edit", "extra", "missing", "bad_db"])
def test_corrupt_archive_never_extracted(repo, tmp_path, change):
    archive = tmp_path / "archive"
    data = archive / "data"
    if change == "bad_db":
        _put(repo / "var/storage/fake.db", b"corrupt!")
        with pytest.raises(sqlite3.DatabaseError):
            assets.backup(repo, archive)
        assert not (archive / "manifest.json").exists()
        return
    assets.backup(repo, archive)
    chair = data / "apps/web/public/assets/props/personal.glb"
    if change == "edit":
        chair.write_bytes(b"x" * chair.stat().st_size)
    elif change == "extra":
        _put(data / "extra.glb")
    else:
        chair.rename(tmp_path / "saved.glb")
    with pytest.raises(ValueError):
        assets.restore(archive, tmp_path / "restored")
    assert not (tmp_path / "restored").exists()


def test_transfer_interrupted_if_a_file_appears_during_copy(repo, tmp_path, monkeypatch):
    copy = assets._copy

    def changed(source, target):
        if not (repo / "output/late.mp4").exists():
            _put(repo / "output/late.mp4")
        return copy(source, target)

    monkeypatch.setattr(assets, "_copy", changed)
    archive = tmp_path / "archive"
    with pytest.raises(ValueError, match="원본이 바뀌"):
        assets.backup(repo, archive)
    assert not (archive / "manifest.json").exists()


@pytest.mark.parametrize("mode,attributes", [(stat.S_IFLNK, 0), (stat.S_IFREG, stat.FILE_ATTRIBUTE_REPARSE_POINT)])
def test_reject_symbolic_links_and_windows_reparse_points(repo, tmp_path, monkeypatch, mode, attributes):
    # Windows test accounts do not all have the create-symbolic-link privilege.
    path = repo / "apps/web/public/assets/props/table.glb"
    original = Path.lstat

    def lstat(item):
        if os.fspath(item) == os.fspath(path):
            return SimpleNamespace(st_mode=mode, st_file_attributes=attributes)
        return original(item)

    monkeypatch.setattr(Path, "lstat", lstat)
    with pytest.raises(ValueError, match="재분석"):
        assets.backup(repo, tmp_path / "archive")
