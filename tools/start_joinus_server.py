"""Local-only Joinus server. Run from the repo with .venv/Scripts/python.exe tools/start_joinus_server.py.
Use EDT_API_URL=http://127.0.0.1:4321 for the web dev server. Requires PostgreSQL utilities on PATH.
The local API has no sign-in. Do not expose it or its web proxy to a public network.
"""

import os
import secrets
import socket
import subprocess
import threading
import time

import uvicorn
from alembic import command
from alembic.config import Config
from edt_api.main import create_app
from edt_api.settings import REPO_ROOT, Settings
from edt_worker.main import Worker


def main():
    root = REPO_ROOT / "var" / "joinus-server"
    root.mkdir(exist_ok=True, parents=True)
    os.chdir(REPO_ROOT)
    api_port = int(os.environ.get("JOINUS_API_PORT", "4321"))
    web_port = int(os.environ.get("JOINUS_WEB_PORT", "4310"))
    if not all(1 <= p <= 65535 for p in (api_port, web_port)) or api_port == web_port:
        raise ValueError("웹과 API에 서로 다른 유효한 포트를 지정하세요.")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", api_port))
    pg = root / "pg"
    pw = root / "password"
    if not pg.exists():
        with socket.socket() as s:
            s.bind(("127.0.0.1", 5457))
        if not pw.exists():
            with os.fdopen(os.open(pw, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as out:
                out.write(secrets.token_hex(25))
        subprocess.run(
            [
                "initdb",
                "-D",
                pg,
                "--auth=scram-sha-256",
                "-U",
                "edt",
                "--pwfile",
                pw,
                "-E",
                "UTF8",
                "--locale=C",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )
    if subprocess.run(["pg_ctl", "-D", pg, "status"], check=False, stdout=subprocess.DEVNULL).returncode:
        subprocess.run(
            ["pg_ctl", "-D", pg, "-o", "-h 127.0.0.1 -p 5457", "-l", root / "postgres.log", "-w", "start"],
            check=True,
        )
    port = int((pg / "postmaster.pid").read_text().splitlines()[3])
    url = f"postgresql+psycopg://edt:{pw.read_text().strip()}@127.0.0.1:{port}/postgres"
    cfg = Config("apps/api/alembic.ini")
    cfg.set_main_option("sqlalchemy.url", url)
    command.upgrade(cfg, "head")
    origins = (f"http://localhost:{web_port}", f"http://127.0.0.1:{web_port}")
    settings = Settings(database_url=url, storage_dir=root / "files", web_origins=origins)
    worker = Worker(settings)
    server = uvicorn.Server(
        uvicorn.Config(create_app(settings), host="127.0.0.1", port=api_port, access_log=False)
    )

    def work():
        while not server.should_exit:
            if (root / "stop").exists():
                (root / "stop").unlink()
                server.should_exit = True
                return
            if not worker.run_once():
                time.sleep(0.5)
            else:
                print("worker finished", flush=True)

    thread = threading.Thread(target=work)
    thread.start()
    try:
        server.run()
    finally:
        server.should_exit = True
        thread.join()


if __name__ == "__main__":
    main()
