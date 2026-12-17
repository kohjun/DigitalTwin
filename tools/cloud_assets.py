"""Back up private project assets and SQLite files independently of the PostgreSQL archive.

All outputs must be new directories. A failure leaves an incomplete destination for
inspection. Neither backup nor restore ever cleans up or modifies an existing file.
"""

import hashlib
import json
import os
import re
import sqlite3
import stat
import time
import unicodedata
from collections import Counter
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

CATALOG = "apps/web/public/assets/props/catalog.json"
# Explicit roots keep credentials, PostgreSQL data directories, historical
# backups, test clusters and toolchains outside the portable asset collection.
ROOTS = (
    "apps/web/public/assets", "apps/web/public/runs", "apps/web/public/walkthrough",
    "apps/web/public/renders", "spikes", "assets", "output", "var/storage", "var/places",
    "var/floorplans", "var/joinus-server/files", "var/joinus-studio", "var/joinus-walk",
    "var/gs11", "var/gs13", "var/lingbot-v1", "var/presentation", "var/render-hotel",
    "var/saas-review/files", "var/release/rehearsal-output",
    "apps/web/public/design", ".playwright-mcp",
)
_SKIP_DIRS = {
    ".git", ".svn", "node_modules", ".venv", "venv", "__pycache__", ".cache", ".pytest_cache",
    ".ruff_cache", ".next", ".netlify", ".ssh", ".aws", ".config", ".codex", ".claude",
    "secrets", "credentials", "pgdata", "pg_wal",
}
_SKIP_SUFFIXES = {
    ".log", ".lock", ".pyc", ".tsbuildinfo", ".exe", ".dll", ".pem", ".key", ".pfx", ".p12",
    ".pass", ".crt", ".dump",
}
_SQLITE = (".sqlite", ".sqlite3", ".db")
_SIDECARS = tuple(ext + suffix for ext in _SQLITE for suffix in ("-wal", "-shm", "-journal"))
# A few rehearsal projects kept assets alongside screenshots, test runners,
# copied web trees, PostgreSQL clusters and login data. Only include data files.
_PORTABLE = {
    ".glb", ".gltf", ".blend", ".blend1", ".blend2", ".obj", ".mtl", ".fbx", ".dae", ".stl",
    ".usd", ".usda", ".usdc", ".usdz", ".skp", ".skb", ".ply", ".gscene", ".gmap", ".splat",
    ".ksplat", ".spz", ".dxf", ".dwg", ".ifc", ".rvt", ".e57", ".las", ".laz", ".pdf", ".csv",
    ".exr", ".hdr", ".rgba", ".jpeg", ".jpg", ".png", ".webp", ".avif", ".heic", ".svg", ".tif",
    ".tiff", ".bin", ".npz", ".npy", ".webm", ".mp4", ".mkv", ".mov", ".avi", ".m4v", ".mp3",
    *_SQLITE,
}
_BACKUP_DIR = re.compile(r"(?i)(^|[._-])(backups?|archives?|restore[ds]?|recovered)([._-]|$)")
_MATERIAL_DATA = re.compile(
    r"(?i)(^|[-_.])(project|scene|input|report|venue|demand|manifest|layout|plan|catalog|poses|"
    r"colors?|textures?|camera|edges|depths|alignment|materials?|fit|party|exhibition|wedding|"
    r"festival|sports)\d*([_.-].*)?\.json$"
)
_SCHEMA = "dreyfusslab-assets-v1"


def _relative(key: str) -> str:
    """Portable slash-separated key, including on extraction from Linux to Windows."""
    if not isinstance(key, str):
        raise TypeError("백업 파일 경로는 문자열이어야 합니다.")
    for part in key.split("/"):
        if (not part or part.endswith((" ", ".")) or re.search(r'[\x00-\x1f<>:"\\|?*]', part)
                or re.fullmatch(r"(?i)(con|prn|aux|nul|com[1-9]|lpt[1-9])", part.split(".")[0].rstrip())):
            raise ValueError(f"유효하지 않은 백업 파일 경로입니다. {key!r}")
    return key


def _lstat(path: Path) -> os.stat_result:
    result = path.lstat()
    if stat.S_ISLNK(result.st_mode) or getattr(result, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"심볼릭 링크와 재분석 지점은 허용되지 않습니다. {path}")
    if not (stat.S_ISREG(result.st_mode) or stat.S_ISDIR(result.st_mode)):
        raise ValueError(f"일반 파일이나 디렉터리여야 합니다. {path}")
    return result


def _absolute(path: Path) -> Path:
    if ".." in path.parts:
        raise ValueError(f"상위 경로는 허용되지 않습니다. {path}")
    path = path.absolute()
    for part in (*reversed(path.parents), path):
        try:
            _lstat(part)
        except FileNotFoundError:
            break
    return path


def _separate(target: Path, sources) -> None:
    for source in sources:
        if source.is_relative_to(target) or target.is_relative_to(source):
            raise ValueError(f"원본과 대상 경로가 겹칩니다. {source}")


def _excluded(path: Path) -> bool:
    name = path.name.casefold()
    return (name in _SKIP_DIRS or name == ".env" or name.startswith((".env.", "id_rsa", "id_ed25519"))
            or name.endswith((".env", *_SIDECARS)) or path.suffix.casefold() in _SKIP_SUFFIXES
            or re.search(r"(^|[._-])(secrets?|passwords?|credentials?|service-account|tokens?)([._-]|$)", name)
            is not None)


def _walk(folder: Path, *, source: bool, skip: tuple[Path, ...] = (), discover=False):
    for path in sorted(folder.iterdir()):
        if source and (_excluded(path) or path in skip):
            continue
        info = _lstat(path)
        if stat.S_ISDIR(info.st_mode):
            if discover and (_BACKUP_DIR.search(path.name) or path.name.startswith(("tmp", "test-cloud-"))
                             or (path / "PG_VERSION").exists() or (path / "database.dump").exists()
                             or (path / "package.json").exists() or (path / CATALOG).exists()):
                continue
            if source and (path / "PG_VERSION").exists():
                raise ValueError(f"PostgreSQL 데이터 디렉터리는 별도로 백업하세요. {path}")
            # Preserve paired metadata even when the filename is a UUID.
            full_store = path.name.casefold() in {"storage", "web-storage"}
            yield from _walk(path, source=source, skip=skip, discover=discover and not full_store)
        elif not discover or path.suffix.lower() in _PORTABLE or _MATERIAL_DATA.search(path.name):
            yield path, info


def _keys(keys):
    seen = set()
    for key in keys:
        normalized = unicodedata.normalize("NFC", _relative(key)).casefold()
        if normalized in seen:
            raise ValueError(f"대소문자 또는 유니코드 경로가 겹칩니다. {key}")
        seen.add(normalized)


@dataclass(frozen=True)
class _Source:
    path: Path
    root: str
    size: int
    mtime_ns: int
    device: int
    inode: int

    @classmethod
    def capture(cls, path, root, info):
        return cls(path, root, info.st_size, info.st_mtime_ns, info.st_dev, info.st_ino)


def _roots(repo: Path, extras: dict[str, Path] | None) -> dict[str, Path]:
    roots = {key: _absolute(repo / key) for key in ROOTS}
    for name, path in (extras or {}).items():
        if "/" in _relative(name):
            raise ValueError("추가 자료 이름은 한 단계여야 합니다.")
        path = _absolute(path)
        _lstat(path)
        if _excluded(path) or path == path.parent or (path / "PG_VERSION").exists():
            raise ValueError(f"추가 자료는 에셋 파일이나 전용 디렉터리여야 합니다. {name}")
        _separate(path, roots.values())
        roots["external/" + name] = path
    roots["var"] = _absolute(repo / "var")
    return roots


def _scan(roots: dict[str, Path]) -> dict[str, _Source]:
    files = {}
    for key, path in roots.items():
        try:
            info = _lstat(path)
        except FileNotFoundError:
            if key.startswith("external/"):
                raise
            continue
        if stat.S_ISDIR(info.st_mode):
            if (path / "PG_VERSION").exists():
                raise ValueError(f"PostgreSQL 데이터 디렉터리는 별도로 백업하세요. {path}")
            # These are downloaded toolchains or pretrained weights. The
            # adjacent capture results, including trained splats, are private.
            skipped = {"var/gs11": ("brush",), "var/lingbot-v1": ("source", "lingbot-map.pt"),
                       "var": ("joinus-beta", "release", "tessdata", "models", "cloud-dev/tools",
                               "cloud-dev/available-props", "cloud-dev/pg")}
            skip = tuple(path / name for name in skipped.get(key, ()))
            if key == "var":
                skip += tuple(roots.values())
            if key == ".playwright-mcp":
                # Exported designs and tour footage only. Browser traces can contain private links.
                downloads = {".glb", ".gltf", ".obj", ".dxf", ".webm", ".mp4", ".csv", ".html", ".json"}
                entries = ((p, _lstat(p)) for p in sorted(path.iterdir())
                           if p.suffix.lower() in downloads and not _excluded(p)
                           and not p.name.startswith(("page-", "trace-", "console-", "network-", "storageState")))
            else:
                entries = _walk(path, source=True, skip=skip, discover=key == "var")
            base = path
        else:
            entries = [(path, info)]
            base = path.parent
        for item, stamp in entries:
            relative = f"{key}/{item.relative_to(base).as_posix()}"
            files[relative] = _Source.capture(item, key, stamp)
    _keys(files)
    return files


def _catalog(catalog: Path, keys) -> int:
    if CATALOG not in keys:
        raise ValueError(f"가구 카탈로그가 없습니다. {CATALOG}")
    entries = json.loads(catalog.read_bytes())["entries"]
    required = set()
    for entry in entries:
        if entry.get("enabled", True):
            name = _relative(entry["glb"])
            if not name.lower().endswith(".glb"):
                raise ValueError(f"카탈로그 GLB 경로를 확인하세요. {name}")
            required.add(name)
    prefix = CATALOG.removesuffix("catalog.json")
    missing = {name for name in required if prefix + name not in keys}
    if missing:
        raise ValueError("활성 카탈로그 GLB가 누락됐습니다. " + ", ".join(sorted(missing)))
    if any((catalog.parent / name).stat().st_size == 0 for name in required):
        raise ValueError("빈 카탈로그 GLB가 있습니다.")
    return len(required)


def _summary(files: dict, catalog_glbs: int) -> dict:
    return {"files": len(files), "bytes": sum(f["size"] for f in files.values()),
            "roots": dict(Counter(f["root"] for f in files.values())),
            "sqlite": sorted(key for key in files if key.casefold().endswith(_SQLITE)),
            "catalog_glbs": catalog_glbs}


def inventory(repo: Path, extras: dict[str, Path] | None = None) -> dict:
    """Return source counts and sizes without opening any database."""
    files = _scan(_roots(repo, extras))
    count = _catalog(repo / CATALOG, files)
    return _summary({key: {"size": f.size, "root": f.root} for key, f in files.items()}, count)


def _snapshot(source: Path, target: Path) -> None:
    """SQLite's online backup includes committed pages still in a WAL."""
    deadline = time.monotonic() + 600

    def progress(status, remaining, total):
        if time.monotonic() > deadline:
            raise TimeoutError(f"SQLite 백업 시간 초과입니다. {source}")

    target.touch(mode=0o600, exist_ok=False)
    with (closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as src,
          closing(sqlite3.connect(target.as_uri() + "?mode=rw", uri=True)) as dest):
        src.backup(dest, pages=1024, progress=progress)
        dest.execute("PRAGMA journal_mode=DELETE")


def _copy(source: Path, target: Path) -> str:
    digest = hashlib.sha256()
    with source.open("rb") as src, target.open("xb") as dest:
        while chunk := src.read(1024 * 1024):
            digest.update(chunk)
            dest.write(chunk)
    return digest.hexdigest()


def _check_files(folder: Path, files: dict) -> dict:
    _keys(files)
    disk = {p.relative_to(folder).as_posix(): p for p, _ in _walk(folder, source=False)}
    if disk.keys() != files.keys():
        raise ValueError("에셋 목록과 실제 파일 구성이 다릅니다.")
    for key, record in files.items():
        path = disk[key]
        root = _relative(record["root"])
        if not key.startswith(root + "/") or not (root in ROOTS or root == "var" or root.startswith("external/")):
            raise ValueError(f"에셋 루트가 올바르지 않습니다. {key}")
        with path.open("rb") as handle:
            if (os.fstat(handle.fileno()).st_size != record["size"]
                    or hashlib.file_digest(handle, "sha256").hexdigest() != record["sha256"]):
                raise ValueError(f"에셋 체크섬 불일치입니다. {key}")
        if key.casefold().endswith(_SQLITE):
            with closing(sqlite3.connect(path.as_uri() + "?immutable=1&mode=ro", uri=True)) as db:
                if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                    raise ValueError(f"SQLite 무결성 검사 실패입니다. {key}")
    return _summary(files, _catalog(folder / CATALOG, files))


def backup(repo: Path, destination: Path, extras: dict[str, Path] | None = None) -> dict:
    """Export into an unused directory and publish the manifest only after verification."""
    roots = _roots(repo, extras)
    target = _absolute(destination)
    _separate(target, (path for key, path in roots.items() if key != "var"))
    if target.is_relative_to(roots["var"]) and not _BACKUP_DIR.search(target.relative_to(roots["var"]).parts[0]):
        raise ValueError("var 내부에서는 전용 백업 폴더를 사용하세요. 예: var/cloud-backups")
    sources = _scan(roots)
    _catalog(repo / CATALOG, sources)
    target.mkdir(mode=0o700, parents=True, exist_ok=False)
    data = target / "data"
    data.mkdir(mode=0o700)
    files = {}
    for key, source in sources.items():
        path = data / key
        path.parent.mkdir(parents=True, exist_ok=True)
        if key.casefold().endswith(_SQLITE):
            _snapshot(source.path, path)
            with path.open("rb") as f:
                digest = hashlib.file_digest(f, "sha256").hexdigest()
        else:
            digest = _copy(source.path, path)
        files[key] = {"root": source.root, "size": path.stat().st_size, "sha256": digest}
    if _scan(roots) != sources:
        raise ValueError("백업 중 원본이 바뀌었습니다. 쓰기 작업을 멈추고 새 경로로 다시 시도하세요.")
    result = _check_files(data, files)
    with (target / "manifest.json").open("x", encoding="utf-8") as f:
        json.dump({"format": _SCHEMA, "files": files}, f, ensure_ascii=False, sort_keys=True, indent=2)
    return result


def _manifest(archive: Path) -> dict:
    path = _absolute(archive / "manifest.json")
    _absolute(archive / "data")
    document = json.loads(path.read_bytes())
    if document["format"] != _SCHEMA or not isinstance(document["files"], dict):
        raise ValueError("지원하는 에셋 백업 형식이 아닙니다.")
    return document["files"]


def verify(archive: Path) -> dict:
    """Check an archive offline, without the source PC or a running database."""
    return _check_files(_absolute(archive) / "data", _manifest(archive))


def restore(archive: Path, destination: Path) -> dict:
    """Validate before extraction, then independently inspect the restored tree."""
    archive, target = _absolute(archive), _absolute(destination)
    _separate(target, [archive])
    files = _manifest(archive)
    data = archive / "data"
    _check_files(data, files)
    target.mkdir(mode=0o700, parents=True, exist_ok=False)
    for key in files:
        path = target / key
        path.parent.mkdir(parents=True, exist_ok=True)
        _copy(data / key, path)
    return _check_files(target, files)
