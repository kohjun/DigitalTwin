"""Run the web, API, worker and tests against a checkout-specific Linux dev database."""

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / "var/cloud-dev"
CATALOG = ROOT / "apps/web/public/assets/props"


def preview_host(env):
    name = env.get("CODESPACE_NAME")
    if not name:
        return ""
    domain = env.get("GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN", "app.github.dev")
    if not re.fullmatch(r"[a-z0-9-]+", name) or not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+", domain):
        raise ValueError("Codespaces 호스트 이름을 확인하세요.")
    return f"{name}-4310.{domain}"


def available_props(source, state):
    """Keep the tracked catalog and restored GLBs intact, including partial restores."""
    manifest = (source / "catalog.json").read_text(encoding="utf-8")
    doc = json.loads(manifest)
    entries, missing = [], []
    for entry in doc["entries"]:
        if not entry.get("enabled", True):
            continue
        glb = entry["glb"]
        if not re.fullmatch(r"[a-zA-Z0-9_-]+\.glb", glb):
            raise ValueError("개발용 가구 카탈로그의 GLB 파일명을 확인하세요.")
        path = source / glb
        if path.is_file() and not path.is_symlink() and path.stat().st_size > 0:
            entries.append(entry)
        else:
            missing.append(entry["id"])
    if not missing:
        return source, ""
    # API publishing resolves catalog paths and disallows links outside that folder.
    target = state / "available-props"
    target.mkdir(exist_ok=True, parents=True)
    for entry in entries:
        shutil.copyfile(source / entry["glb"], target / entry["glb"])
    (target / "catalog.json").write_text(json.dumps({**doc, "entries": entries}), encoding="utf-8")
    print(f"GLB {len(missing)}개가 없어 기본 3D 가구로 표시합니다. 복원 후 재시작하세요.", flush=True)
    return target, ",".join(missing)


def dev_env(env, socket, state, source):
    # Never inherit the deployed app's database, billing credentials or mail settings.
    result = {k: env[k] for k in ("PATH", "HOME", "USER", "LANG", "TERM", "UV_PROJECT_ENVIRONMENT") if k in env}
    host = preview_host(env)
    origins = ["http://localhost:4310", "http://127.0.0.1:4310"]
    if host:
        origins.insert(0, "https://" + host)
    catalog, missing = available_props(source, state)
    return {
        **result,
        "PYTHONUTF8": "1", "NEXT_TELEMETRY_DISABLED": "1", "EDT_SKIP_CLEANUP": "1",
        "EDT_DATABASE_URL": f"postgresql+psycopg://studio@/studio_dev?host={socket}",
        "EDT_TEST_ADMIN_URL": f"postgresql+psycopg://studio@/postgres?host={socket}",
        "EDT_STORAGE_DIR": str(state / "storage"), "EDT_PROP_CATALOG_DIR": str(catalog),
        "EDT_WEB_ORIGINS": ",".join(origins), "EDT_CLOUD_DEV_HOST": host,
        "EDT_API_URL": "http://127.0.0.1:4320", "NEXT_PUBLIC_API_URL": "",
        "NEXT_PUBLIC_EDT_MISSING_PROPS": missing,
    }


def _private_dir(path, owner):
    try:
        path.mkdir(mode=0o700)
    except FileExistsError:
        pass
    else:
        if owner != os.geteuid():
            os.chown(path, owner, -1)
    if path.is_symlink() or not path.is_dir() or path.stat().st_uid != owner or path.stat().st_mode & 0o077:
        raise RuntimeError(f"전용 개발 DB 경로와 권한을 확인하세요. {path}")


@contextmanager
def local_database():
    """Start an isolated cluster with no TCP listener. Root tasks use the OS postgres user."""
    import pwd

    bins = list(Path("/usr/lib/postgresql").glob("*/bin/initdb"))
    if not bins:
        raise RuntimeError("PostgreSQL이 없습니다. bash scripts/cloud-dev.sh setup 을 실행하세요.")
    binary = max(bins, key=lambda p: int(p.parents[1].name)).parent
    tag = hashlib.sha256(f"{ROOT}:{os.geteuid()}".encode()).hexdigest()[:16]
    socket = Path("/tmp") / ("dt-pg-" + tag)
    # Root-owned Codex checkouts may not be traversable by the system postgres account.
    owner = os.geteuid() or pwd.getpwnam("postgres").pw_uid
    prefix = [] if os.geteuid() else ["runuser", "-u", "postgres", "--"]
    home = STATE / "pg" if os.geteuid() else Path("/var/lib/postgresql") / ("dt-" + tag)
    _private_dir(socket, owner)
    _private_dir(home, owner)
    data = home / "data"
    env = dev_env(os.environ, socket, STATE, CATALOG)
    env["PATH"] = f"{binary}:{env['PATH']}"

    def pg(name, *args, check=True, **kwargs):
        return subprocess.run([*prefix, str(binary / name), *args], cwd=socket, env=env, check=check, **kwargs)

    if not data.exists():
        pg("initdb", "-D", data, "-U", "studio", "--encoding=UTF8", "--locale=C",
           "--auth-local=trust", "--auth-host=reject", "--no-clean", check=True)
        (home / "managed").write_text(tag, encoding="ascii")
    if data.is_symlink() or not (home / "managed").is_file() or (home / "managed").read_text() != tag:
        raise RuntimeError("기존 데이터 폴더는 건드리지 않습니다. 전용 개발 DB 경로를 확인하세요.")
    status = pg("pg_ctl", "-D", data, "status", check=False, stdout=subprocess.DEVNULL)
    if status.returncode not in {0, 3}:
        raise RuntimeError("개발 DB 상태를 확인하지 못했습니다.")
    if status.returncode == 3:
        pg("pg_ctl", "-D", data, "-l", home / "postgres.log", "-o", f"-h '' -k {socket}", "-w", "start", check=True)
    try:
        connection = ["-h", str(socket), "-U", "studio"]
        exists = pg("psql", *connection, "-d", "postgres", "-XAt", "-c",
                    "SELECT 1 FROM pg_database WHERE datname='studio_dev'", check=True, capture_output=True, text=True)
        if not exists.stdout.strip():
            pg("createdb", *connection, "studio_dev", check=True)
        subprocess.run(["alembic", "-c", "apps/api/alembic.ini", "upgrade", "head"], env=env, cwd=ROOT, check=True)
        yield env
    finally:
        if status.returncode == 3:
            pg("pg_ctl", "-D", data, "-m", "fast", "-w", "stop", check=True)


def wait_for_api(process):
    """Do not open the Codespaces preview until the local API can serve the proxy."""
    deadline = time.monotonic() + 90
    while process.poll() is None and time.monotonic() < deadline:
        connection = HTTPConnection("127.0.0.1", 4320, timeout=2)
        try:
            connection.request("GET", "/v1/health")
            if connection.getresponse().status == 200:
                return
        except (OSError, HTTPException):
            pass
        finally:
            connection.close()
        time.sleep(0.25)
    raise RuntimeError("API가 시작되지 않았습니다. 위 실행 로그와 4320 포트를 확인하세요.")


def start(env):
    processes = []
    try:
        for command in (["edt-api"], ["edt-worker", "--concurrency", "1"]):
            processes.append(subprocess.Popen(command, env=env, cwd=ROOT, start_new_session=True))
        wait_for_api(processes[0])
        web = ["pnpm", "--filter", "web", "exec", "next", "dev", "--webpack", "-H", "127.0.0.1", "-p", "4310"]
        processes.append(subprocess.Popen(web, env=env, cwd=ROOT, start_new_session=True))
        print("웹 미리보기", env["EDT_WEB_ORIGINS"].split(",")[0], "· Ctrl+C로 종료", flush=True)
        while all(p.poll() is None for p in processes):
            time.sleep(0.5)
        raise RuntimeError("개발 서버 하나가 종료되었습니다. 위 실행 로그를 확인하세요.")
    finally:
        for process in processes:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
        for process in processes:
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()


def main(args):
    if sys.platform != "linux" or not args or args[0] not in {"start", "exec", "check"} or (
        args[0] == "exec" and len(args) < 2
    ):
        raise SystemExit("bash scripts/cloud-dev.sh setup | start | check | exec <command> ...")
    if args[0] == "start":
        signal.signal(signal.SIGINT, signal.default_int_handler)
        signal.signal(signal.SIGTERM, signal.default_int_handler)
    with local_database() as env:
        if args[0] == "start":
            start(env)
        elif args[0] == "exec":
            raise SystemExit(subprocess.run(args[1:], env=env, cwd=ROOT, check=False).returncode)
        else:
            for command in (["pnpm", "--filter", "web", "typecheck"], ["pnpm", "--filter", "web", "test:walk"],
                            ["python", "-m", "pytest", "apps/api/tests/test_events.py", "apps/api/tests/test_project_sync.py"]):
                subprocess.run(command, env=env, cwd=ROOT, check=True)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except KeyboardInterrupt:
        print("개발 환경을 종료했습니다.")
