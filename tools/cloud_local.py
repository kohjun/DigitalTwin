"""Cold copies of local PostgreSQL directories. Never start or edit the original data."""
import hashlib
import json
import os
import shutil
import socket
import stat
import subprocess
import tarfile
from contextlib import contextmanager
from pathlib import Path

import psycopg
from psycopg.conninfo import make_conninfo

from tools.cloud_postgres import backup_cluster


def _fail(exc):
    raise exc


def _plain(path: Path):
    info = path.lstat()
    if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)) or path.is_junction():
        raise ValueError(f"링크나 장치 파일을 백업하지 않습니다. {path}")
    return info


def discover(repo: Path) -> list[Path]:
    """Only PG clusters inside this project. Never scan system PostgreSQL instances."""
    found = []
    if not (repo / "var").exists():
        return found
    _plain(repo / "var")
    for name, dirs, files in os.walk(repo / "var", onerror=_fail):
        path = Path(name)
        dirs[:] = [k for k in dirs if k not in {"node_modules", "venv", ".venv", ".git", ".next", "site-packages"}
                   and not (path / k).is_junction() and not (path / k).is_symlink()]
        if path == repo / "var":
            dirs[:] = [k for k in dirs if not k.startswith("test-cloud-postgres-")]
        if "PG_VERSION" in files and "global" in dirs:
            _plain(path)
            found.append(path)
            dirs.clear()
    return sorted(found)


def _offline(pg: Path):
    state = subprocess.run(["pg_ctl", "-D", str(pg), "status"], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, check=False, timeout=15)
    if state.returncode != 3:
        raise RuntimeError(f"먼저 이 프로젝트의 PostgreSQL을 정상 종료하세요. {pg}")
    if any((pg / marker).exists() for marker in ("standby.signal", "recovery.signal", "backup_label")):
        raise ValueError("복구 중인 클러스터는 오프라인 복사 대상으로 사용할 수 없습니다.")
    if list((pg / "pg_tblspc").iterdir()):
        raise ValueError("외부 테이블스페이스는 별도 백업이 필요합니다.")


def _snapshot(pg: Path) -> dict:
    records = {}
    for folder, dirs, files in os.walk(pg, onerror=_fail):
        for key in sorted(dirs + files):
            item = Path(folder) / key
            rel = item.relative_to(pg).as_posix()
            # Old lock files are never replayed on the recovery machine.
            s = _plain(item)
            if rel not in {"postmaster.pid", "postmaster.opts"}:
                records[rel] = (s.st_mode, s.st_size, s.st_mtime_ns)
    return records


def _fingerprint(file: Path) -> str:
    with file.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def _pack(pg: Path, target: Path):
    _offline(pg)
    before = _snapshot(pg)
    with tarfile.open(target, "x:") as archive:
        for key in sorted(before):
            archive.add(pg / key, arcname=key, recursive=False)
    _offline(pg)
    if before != _snapshot(pg):
        raise ValueError("백업하는 동안 로컬 DB가 변경되었습니다.")


def _extract(file: Path, pg: Path):
    pg.mkdir(mode=0o700, parents=True, exist_ok=False)
    with tarfile.open(file, "r:") as archive:
        for member in archive:
            if not (member.isfile() or member.isdir()) or any(
                name in {"", ".", ".."} or "\\" in name or ":" in name for name in member.name.split("/")
            ):
                raise ValueError("잘못된 DB 복원 항목입니다.")
            target = pg / member.name
            if member.isdir():
                target.mkdir(mode=0o700)
            else:
                with archive.extractfile(member) as src, target.open("xb") as dst:
                    shutil.copyfileobj(src, dst, 1024 * 1024)


@contextmanager
def _start_copy(pg: Path, *, login: bool):
    # A listener is required even for a recovery drill. Accept no logins
    # except an existing Joinus SCRAM credential when creating its dump.
    if any(line.strip() and not line.lstrip().startswith("#")
           for line in (pg / "postgresql.auto.conf").read_text(encoding="utf8").splitlines()):
        raise ValueError("복제본의 PostgreSQL 추가 설정을 확인하세요.")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    config = pg / "cloud-check.conf"
    with (pg / "cloud-hba.conf").open("x", encoding="ascii") as access:
        if login:
            access.write("host all edt 127.0.0.1/32 scram-sha-256\n")
        access.write("host all all 127.0.0.1/32 reject\n")
    with config.open("x", encoding="utf8") as out:
        out.write("listen_addresses = '127.0.0.1'\nhba_file = 'cloud-hba.conf'\n")
        out.write(f"unix_socket_directories = ''\nport = {port}\n")
    ctl = ["pg_ctl", "-D", str(pg), "-w", "-t", "60"]
    log = pg.parent / "recovery.log"
    subprocess.run([*ctl, "-l", str(log), "-o", "-c config_file=cloud-check.conf", "start"],
                   cwd=pg, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    try:
        yield port
    finally:
        subprocess.run([*ctl, "-m", "fast", "stop"], check=True, stdout=subprocess.DEVNULL)


def capture(repo: Path, sources: list[Path], folder: Path, scratch: Path, databases: Path) -> dict:
    """Keep pristine cold images for old QA clusters and a portable Joinus dump."""
    folder.mkdir(mode=0o700)
    entries = {}
    for i, pg in enumerate(sources, 1):
        key = f"{i:03d}.tar"
        target = folder / key
        print(f"PostgreSQL · {pg.relative_to(repo)}", flush=True)
        _pack(pg, target)
        entries[key] = {"origin": pg.relative_to(repo).as_posix(), "sha256": _fingerprint(target)}
        if pg == repo / "var/joinus-server/pg":
            clone = scratch / "joinus" / "pg"
            _extract(target, clone)
            with _start_copy(clone, login=True) as port:
                dsn = make_conninfo(host="127.0.0.1", port=port, user="edt", dbname="postgres",
                                    password=(pg.parent / "password").read_text(encoding="utf8").strip())
                with psycopg.connect(dsn, connect_timeout=5) as conn:
                    if not clone.samefile(conn.execute("SHOW data_directory").fetchone()[0]):
                        raise RuntimeError("조인어스 백업 대상 확인 실패")
                backup_cluster(databases / "joinus-server", dsn)
    if discover(repo) != sources:
        raise ValueError("백업 중 데이터베이스 목록이 변경됐습니다.")
    with (folder / "manifest.json").open("x", encoding="utf8") as f:
        json.dump(entries, f, indent=2)
    return entries


def verify(folder: Path, restore: Path | None = None) -> dict:
    entries = json.loads((folder / "manifest.json").read_bytes())
    expected = {f"{i:03d}.tar" for i in range(1, len(entries) + 1)}
    if set(entries) != expected or {f.name for f in folder.iterdir()} != expected | {"manifest.json"}:
        raise ValueError("오프라인 클러스터 목록이 다릅니다.")
    for key, info in entries.items():
        file = folder / key
        _plain(file)
        if _fingerprint(file) != info["sha256"]:
            raise ValueError(f"로컬 DB 체크섬 불일치 {key}")
        if restore is not None:
            print(f"오프라인 복원 · {key}", flush=True)
            pg = restore / file.stem / "pg"
            _extract(file, pg)
            with _start_copy(pg, login=False):
                pass  # pg_ctl -w waits for completed WAL recovery and readiness.
    return entries
