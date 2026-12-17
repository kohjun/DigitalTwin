import hashlib
import json

import pytest

from tools.cloud_history import capture, discover, verify


def bundle(path):
    files = {}
    for key, content in (("database.dump", b"DB"), ("catalog/catalog.json", b"{}"), ("storage/a.glb", b"asset")):
        target = path / key
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
        files[key] = {"size": len(content), "sha256": hashlib.sha256(content).hexdigest()}
    (path / "manifest.json").write_text(json.dumps({"format": 1, "files": files}))
    (path / "password").write_text("exclude")
    (path / ".verified").touch()


def test_inventory_copy_and_restore_are_scoped(tmp_path):
    repo = tmp_path / "repo"
    first = repo / "var/host/backups/auto"
    second = repo / "var/pilot/backups/auto"
    for path in (first, second, repo / "var/.venv/bak", repo / "var/pg/bak", repo / "outside"):
        bundle(path)
    found = discover(repo)
    assert found == [first, second]
    folder = repo / "var/cloud-backup/history"
    copied = capture(repo, found, folder)
    assert discover(repo) == found
    assert len(copied) == 2
    restored = tmp_path / "restored"
    assert copied == verify(folder, restored) == verify(restored)
    assert not list(restored.rglob("password"))
    assert not list(restored.rglob(".verified"))
    with pytest.raises(FileExistsError):
        verify(folder, restored)
    with pytest.raises(ValueError):
        capture(repo, [repo / "outside"], tmp_path / "unsafe")
    (restored / "var/pilot/backups/auto/storage/a.glb").write_bytes(b"wrong")
    with pytest.raises(ValueError, match="체크섬"):
        verify(restored)


@pytest.mark.parametrize("key", ["../outside", "storage/../../password", "catalog/.env", "storage/pw.key"])
def test_history_blocks_secrets_and_path_traversal(tmp_path, key):
    source = tmp_path / "var/old"
    bundle(source)
    manifest = source / "manifest.json"
    data = json.loads(manifest.read_bytes())
    data["files"][key] = {"size": 0, "sha256": hashlib.sha256(b"").hexdigest()}
    manifest.write_text(json.dumps(data))
    with pytest.raises(ValueError):
        capture(tmp_path, [source], tmp_path / "backup")
    assert not (tmp_path / "backup/manifest.json").exists()


def test_invalid_source_never_publishes_backup(tmp_path):
    source = tmp_path / "var/old"
    bundle(source)
    (source / "database.dump").write_bytes(b"changed")
    with pytest.raises(ValueError, match="체크섬"):
        capture(tmp_path, [source], tmp_path / "backup")
    assert not (tmp_path / "backup/manifest.json").exists()
