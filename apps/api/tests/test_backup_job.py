import sys
import uuid
from datetime import UTC, datetime, timedelta
from time import perf_counter

import pytest
from edt_api import backup_job
from edt_api.recovery import restore, verify
from edt_api.settings import Settings
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url


def test_health_check_needs_a_recent_complete_backup(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "argv", ["backup_job", str(tmp_path), "--check"])
    assert backup_job.main() == 1
    now = datetime.now(UTC)
    snapshot = tmp_path / now.strftime(backup_job.STAMP)
    (snapshot / "catalog").mkdir(parents=True)
    for name in (".verified", "manifest.json", "catalog/catalog.json"):
        (snapshot / name).touch()
    assert backup_job.main() == 1
    (snapshot / "database.dump").touch()
    assert backup_job.main() == 0
    stale = snapshot.rename(tmp_path / (now - timedelta(hours=27)).strftime(backup_job.STAMP))
    assert backup_job.main() == 1
    stale.rename(tmp_path / "auto-99991310T290001000000Z")
    assert backup_job.snapshots(tmp_path) == []


def test_verified_schedule_keeps_preceding_backup_on_failure(workspace_app, tmp_path, tmp_path_factory, monkeypatch):
    app, config = workspace_app
    url = config.get_main_option("sqlalchemy.url")
    source = Settings(database_url=url, storage_dir=tmp_path, prop_catalog_dir=tmp_path / "catalog")
    root = tmp_path_factory.mktemp("automatic")
    manual = root / "manual"
    manual.mkdir()
    with TestClient(app) as owner:
        owner.post("/v1/account/register", json={
            "workspace_name": "복구 연습", "email": "restore@example.test", "password": "fixture-only-backup",
        }).raise_for_status()
        owner.post("/v1/account/invitations", json={"role": "viewer"}).raise_for_status()
        with app.state.engine.begin() as conn:
            conn.execute(text("""
                INSERT INTO public.gp_mail_challenge
                    (recipient, purpose, code_digest, sent_at, window_start, sent_count, failures)
                VALUES ('test', 'verify', 'test', now(), now(), 1, 0)
            """))
        with pytest.raises(ValueError, match="겹칩니다"):
            backup_job.run_if_due(source, tmp_path / "unsafe")

        start = perf_counter()
        backup_job.run_if_due(source, root)
        backup_seconds = perf_counter() - start
        first, = backup_job.snapshots(root)
        backup_job.run_if_due(source, root)
        assert backup_job.snapshots(root) == [first]
        assert backup_job.latest_age([first], datetime.now(UTC)) < timedelta(minutes=1)
        monkeypatch.setattr(backup_job, "INTERVAL", timedelta(0))
        monkeypatch.setattr(backup_job, "KEEP", 1)
        with monkeypatch.context() as patch:
            def damage_then_verify(folder):
                (folder / "catalog" / "furniture.glb").write_bytes(b"incomplete")
                return verify(folder)

            patch.setattr(backup_job, "verify", damage_then_verify)
            with pytest.raises(ValueError, match="체크섬 불일치"):
                backup_job.run_if_due(source, root)
        assert set(root.iterdir()) == {first, manual}
        backup_job.run_if_due(source, root)
        current, = backup_job.snapshots(root)
        assert current != first and set(root.iterdir()) == {current, manual}
        records = verify(current)
        destination = tmp_path_factory.mktemp("cold") / "files"
        name = "gp_test_restore_" + uuid.uuid4().hex
        start = perf_counter()
        restored = restore(source, current, name, destination)
        restore_seconds = perf_counter() - start
        print(f"backup={backup_seconds:.3f}s restore={restore_seconds:.3f}s files={len(records)}")
        target = create_engine(make_url(url).set(database=name))
        try:
            assert restored == records
            with target.connect() as recovered, app.state.engine.connect() as original:
                assert recovered.scalar(text("SELECT count(*) FROM public.gp_workspace")) == 1
                for table in ("gp_invitation", "gp_mail_challenge", "gp_login_session"):
                    query = text(f"SELECT count(*) FROM public.{table}")
                    assert original.scalar(query) == 1
                    assert recovered.scalar(query) == 0
        finally:
            target.dispose()
            with app.state.engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
                conn.execute(text(f'DROP DATABASE "{name}"'))
