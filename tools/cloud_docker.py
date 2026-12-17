"""Read only DreyfussLab's Compose sources. Start *copies* of stopped DBs without a network."""
import json
import os
import re
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path

PROJECTS = {"digitaltwin", "groundplan-pilot", "groundplan-joinus-beta", "groundplan-rehearsal",
            "groundplan-beta", "groundplan-beta-local"}
IMAGE = "postgres:17-alpine"


def _docker(*args: str, timeout=180) -> str:
    try:
        result = subprocess.run(["docker", *args], check=False, capture_output=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        raise RuntimeError("Docker를 실행할 수 없습니다. 로컬 엔진 상태를 확인하세요.") from None
    if result.returncode:
        # Docker errors can contain complete connection strings and credentials.
        raise RuntimeError(f"Docker {args[0]} 실패 (종료 코드 {result.returncode})")
    return result.stdout.decode("utf8").strip()


def discover() -> dict:
    # An explicit context takes precedence over DOCKER_HOST in the CLI.
    endpoint = os.getenv("DOCKER_HOST")
    if os.getenv("DOCKER_CONTEXT") or not endpoint:
        endpoint = _docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
    if not endpoint.replace("\\", "/").startswith(("unix:///", "npipe:////./pipe/", "npipe://./pipe/")):
        raise ValueError("로컬 Docker 소켓만 지원합니다.")
    names = set(_docker("volume", "ls", "--format", "{{.Name}}").splitlines())
    result = {}
    for project in sorted(PROJECTS):
        development = project == "digitaltwin"
        db = project + ("_pgdata" if development else "_database")
        files = project + "_files"
        if not names.intersection({db, files}):
            continue
        if db not in names:
            raise RuntimeError(f"{project} 파일 볼륨에 대응하는 DB 볼륨이 없습니다.")
        for volume in {db, files} & names:
            labels = json.loads(_docker("volume", "inspect", "--format", "{{json .Labels}}", volume))
            if (labels or {}).get("com.docker.compose.project") != project:
                raise ValueError(f"소속을 확인할 수 없는 볼륨입니다. {volume}")
        ids = _docker("ps", "-aq", "--filter", "label=com.docker.compose.project=" + project,
                      "--filter", "label=com.docker.compose.service=api").splitlines()
        mount = None
        if len(ids) > 1:
            raise ValueError(f"{project} API 컨테이너가 여러 개입니다. 마운트를 확인하세요.")
        if ids:
            mounts = json.loads(_docker("inspect", "--format", "{{json .Mounts}}", ids[0]))
            targets = [m for m in mounts if m["Destination"] == "/srv/files"]
            if len(targets) != 1:
                raise ValueError(f"{project} API 파일 마운트를 확인하세요.")
            mount = targets[0]
            volume_ok = mount.get("Type") == "volume" and mount.get("Name") == files and files in names
            bind_ok = mount.get("Type") == "bind" and mount.get("Source")
            if not (volume_ok or bind_ok):
                raise ValueError(f"{project} API 파일 마운트를 확인하세요.")
        if not development and files not in names and not mount:
            raise ValueError(f"{project}의 파일 볼륨이 없습니다.")
        result[project] = {"database": db, "files": files if files in names else None,
                           "api": ids[0] if ids else None,
                           "bind": mount["Source"] if mount and mount["Type"] == "bind" else None}
    return result


def _mount(volume: str) -> str:
    return f"type=volume,source={volume},target=/source,readonly,volume-nocopy"


@contextmanager
def _reader(volume: str, *, postgres=False):
    # No published ports, no network or restart policy. No changes to the
    # original volume, including at crash recovery. No build or image pull.
    command = "exec sleep 7200"
    opts = []
    if postgres:
        command = r"""
            test "$(cat /source/PG_VERSION)" = 17
            test -z "$(find /source -type l -print -quit)"
            test ! -e /source/standby.signal && test ! -e /source/recovery.signal || exit 2
            mkdir -m 700 /tmp/check
            cp -Rp /source/. /tmp/check/
            test ! -e /tmp/check/postmaster.pid
            exec postgres -D /tmp/check -c listen_addresses= -c unix_socket_directories=/var/run/postgresql
        """
        opts = ["--user", "postgres", "--tmpfs", "/var/run/postgresql:rw,mode=1777"]
    container = _docker("run", "-d", "--rm", "--pull=never", "--network=none", "--read-only",
                        "--tmpfs", "/tmp:rw,mode=1777", "--mount", _mount(volume),
                        *opts, "--entrypoint", "sh", IMAGE, "-ec", command)
    if not re.fullmatch("[0-9a-f]{64}", container):
        raise RuntimeError("검사용 컨테이너 ID를 확인할 수 없습니다.")
    try:
        if postgres:
            for _ in range(90):
                running = subprocess.run(["docker", "exec", container, "pg_isready", "-q"],
                                         capture_output=True, timeout=10, check=False)
                if running.returncode == 0:
                    break
                if running.returncode not in (1, 2):
                    raise RuntimeError(f"{volume} 복제본 시작 실패. PG 버전과 종료 상태를 확인하세요.")
                time.sleep(.5)
            else:
                raise RuntimeError(f"{volume} 복제본의 기동 시간이 초과됐습니다.")
        yield container
    finally:
        if container in _docker("ps", "-q", "--no-trunc", "--filter", f"id={container}").splitlines():
            _docker("stop", "--time", "12", container)


def capture(plan: dict, databases: Path, files: Path, dump) -> None:
    for project, item in plan.items():
        print(f"Docker · {project}", flush=True)
        volume = item["database"]
        if _docker("ps", "-q", "--filter", "volume=" + volume):
            raise RuntimeError(f"{volume} 사용 중입니다. 해당 프로젝트 쓰기와 DB를 중지한 뒤 다시 시도하세요.")
        with _reader(volume, postgres=True) as reader:
            dump(databases / project, reader, user="edt" if project == "digitaltwin" else "postgres")
        folder = files / project
        folder.mkdir(mode=0o700, parents=True)
        if item["files"]:
            with _reader(item["files"]) as reader:
                _docker("cp", reader + ":/source/.", str(folder / "files"))
        if item["api"]:
            _docker("cp", item["api"] + ":/srv/catalog/.", str(folder / "catalog"))
            if item["bind"]:
                _docker("cp", item["api"] + ":/srv/files/.", str(folder / "bound-files"))
        _check_catalog(folder / "catalog", required=bool(item["api"]))


def _check_catalog(folder: Path, *, required: bool):
    if not required:
        return
    catalog = folder / "catalog.json"
    if folder.is_symlink() or folder.is_junction() or catalog.is_symlink():
        raise ValueError("Docker 카탈로그가 링크입니다.")
    for entry in json.loads(catalog.read_bytes())["entries"]:
        if entry.get("enabled", True):
            key = entry["glb"]
            if (Path(key).name != key or ":" in key or "\\" in key
                    or (folder / key).is_symlink() or not (folder / key).is_file()):
                raise ValueError("Docker 카탈로그의 활성 모델 파일이 없습니다.")
