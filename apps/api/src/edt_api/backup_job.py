"""Publish verified database and asset snapshots on a dedicated private mount."""

import argparse
import logging
import re
import shutil
import signal
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event

import psycopg

from .recovery import _conninfo, _separate, backup, verify
from .settings import Settings, load_settings

log = logging.getLogger(__name__)
INTERVAL = timedelta(days=1)
KEEP = 7
STAMP = "auto-%Y%m%dT%H%M%S%fZ"


def snapshots(root: Path) -> list[Path]:
    # A directory created by an operator or an interrupted copy is never pruned.
    required = ("manifest.json", "database.dump", "catalog/catalog.json", ".verified")
    published = []
    for path in root.iterdir():
        if not re.fullmatch(r"auto-[0-9]{8}T[0-9]{12}Z", path.name):
            continue
        if path.is_symlink() or path.resolve().parent != root.resolve():
            continue
        try:
            datetime.strptime(path.name, STAMP)
        except ValueError:
            continue
        if all((path / filename).is_file() for filename in required):
            published.append(path)
    return sorted(published, reverse=True)


def latest_age(archives: list[Path], now: datetime) -> timedelta | None:
    if not archives:
        return None
    timestamp = datetime.strptime(archives[0].name, STAMP).replace(tzinfo=UTC)
    if timestamp > now:
        raise ValueError("백업 시각이 현재보다 늦습니다. 서버 시계를 확인하세요.")
    return now - timestamp


def run_if_due(settings: Settings, root: Path) -> None:
    root = root.resolve()
    _separate(root, settings.storage_dir, settings.prop_catalog_dir)
    with psycopg.connect(**_conninfo(settings), autocommit=True) as conn:
        if not conn.execute("SELECT pg_try_advisory_lock(719255102)").fetchone()[0]:
            return
        now = datetime.now(UTC)
        previous = snapshots(root)
        age = latest_age(previous, now)
        if age is not None and age < INTERVAL:
            return
        target = root / now.strftime(STAMP)
        with tempfile.TemporaryDirectory(dir=root, prefix=".pending-") as staging:
            bundle = Path(staging) / "bundle"
            records = backup(settings, bundle)
            if verify(bundle) != records:
                raise ValueError("백업과 검증 시점의 명세가 다릅니다.")
            (bundle / ".verified").touch()
            bundle.rename(target)
        print(f"백업 검증 완료 · {target.name} · 파일 {len(records)}개", flush=True)
        for old in previous[KEEP - 1:]:
            shutil.rmtree(old)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--check", action="store_true", help="최근 검증 완료 백업의 경과 시간 확인")
    action.add_argument("--once", action="store_true", help="예정된 백업을 실행한 뒤 종료")
    args = parser.parse_args()
    if args.check:
        age = latest_age(snapshots(args.root), datetime.now(UTC))
        if age is None or age > INTERVAL + timedelta(hours=2):
            log.error("최근 26시간 내에 검증을 마친 백업이 없습니다.")
            return 1
        print(f"최근 백업 경과 시간 {age}")
        return 0
    settings = load_settings()
    stop = Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    while not stop.is_set():
        try:
            run_if_due(settings, args.root)
        except (OSError, KeyError, ValueError, RuntimeError, psycopg.Error) as error:
            log.error("백업 실패 (%s). 저장 경로와 DB 연결, 디스크 여유 공간을 확인하세요.", type(error).__name__)
            if args.once:
                return 1
        if args.once:
            break
        stop.wait(300)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
