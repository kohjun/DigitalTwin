"""Preserve verified historical edt_api.recovery bundles, never their neighbours."""

import hashlib
import json
import os
from pathlib import Path

from tools.cloud_assets import _absolute, _copy, _excluded, _keys, _lstat, _separate, _walk

_FORMAT = "dreyfusslab-backup-history-v1"


def _fail(error):
    raise error


def discover(repo: Path) -> list[Path]:
    root = _absolute(repo / "var")
    if not root.exists():
        return []
    found = []
    for name, dirs, files in os.walk(root, onerror=_fail):
        path = Path(name)
        if "PG_VERSION" in files or "pyvenv.cfg" in files:
            dirs.clear()
        elif "database.dump" in files and "manifest.json" in files:
            found.append(path)
            dirs.clear()
        elif "manifest.json" in files and "var" in dirs and _FORMAT.encode() in (
            _absolute(path / "manifest.json").read_bytes()[:128]
        ):
            # Do not recursively include our own previous history copies.
            dirs.clear()
        else:
            dirs[:] = [d for d in dirs if d not in {"site-packages", "pg", "tmp", "temp"}
                       and not d.startswith(("pytest-", "test-cloud-")) and not _excluded(path / d)
                       and not (path / d).is_symlink() and not (path / d).is_junction()]
            for d in dirs:
                _lstat(path / d)
    return sorted(found)


def _bundle(root: Path, destination: Path | None = None):
    raw = _absolute(root / "manifest.json").read_bytes()
    manifest = json.loads(raw)
    files = manifest["files"]
    if manifest["format"] != 1 or not {"database.dump", "catalog/catalog.json"} <= files.keys():
        raise ValueError("이전 통합 백업 형식을 확인하세요.")
    _keys(files)
    if destination is not None:
        destination.mkdir(mode=0o700, parents=True, exist_ok=False)
    for key, record in files.items():
        if key != "database.dump" and (not key.startswith(("catalog/", "storage/"))
                                       or any(_excluded(Path(p)) for p in key.split("/"))):
            raise ValueError("통합 백업 외부 파일이나 비밀 설정을 포함할 수 없습니다.")
        path = _absolute(root / key)
        if destination is None:
            with path.open("rb") as handle:
                digest = hashlib.file_digest(handle, "sha256").hexdigest()
        else:
            target = destination / key
            target.parent.mkdir(parents=True, exist_ok=True)
            digest = _copy(path, target)
        if digest != record["sha256"] or path.stat().st_size != record["size"]:
            raise ValueError(f"이전 백업 크기 또는 체크섬 불일치 ({key})")
    if destination is not None:
        with (destination / "manifest.json").open("xb") as handle:
            handle.write(raw)
    return {"sha256": hashlib.sha256(raw).hexdigest(), "files": len(files),
            "size": sum(item["size"] for item in files.values())}


def _validate(folder: Path, bundles: dict):
    _keys(bundles)
    expected = 1
    for key, record in bundles.items():
        if not key.startswith("var/") or _bundle(folder / key) != record:
            raise ValueError("이전 백업 목록 또는 명세 체크섬을 확인하세요.")
        expected += record["files"] + 1
    if expected != sum(1 for _ in _walk(folder, source=False)):
        raise ValueError("이전 백업에 명세 외 파일이 있습니다.")


def capture(repo: Path, sources: list[Path], folder: Path) -> dict:
    """Copy only the database, catalog and storage entries declared in each original manifest."""
    root = _absolute(repo)
    target = _absolute(folder)
    paths = [_absolute(source) for source in sources]
    _separate(target, paths)
    keys = [path.relative_to(root).as_posix() for path in paths]
    _keys(keys)
    if any(not key.startswith("var/") for key in keys):
        raise ValueError("프로젝트 var 안의 백업만 허용합니다.")
    target.mkdir(mode=0o700, parents=True, exist_ok=False)
    entries = {key: _bundle(root / key, target / key) for key in keys}
    pending = target / "manifest.pending"
    with pending.open("x", encoding="utf-8") as handle:
        json.dump({"format": _FORMAT, "bundles": entries}, handle, indent=2, ensure_ascii=False)
    _validate(target, entries)
    pending.rename(target / "manifest.json")
    return entries


def verify(folder: Path, restore: Path | None = None) -> dict:
    root = _absolute(folder)
    raw = _absolute(root / "manifest.json").read_bytes()
    manifest = json.loads(raw)
    if manifest["format"] != _FORMAT:
        raise ValueError("이전 백업 모음 형식을 확인하세요.")
    entries = manifest["bundles"]
    _validate(root, entries)
    if restore is not None:
        target = _absolute(restore)
        _separate(target, [root])
        target.mkdir(mode=0o700, parents=True, exist_ok=False)
        for key in entries:
            _bundle(root / key, target / key)
        with (target / "manifest.pending").open("xb") as handle:
            handle.write(raw)
        _validate(target, entries)
        (target / "manifest.pending").rename(target / "manifest.json")
    return entries
