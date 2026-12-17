"""Back up the database and the files reachable from the same snapshot."""

import argparse
import hashlib
import json
import ntpath
import os
import shutil
import subprocess
import uuid
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from sqlalchemy.engine import make_url

from .brand import SITE_NAME
from .layout_renders import render_directory
from .settings import Settings, load_settings
from .shared_designs import shared_filenames
from .storage import CHUNK_BYTES
from .workspaces import schema_name


@dataclass(frozen=True)
class FileRecord:
    size: int
    sha256: str


def _local(root: Path, key: str) -> Path:
    parts = key.split("/")
    if any(part in {"", ".", ".."} or "\\" in part or ntpath.isreserved(part) for part in parts):
        raise ValueError(f"상대 파일 경로를 확인하세요: {key!r}")
    path = root.joinpath(*parts).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError(f"저장소 밖 파일입니다: {key!r}")
    return path


def _copy(source: Path, destination: Path) -> FileRecord:
    destination.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    size = 0
    with source.open("rb") as inp, destination.open("xb") as out:
        before = os.fstat(inp.fileno())
        while chunk := inp.read(CHUNK_BYTES):
            out.write(chunk)
            digest.update(chunk)
            size += len(chunk)
        after = os.fstat(inp.fileno())
        if before.st_mtime_ns != after.st_mtime_ns or size != before.st_size or size != after.st_size:
            raise ValueError(f"복사 중 원본 파일이 변경되었습니다: {source.name}")
    return FileRecord(size, digest.hexdigest())


def _conninfo(settings: Settings) -> dict[str, str]:
    url = make_url(settings.database_url).set(drivername="postgresql")
    return conninfo_to_dict(url.render_as_string(hide_password=False))


def _pg(tool: str, params: dict[str, str], *args: str | Path) -> None:
    # libpq reads the password in the child environment, outside the command line.
    options = dict(params)
    env = dict(os.environ)
    if "password" in options:
        env["PGPASSWORD"] = options.pop("password")
    if "sslpassword" in options:
        raise ValueError("TLS 키 암호는 libpq 서비스 파일로 설정하세요.")
    command = [tool, "--no-password", "--dbname", make_conninfo(**options), *args]
    result = subprocess.run(command, env=env, check=False)
    if result.returncode:
        raise RuntimeError(f"{tool} 종료 코드 {result.returncode}")


def _json_file(path: Path):
    data = path.read_bytes()
    return json.loads(data), hashlib.sha256(data).hexdigest()


def _workspace_files(conn, storage: Path, workspace: uuid.UUID | None):
    schema = sql.Identifier(schema_name(workspace) if workspace else "public")

    def rows(query):
        return conn.execute(sql.SQL(query).format(schema=schema))

    def stored(key):
        _local(storage, key)
        if workspace and not key.startswith(f"workspaces/{workspace}/"):
            raise ValueError(f"조직 저장 경로가 일치하지 않습니다: {key}")
        return "storage/" + key

    for key, sha, meta in rows("SELECT uri, sha256, meta FROM {schema}.venue_asset"):
        yield stored(key), sha
        for field in ("display_key", "outline_key", "dxf_key", "draft_key"):
            if meta.get(field):
                yield stored(meta[field]), None
    for key, in rows("SELECT uri FROM {schema}.derived_artifact"):
        yield stored(key), None
    for key, sha in rows("SELECT input_uri, input_sha256 FROM {schema}.simulation_batch"):
        yield stored(key), sha
    for folder, in rows("SELECT trajectory_uri FROM {schema}.simulation_run WHERE trajectory_uri IS NOT NULL"):
        manifest = folder + "/manifest.json"
        bundle_key = stored(manifest)
        data, digest = _json_file(_local(storage, manifest))
        yield bundle_key, digest
        files = list(data["chunks"])
        if data.get("density"):
            files.append(data["density"]["file"])
        for name in files:
            yield stored(folder + "/" + name), None

    prefix = f"workspaces/{workspace}/" if workspace else ""
    if not _local(storage, prefix + "renders").is_dir():
        return
    for layout_id, revision, stops in rows("""
        SELECT layout_id, number, CASE WHEN jsonb_typeof(doc->'tour') = 'array'
            THEN jsonb_array_length(doc->'tour') ELSE 0 END FROM {schema}.layout_revision
    """):
        directories = [render_directory(layout_id, revision, False)]
        directories.extend(render_directory(layout_id, revision, True, stop) for stop in range(max(1, stops)))
        for directory in directories:
            image = prefix + directory + "/result.jpg"
            if _local(storage, image).is_file():
                # The renderer atomically publishes the JPEG before marking its quality.
                # Old JPEGs can be served without a marker, even on a host without Blender.
                for marker in _local(storage, image).parent.glob("quality-v*"):
                    version = marker.name.removeprefix("quality-v")
                    if version.isascii() and version.isdigit() and marker.is_file():
                        yield stored(prefix + directory + "/" + marker.name), None
                yield stored(image), None


def _references(conn, storage: Path, catalog: Path):
    """Yield bundle keys; uploaded assets and frozen simulation inputs carry DB hashes."""
    config, digest = _json_file(catalog / "catalog.json")
    yield "catalog/catalog.json", digest
    for entry in config["entries"]:
        if entry.get("enabled", True):
            _local(catalog, entry["glb"])
            yield "catalog/" + entry["glb"], None

    workspaces = [row[0] for row in conn.execute("SELECT id FROM public.gp_workspace")]
    for workspace in [None, *workspaces]:
        yield from _workspace_files(conn, storage, workspace)

    for share, workspace, document in conn.execute("SELECT id, workspace_id, snapshot FROM public.gp_shared_design"):
        folder = f"storage/workspaces/{workspace}/shares/{share}/"
        for name in sorted(set(shared_filenames(document))):
            yield folder + name, None


@contextmanager
def _new_directory(path: Path):
    # mkdir reserves this fresh path even when two operators choose the same name.
    path.mkdir(mode=0o700, parents=True, exist_ok=False)
    try:
        yield
    except BaseException:
        shutil.rmtree(path)
        raise


def _separate(destination: Path, *sources: Path) -> None:
    for source in sources:
        if destination.is_relative_to(source.resolve()) or source.resolve().is_relative_to(destination):
            raise ValueError("백업·복원 대상과 원본 폴더가 겹칩니다.")


def _freeze_restored_billing(conn) -> None:
    # Older backups predate the billing ledger. Pending orders from a restored snapshot
    # may have settled since the snapshot, even if its dispatch marker was still empty.
    if not conn.execute("SELECT to_regclass('public.gp_subscription')").fetchone()[0]:
        return
    conn.execute("""UPDATE public.gp_billing_attempt SET status = 'uncertain' WHERE status = 'pending'""")
    conn.execute("""UPDATE public.gp_billing_invoice SET status = 'uncertain' WHERE status = 'pending'""")
    conn.execute("""
        UPDATE public.gp_subscription AS s
           SET state = CASE
                 WHEN EXISTS (SELECT 1 FROM public.gp_billing_invoice i
                              WHERE i.agreement_id = s.agreement_id AND i.status = 'uncertain') THEN 'past_due'
                 WHEN s.state = 'active' AND s.paid_through > CURRENT_TIMESTAMP THEN 'active'
                 ELSE 'ended' END,
               billing_ref = NULL, next_action_at = NULL, cancel_at_end = TRUE
    """)


def backup(settings: Settings, destination: Path) -> dict[str, FileRecord]:
    target = destination.resolve()
    _separate(target, settings.storage_dir, settings.prop_catalog_dir)
    params = _conninfo(settings)
    files = {}
    with _new_directory(target), psycopg.connect(**params) as conn:
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        snapshot, instant = conn.execute("SELECT pg_export_snapshot(), transaction_timestamp()").fetchone()
        dump = target / "database.dump"
        _pg("pg_dump", params, "--format=custom", "--snapshot", snapshot, "--file", dump)
        with dump.open("rb") as handle:
            files[dump.name] = FileRecord(dump.stat().st_size, hashlib.file_digest(handle, "sha256").hexdigest())
        for key, expected in _references(conn, settings.storage_dir, settings.prop_catalog_dir):
            if key not in files:
                group, relative = key.split("/", 1)
                root = settings.storage_dir if group == "storage" else settings.prop_catalog_dir
                files[key] = _copy(_local(root, relative), _local(target, key))
            if expected and files[key].sha256 != expected:
                raise ValueError(f"원본 체크섬 불일치: {key}")
        manifest = {"format": 1, "snapshot_at": instant.isoformat(),
                    "files": {key: asdict(record) for key, record in sorted(files.items())}}
        # An interrupted copy never appears ready to restore.
        pending = target / "manifest.pending"
        pending.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
        pending.rename(target / "manifest.json")
    return files


def _records(source: Path) -> dict[str, FileRecord]:
    manifest = json.loads((source / "manifest.json").read_bytes())
    if manifest["format"] != 1 or not {"database.dump", "catalog/catalog.json"} <= manifest["files"].keys():
        raise ValueError(f"지원하는 {SITE_NAME} 통합 백업이 아닙니다.")
    files = {}
    for key, record in manifest["files"].items():
        if key != "database.dump" and not key.startswith(("storage/", "catalog/")):
            raise ValueError(f"지원하지 않는 백업 파일: {key}")
        files[key] = FileRecord(**record)
    return files


def verify(backup_dir: Path) -> dict[str, FileRecord]:
    """Read back each archived byte, without connecting to a live database."""
    files = _records(backup_dir)
    for key, record in files.items():
        with _local(backup_dir, key).open("rb") as handle:
            if os.fstat(handle.fileno()).st_size != record.size or (
                hashlib.file_digest(handle, "sha256").hexdigest() != record.sha256
            ):
                raise ValueError(f"백업 체크섬 불일치: {key}")
    return files


def restore(settings: Settings, backup_dir: Path, database: str, destination: Path,
            *, owner: str | None = None) -> dict[str, FileRecord]:
    if not database or len(database.encode("utf-8")) > 63:
        raise ValueError("새 PostgreSQL DB 이름은 1~63바이트여야 합니다.")
    source, target = backup_dir.resolve(), destination.resolve()
    _separate(target, source, settings.storage_dir, settings.prop_catalog_dir)
    files = _records(source)
    params = _conninfo(settings)
    temporary_db = "gp_restore_" + uuid.uuid4().hex
    temporary_id = sql.Identifier(temporary_db)
    with psycopg.connect(**params, autocommit=True) as admin:
        if admin.execute("SELECT 1 FROM pg_database WHERE datname = %s", (database,)).fetchone():
            raise ValueError(f"이미 존재하는 DB입니다: {database}")
        with _new_directory(target):
            (target / "storage").mkdir()
            for key, record in files.items():
                if _copy(_local(source, key), _local(target, key)) != record:
                    raise ValueError(f"백업 체크섬 불일치: {key}")
            owner_clause = sql.SQL(" OWNER {}").format(sql.Identifier(owner)) if owner else sql.SQL("")
            admin.execute(sql.SQL("CREATE DATABASE {} TEMPLATE template0{}").format(temporary_id, owner_clause))
            try:
                restored = {**params, "dbname": temporary_db}
                role_args = ["--role", owner] if owner else []
                _pg("pg_restore", restored, "--single-transaction", "--exit-on-error", "--no-owner", "--no-acl",
                    *role_args, target / "database.dump")
                referenced = {"database.dump"}
                with psycopg.connect(**restored) as conn:
                    if owner:
                        conn.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(owner)))
                    for key, expected in _references(conn, target / "storage", target / "catalog"):
                        if key not in files or (expected and files[key].sha256 != expected):
                            raise ValueError(f"복원 DB가 참조한 파일을 검증하지 못했습니다: {key}")
                        referenced.add(key)
                    # A backup predates some logouts and single-use code redemptions.
                    # Invalidate these credentials on the private restore target before cutover.
                    conn.execute("DELETE FROM public.gp_login_session")
                    conn.execute("DELETE FROM public.gp_invitation")
                    if conn.execute("SELECT to_regclass('public.gp_mail_challenge')").fetchone()[0]:
                        conn.execute("DELETE FROM public.gp_mail_challenge")
                    _freeze_restored_billing(conn)
                    if conn.execute("""SELECT 1 FROM information_schema.columns
                                       WHERE table_schema='public' AND table_name='gp_account'
                                       AND column_name='recovery_code_digest'""").fetchone():
                        conn.execute("UPDATE public.gp_account SET recovery_code_digest = NULL WHERE recovery_code_digest IS NOT NULL")
                if referenced != files.keys():
                    raise ValueError("백업 명세에 복원 DB·카탈로그에서 참조하지 않는 파일이 있습니다.")
                (target / "database.dump").unlink()
            except BaseException:
                admin.execute(sql.SQL("DROP DATABASE {}").format(temporary_id))
                raise
        # Once the server receives the rename, a disconnect can hide a successful
        # commit. Keep the verified files until the database name is confirmed.
        try:
            admin.execute(sql.SQL("ALTER DATABASE {} RENAME TO {}").format(temporary_id, sql.Identifier(database)))
        except (psycopg.errors.DuplicateDatabase, psycopg.errors.UniqueViolation):
            admin.execute(sql.SQL("DROP DATABASE {}").format(temporary_id))
            shutil.rmtree(target)
            raise
        except psycopg.Error as error:
            raise RuntimeError(
                f"DB 이름 적용을 확인하세요 ({temporary_db} → {database}). 복원 파일은 {target}에 보존했습니다. {error}"
            ) from error
    return files


def main() -> None:
    parser = argparse.ArgumentParser(description=f"{SITE_NAME} DB·파일 통합 백업 및 새 환경 복원")
    sub = parser.add_subparsers(dest="action", required=True)
    save = sub.add_parser("backup", help="새 폴더에 백업 생성")
    save.add_argument("destination", type=Path)
    check = sub.add_parser("verify", help="DB 접속 없이 백업 파일 크기와 체크섬 검증")
    check.add_argument("backup_dir", type=Path)
    load = sub.add_parser("restore", help="백업을 새 DB와 새 폴더로 복원")
    load.add_argument("backup_dir", type=Path)
    load.add_argument("--database", required=True, help="새로 생성할 DB 이름")
    load.add_argument("--owner", help="복원된 DB와 테이블을 소유할 기존 서비스 역할 (복원 계정에 SET ROLE 권한 필요)")
    load.add_argument("--destination", required=True, type=Path, help="storage·catalog를 담을 새 폴더")
    args = parser.parse_args()
    try:
        if args.action == "verify":
            records = verify(args.backup_dir)
        elif args.action == "backup":
            records = backup(load_settings(), args.destination)
        else:
            records = restore(load_settings(), args.backup_dir, args.database, args.destination, owner=args.owner)
    except (OSError, TypeError, ValueError, KeyError, RuntimeError, psycopg.Error) as error:
        parser.exit(1, f"{args.action} 실패: {error}\n")
    print(f"{args.action} 완료 · 파일 {len(records)}개 · {sum(record.size for record in records.values())}바이트")


if __name__ == "__main__":
    main()
