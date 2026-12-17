"""DreyfussLab offline backup and an isolated restore drill. Never replace source data."""
import argparse
import hashlib
import json
import os
import re
import sys
from datetime import UTC, datetime
from pathlib import Path

from psycopg import Error
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from tools import cloud_assets, cloud_docker, cloud_history, cloud_local, cloud_postgres

REPO = Path(__file__).resolve().parents[1]
FORMAT = "dreyfusslab-backup-v1"


def _new(path: Path, *sources: Path):
    path = path.expanduser().resolve()
    for source in (REPO, *sources):
        source = source.resolve()
        if source.is_relative_to(path) or path.is_relative_to(source):
            raise ValueError("작업 폴더 및 원본과 분리된 새 경로를 사용하세요.")
    path.mkdir(mode=0o700, parents=True, exist_ok=False)
    return path


def _write(path: Path, data):
    pending = path.with_suffix(".pending")
    with pending.open("x", encoding="utf8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2)
        handle.flush()
        os.fsync(handle.fileno())
    if path.exists():
        raise FileExistsError(path)
    pending.rename(path)


def _hash(path: Path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def _manifests(archive: Path) -> dict:
    folders = [archive / x for x in ("assets", "history", "offline")]
    for db in sorted((archive / "databases").iterdir()):
        if not re.fullmatch("[a-zA-Z0-9_-]+", db.name):
            raise ValueError("DB 디렉터리 이름을 확인하세요.")
        folders.append(db)
    return {p.relative_to(archive).as_posix(): _hash(p / "manifest.json") for p in folders}


def _sources(extra: list[str], db_env: list[str]):
    assets, databases = {}, {}
    for value in extra:
        name, sep, path = value.partition("=")
        if not sep or not path or name in assets or name == "docker-files":
            raise ValueError("추가 자료는 서로 다른 이름=경로 형식으로 지정하세요.")
        assets[name] = Path(path).expanduser().absolute()
    for env in ("EDT_STORAGE_DIR", "EDT_PLACE_INDEX", "EDT_PROP_CATALOG_DIR"):
        if not os.environ.get(env):
            continue
        path = Path(os.environ[env]).expanduser().absolute()
        if not any(path.resolve().is_relative_to(REPO / root) for root in cloud_assets.ROOTS):
            if env in assets and assets[env] != path:
                raise ValueError(f"{env} 경로가 다릅니다.")
            assets[env] = path
    if os.environ.get("EDT_DATABASE_URL") and "EDT_DATABASE_URL" not in db_env:
        raise ValueError("별도 DB 주소가 설정돼 있습니다. 확인 후 --database-env EDT_DATABASE_URL을 지정하세요.")
    for key in db_env:
        if not re.fullmatch("[A-Z][A-Z0-9_]*", key) or not os.environ.get(key) or key in databases:
            raise ValueError("DB 환경변수 이름을 확인하세요.")
        dsn = os.environ[key].replace("postgresql+psycopg://", "postgresql://", 1)
        try:
            params = conninfo_to_dict(dsn)
        except (TypeError, ValueError, Error):
            raise ValueError("DB 연결 설정을 확인하세요.") from None
        if params.get("host") not in ("127.0.0.1", "::1", "localhost") or not params.get("dbname") \
                or set(params) - {"host", "port", "dbname", "user", "password", "sslmode"}:
            raise ValueError("별도 DB는 로컬 호스트 및 명시된 DB 이름이 필요합니다.")
        if key == "EDT_DATABASE_URL" and os.getenv("EDT_DATABASE_PASSWORD_FILE"):
            password = Path(os.environ["EDT_DATABASE_PASSWORD_FILE"]).read_text(encoding="utf8").rstrip("\r\n")
            dsn = make_conninfo(dsn, password=password)
        databases[key] = (dsn, params["dbname"])
    return assets, databases


def capture(target: Path, extra: list[str], db_env: list[str], no_docker: bool) -> Path:
    assets, databases = _sources(extra, db_env)
    plan = {} if no_docker else cloud_docker.discover()
    cold = cloud_local.discover(REPO)
    cloud_assets.inventory(REPO, assets)
    root = _new(target, *assets.values())
    archive, scratch = root / "archive", root / "scratch"
    db = archive / "databases"
    db.mkdir(mode=0o700, parents=True)
    scratch.mkdir(mode=0o700)
    if plan:
        assets["docker-files"] = scratch / "docker-files"
        cloud_docker.capture(plan, db, assets["docker-files"], cloud_postgres.backup_docker_cluster)
    for key, (dsn, name) in databases.items():
        cloud_postgres.backup_cluster(db / ("custom-" + key), dsn, databases=[name])
    cloud_local.capture(REPO, cold, archive / "offline", scratch, db)
    print("기존 DB 백업 묶음 확인", flush=True)
    bundles = cloud_history.discover(REPO)
    cloud_history.capture(REPO, bundles, archive / "history")
    print("에셋 및 SQLite 복사", flush=True)
    cloud_assets.backup(REPO, archive / "assets", assets)
    if cloud_history.discover(REPO) != bundles or cloud_local.discover(REPO) != cold:
        raise ValueError("백업 중 로컬 DB 또는 과거 백업 목록이 변경됐습니다.")
    if not no_docker and cloud_docker.discover() != plan:
        raise ValueError("Docker 구성이 변경됐습니다.")
    expected = set(plan) | {"custom-" + key for key in databases}
    if REPO / "var/joinus-server/pg" in cold:
        expected.add("joinus-server")
    if {p.name for p in db.iterdir()} != expected:
        raise ValueError("DB 백업 대상이 일치하지 않습니다.")
    _write(archive / "index.json", {"format": FORMAT, "timestamp": datetime.now(UTC).isoformat(),
                                   "docker_scanned": not no_docker, "manifests": _manifests(archive)})
    return archive


def _check_index(archive: Path):
    expected = {"index.json", "assets", "offline", "history", "databases"}
    if {p.name for p in archive.iterdir()} != expected:
        raise ValueError("백업 구성 또는 인덱스가 누락되거나 변경됐습니다.")
    for path in [*archive.iterdir(), *(archive / "databases").iterdir()]:
        if path.is_junction() or path.is_symlink():
            raise ValueError("백업 항목은 링크일 수 없습니다.")
    index = json.loads((archive / "index.json").read_bytes())
    if index["format"] != FORMAT or _manifests(archive) != index["manifests"]:
        raise ValueError("백업 목록 또는 구성별 체크섬이 변경됐습니다.")
    return index


def inspect(archive: Path, destination: Path | None = None) -> dict:
    archive = archive.expanduser().resolve(strict=True)
    index = _check_index(archive)
    digest = _hash(archive / "index.json")
    out = _new(destination, archive) if destination is not None else None
    report = {"index_sha256": digest, "docker_scanned": index["docker_scanned"], "databases": {}}
    for folder in sorted((archive / "databases").iterdir()):
        print(f"DB {'복원' if out else '검사'} · {folder.name}", flush=True)
        if out:
            result = cloud_postgres.restore_cluster(folder, out / "databases" / folder.name)
            report["databases"][folder.name] = result["databases"]
        else:
            manifest = cloud_postgres.verify_cluster(folder)
            report["databases"][folder.name] = [entry["name"] for entry in manifest["databases"]]
    print("오프라인 PG 및 기존 백업 묶음 확인", flush=True)
    report["offline"] = cloud_local.verify(archive / "offline", out / "offline" if out else None)
    report["history"] = cloud_history.verify(archive / "history", out / "history" if out else None)
    print("3D 에셋 및 SQLite 확인", flush=True)
    report["assets"] = (cloud_assets.restore(archive / "assets", out / "assets") if out
                        else cloud_assets.verify(archive / "assets"))
    if _check_index(archive) != index or _hash(archive / "index.json") != digest:
        raise ValueError("검사 중 백업이 변경됐습니다.")
    report["completed_at"] = datetime.now(UTC).isoformat()
    if out:
        _write(out / "verified.json", report)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="action", required=True)
    for action in ("inventory", "run", "verify", "restore"):
        command = subs.add_parser(action)
        if action in {"inventory", "run"}:
            command.add_argument("--extra", action="append", default=[], metavar="NAME=PATH")
            command.add_argument("--database-env", action="append", default=[], metavar="VARIABLE")
            command.add_argument("--no-docker", action="store_true", help="Docker 백업 범위 제외")
        else:
            command.add_argument("archive", type=Path)
        if action in {"run", "restore"}:
            command.add_argument("--destination", type=Path, required=action == "restore",
                                 help="존재하지 않는 새 폴더 경로")
    args = parser.parse_args(argv)
    if args.action == "inventory":
        assets, databases = _sources(args.extra, args.database_env)
        info = {"offline": [p.relative_to(REPO).as_posix() for p in cloud_local.discover(REPO)],
                "docker": None if args.no_docker else sorted(cloud_docker.discover()),
                "custom": sorted(databases), "history": len(cloud_history.discover(REPO)),
                "assets": cloud_assets.inventory(REPO, assets)}
        print(json.dumps(info, indent=2, ensure_ascii=False))
        return
    if args.action == "run":
        target = args.destination or Path.home() / "DreyfussLab-Backups" / datetime.now().strftime("%Y%m%d-%H%M%S")
        print(f"백업 경로 · {target}", flush=True)
        archive = capture(target, args.extra, args.database_env, args.no_docker)
        destination = archive.parent / "restored"
    else:
        archive = args.archive
        destination = args.destination if args.action == "restore" else None
    report = inspect(archive, destination)
    print(json.dumps({"database_count": sum(map(len, report["databases"].values())),
                      "docker_scanned": report["docker_scanned"], "offline_count": len(report["offline"]),
                      "history_count": len(report["history"]), "files": report["assets"]["files"],
                      "bytes": report["assets"]["bytes"], "sqlite": len(report["assets"]["sqlite"]),
                      "catalog_glbs": report["assets"]["catalog_glbs"], "index_sha256": report["index_sha256"],
                      "restore_report": str(destination / "verified.json") if destination else None}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError) as exc:
        print(f"실패 · {exc}", file=sys.stderr)
        sys.exit(1)
    except Error:
        sys.exit("PostgreSQL 접근 실패 · 로컬 접속 설정과 권한을 확인하세요.")
