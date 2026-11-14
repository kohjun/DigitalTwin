from alembic import context
from edt_api import agent_models, event_models, field_models, sim_models  # noqa: F401 - 메타데이터에 테이블을 등록합니다.
from edt_api.models import Base
from edt_api.settings import load_settings
from sqlalchemy import create_engine, pool

url = context.config.get_main_option("sqlalchemy.url") or load_settings().database_url
engine = create_engine(url, poolclass=pool.NullPool)
with engine.connect() as connection:
    context.configure(connection=connection, target_metadata=Base.metadata)
    with context.begin_transaction():
        context.run_migrations()
