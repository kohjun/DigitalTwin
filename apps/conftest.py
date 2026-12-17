"""Provision a fresh migrated PostgreSQL database for each integration test scope."""

import os
import uuid
from contextlib import contextmanager
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url


@contextmanager
def _temporary_database():
    admin_url = make_url(
        os.environ.get("EDT_TEST_ADMIN_URL", "postgresql+psycopg://edt:edt@127.0.0.1:5445/postgres")
    )
    name = "gp_test_" + uuid.uuid4().hex
    url = admin_url.set(database=name).render_as_string(hide_password=False)
    engine = create_engine(admin_url, isolation_level="AUTOCOMMIT")
    try:
        with engine.connect() as conn:
            conn.execute(text(f'CREATE DATABASE "{name}"'))
        try:
            config = Config(str(Path(__file__).parent / "api" / "alembic.ini"))
            config.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
            command.upgrade(config, "head")
            yield url, config
        finally:
            with engine.connect() as conn:
                conn.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
    finally:
        engine.dispose()


@pytest.fixture
def workspace_database():
    with _temporary_database() as database:
        yield database


@pytest.fixture(scope="module")
def database_url():
    with _temporary_database() as (url, _):
        yield url
