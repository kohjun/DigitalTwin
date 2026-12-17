"""Private project database backups and isolated PostgreSQL restore rehearsals.

Pass a dedicated project cluster or explicitly select its database names. Local
Joinus uses the database named postgres, which must not be skipped. Only restore
trusted dumps: pg_restore executes the SQL supplied by the source database.
"""

import hashlib
import json
import os
import re
import secrets
import socket
import subprocess
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

from psycopg import Error, sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

_PSQL = ("-X", "-qAt", "--no-password", "--set=ON_ERROR_STOP=on")
_OWNER = "dreyfuss_check"
_BEGIN = b"""
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL row_security = off;
"""
_SNAPSHOT = b"""
SELECT json_build_object('id', pg_export_snapshot(), 'name', current_database(),
    'snapshot_at', transaction_timestamp(), 'server_version', current_setting('server_version_num')::int);
"""
# Count child tables separately using ONLY, including every workspace schema.
# Identifier quoting is done on the server, even for identifiers with spaces.
_COUNTS = rb"""
SELECT format(
  'SELECT json_build_object(''schema'', %L, ''name'', %L, ''rows'', count(*)) FROM ONLY %I.%I',
  n.nspname, c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
\gexec
ROLLBACK;
"""
_DATABASES = b"""
SELECT json_build_object('name', datname, 'connectable', datallowconn)
FROM pg_catalog.pg_database WHERE NOT datistemplate;
"""


def _tool(name: str, pg_bin: Path | None) -> str:
    if pg_bin is None:
        return name
    return str(Path(pg_bin) / (name + (".exe" if os.name == "nt" else "")))


def _env() -> dict[str, str]:
    # Never inherit a PGHOSTADDR, service, or connection option pointing a
    # restore at a different server. Pass passwords only to the database tools.
    return {k: v for k, v in os.environ.items() if not k.upper().startswith("PG")}


def _run(tool: str, command: list[str], env: dict[str, str], *, data=None, output=subprocess.PIPE):
    try:
        result = subprocess.run(command, input=data, env=env, stdout=output, stderr=subprocess.DEVNULL,
                                check=False, **({"stdin": subprocess.DEVNULL} if data is None else {}))
    except OSError:
        raise RuntimeError(f"{tool} 실행 파일과 권한을 확인하세요.") from None
    if result.returncode:
        raise RuntimeError(f"{tool} 종료 코드 {result.returncode}. 연결·버전·실행 권한을 확인하세요.")
    return result.stdout


@dataclass(frozen=True, repr=False)
class _Client:
    pg_bin: Path | None = None
    params: dict = field(default_factory=dict)
    container: str | None = None
    docker: str = "docker"
    readonly: bool = True

    def command(self, name: str, database: str, *args: str):
        env = _env()
        settings = {"PGCONNECT_TIMEOUT": "15", "PGCLIENTENCODING": "UTF8"}
        if self.readonly:
            settings["PGOPTIONS"] = "-c default_transaction_read_only=on"
        params = {**self.params, "dbname": database}
        if "password" in params:
            settings["PGPASSWORD"] = params.pop("password")
        # libpq conninfo handles unusual database names without treating them
        # as a second connection URL. Never put a password in this argument.
        connection = ["--dbname", make_conninfo(**params)]
        if self.container:
            prefix = [self.docker, "exec", "-i"]
            for key, value in settings.items():
                prefix.extend(["--env", f"{key}={value}"])
            prefix.extend([self.container, name])
        else:
            prefix = [_tool(name, self.pg_bin)]
            env.update(settings)
        return [*prefix, *connection, *args], env

    def query(self, database: str, script: bytes):
        command, env = self.command("psql", database, *_PSQL)
        return _run("psql", command, env, data=script)


def _json(line: bytes):
    try:
        return json.loads(line)
    except (ValueError, UnicodeError):
        raise RuntimeError("PostgreSQL 응답을 확인할 수 없습니다. DB 접속 및 도구 버전을 확인하세요.") from None


def _counts(data: bytes):
    return sorted((_json(line) for line in data.splitlines()), key=lambda row: (row["schema"], row["name"]))


def _fingerprint(path: Path):
    with path.open("rb") as handle:
        return {"size": os.fstat(handle.fileno()).st_size, "sha256": hashlib.file_digest(handle, "sha256").hexdigest()}


def _dump(client: _Client, database: str, path: Path):
    # Keep the exporting transaction open until pg_dump has finished reading
    # its snapshot. psql works for a Docker socket with no published TCP port.
    command, env = client.command("psql", database, *_PSQL)
    with subprocess.Popen(command, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as session:
        session.stdin.write(_BEGIN + _SNAPSHOT)
        session.stdin.flush()
        snapshot = _json(session.stdout.readline())
        if snapshot["name"] != database:
            raise RuntimeError("요청한 DB와 실제 DB가 다릅니다.")
        dump, dump_env = client.command(
            "pg_dump", database, "--no-password", "--format=custom", "--snapshot", snapshot.pop("id")
        )
        with path.open("xb") as handle:
            _run("pg_dump", dump, dump_env, output=handle)
        data, _ = session.communicate(_COUNTS)
        if session.returncode:
            raise RuntimeError(f"원본 테이블 검사 실패 (psql 종료 코드 {session.returncode})")
    return {**snapshot, "file": path.name, **_fingerprint(path), "tables": _counts(data)}


def _inventory(client: _Client, selected: list[str] | None):
    rows = client.query(client.params.get("dbname", "postgres"), _DATABASES)
    names = {entry["name"]: entry["connectable"] for entry in map(_json, rows.splitlines())}
    chosen = sorted(names if selected is None else selected)
    if not chosen or len(set(chosen)) != len(chosen) or any(not names.get(name) for name in chosen):
        raise ValueError("백업할 DB 목록이 비어 있거나 중복, 누락 또는 접속 불가한 DB가 있습니다.")
    return chosen


def _backup(destination: Path, client: _Client, databases: list[str] | None):
    target = Path(destination)
    target.mkdir(mode=0o700, parents=True, exist_ok=False)
    names = _inventory(client, databases)
    entries = [_dump(client, name, target / f"{index:04d}.dump") for index, name in enumerate(names, 1)]
    if names != _inventory(client, databases):
        raise RuntimeError("백업 중 DB 목록이 변경됐습니다. 새 경로에 다시 백업하세요.")
    manifest = {"format": 1, "databases": entries}
    pending = target / "manifest.pending"
    with pending.open("x", encoding="utf-8") as out:
        json.dump(manifest, out, ensure_ascii=False, indent=2)
    pending.rename(target / "manifest.json")
    return manifest


def backup_cluster(destination: Path, dsn: str, *, databases: list[str] | None = None,
                   pg_bin: Path | None = None) -> dict:
    """Export all non-template databases of a dedicated project cluster or an explicit subset."""
    try:
        params = conninfo_to_dict(dsn.replace("postgresql+psycopg://", "postgresql://", 1))
    except (TypeError, ValueError, Error):
        raise ValueError("PostgreSQL 연결 문자열을 확인하세요.") from None
    if not params or "sslpassword" in params:
        raise ValueError("연결 정보를 지정하고 TLS 암호는 연결 문자열에서 제외하세요.")
    return _backup(destination, _Client(pg_bin, params), databases)


def backup_docker_cluster(destination: Path, container: str, *, user: str = "postgres",
                          databases: list[str] | None = None, docker: str = "docker") -> dict:
    """Use a trusted local Unix socket inside the project's PostgreSQL container."""
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", container):
        raise ValueError("PostgreSQL 컨테이너 이름을 확인하세요.")
    return _backup(destination, _Client(params={"user": user}, container=container, docker=docker), databases)


def _regular(path: Path):
    if path.is_symlink() or path.is_junction() or not path.is_file():
        raise ValueError("일반 파일이 아닌 백업 항목이 있습니다.")
    return path


def verify_cluster(source: Path, *, pg_bin: Path | None = None) -> dict:
    """Verify file set, checksums and archive TOCs, without opening a database."""
    root = Path(source)
    if root.is_symlink() or root.is_junction():
        raise ValueError("백업 경로가 링크입니다.")
    manifest = _json(_regular(root / "manifest.json").read_bytes())
    entries = manifest.get("databases")
    if manifest.get("format") != 1 or not isinstance(entries, list) or not entries:
        raise ValueError("PostgreSQL 백업 형식 또는 DB 목록을 확인하세요.")
    names = set()
    expected = {"manifest.json"}
    for index, entry in enumerate(entries, 1):
        name = entry["name"]
        filename = f"{index:04d}.dump"
        if (not name or len(name.encode("utf-8")) > 63 or name in names or name in {"template0", "template1"}
                or "\x00" in name or entry["file"] != filename or not isinstance(entry["tables"], list)):
            raise ValueError("DB 이름 또는 백업 파일 목록이 올바르지 않습니다.")
        names.add(name)
        expected.add(filename)
        path = _regular(root / filename)
        if _fingerprint(path) != {"size": entry["size"], "sha256": entry["sha256"]}:
            raise ValueError(f"DB 백업 크기 또는 체크섬 불일치 ({filename})")
        _run("pg_restore", [_tool("pg_restore", pg_bin), "--list", str(path)], _env(), output=subprocess.DEVNULL)
    if expected != {item.name for item in root.iterdir()}:
        raise ValueError("백업 목록과 실제 파일이 다릅니다.")
    return manifest


@contextmanager
def _isolated(target: Path, pg_bin: Path | None):
    target.mkdir(mode=0o700, parents=True, exist_ok=False)
    pg = target / "pg"
    password = secrets.token_hex(32)
    secret = target / "password"
    with os.fdopen(os.open(secret, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as out:
        out.write(password)
    _run("initdb", [_tool("initdb", pg_bin), "-D", str(pg), "-U", _OWNER, "--auth=scram-sha-256",
                    "--pwfile", str(secret), "-E", "UTF8", "--locale=C"], _env())
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    with (pg / "postgresql.auto.conf").open("a", encoding="utf-8") as out:
        out.write(f"\nlisten_addresses='127.0.0.1'\nport={port}\nunix_socket_directories=''\n")
    control = [_tool("pg_ctl", pg_bin), "-D", str(pg), "-w"]
    # pg_ctl children inherit its stdout handle on Windows. A capture pipe
    # would remain open after startup while the server is running.
    _run("pg_ctl start", [*control, "-l", str(target / "postgres.log"), "start"], _env(),
         output=subprocess.DEVNULL)
    try:
        client = _Client(pg_bin, {"user": _OWNER, "password": password,
                                  "host": "127.0.0.1", "port": str(port)}, readonly=False)
        actual = client.query("postgres", b"SHOW data_directory;\n").decode("utf-8").strip()
        if not pg.samefile(actual):
            raise RuntimeError("복원 전용 PostgreSQL 서버의 경로가 다릅니다.")
        yield client
    finally:
        _run("pg_ctl stop", [*control, "-m", "fast", "stop"], _env())


def restore_cluster(source: Path, destination: Path, *, pg_bin: Path | None = None) -> dict:
    """Rehearse recovery in a new, stopped-on-exit, local-only PostgreSQL cluster.

    No live target, deletion, role, ACL, or tablespace is used. Do not expose
    this rehearsal instance as the application (it includes original sessions).
    """
    origin, target = Path(source).resolve(), Path(destination).resolve()
    if origin.is_relative_to(target) or target.is_relative_to(origin):
        raise ValueError("백업과 복원 경로를 분리해 주세요.")
    manifest = verify_cluster(source, pg_bin=pg_bin)
    results = []
    with _isolated(target, pg_bin) as client:
        for entry in manifest["databases"]:
            name = entry["name"]
            if name != "postgres":
                db = sql.Identifier(name).as_string()
                client.query("postgres", f"CREATE DATABASE {db} TEMPLATE template0;\n".encode())
            command, env = client.command(
                "pg_restore", name, "--no-password", "--exit-on-error", "--single-transaction",
                "--no-owner", "--no-privileges", "--no-tablespaces", str(origin / entry["file"])
            )
            _run("pg_restore", command, env)
            tables = _counts(client.query(name, _BEGIN + _COUNTS))
            if entry["tables"] != tables:
                raise ValueError(f"복원본의 스키마·테이블 또는 행 수가 다릅니다 ({entry['file']}).")
            results.append({"name": name, "verified": True, "tables": len(tables),
                            "rows": sum(row["rows"] for row in tables)})
    return {"databases": results}
