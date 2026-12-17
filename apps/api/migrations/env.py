from alembic import context
from edt_api import agent_models, event_models, field_models, sim_models  # noqa: F401 - 메타데이터에 테이블을 등록합니다.
from edt_api.models import Base
from edt_api.settings import load_settings
from sqlalchemy import create_engine, inspect, pool, text
from edt_api.workspaces import schema_name

url = context.config.get_main_option("sqlalchemy.url") or load_settings().database_url
engine = create_engine(url, poolclass=pool.NullPool)
with engine.connect() as connection:
    with connection.begin():
        connection.execute(text("SELECT pg_advisory_xact_lock(719255101)"))
        context.configure(connection=connection, target_metadata=Base.metadata)
        context.run_migrations()
        if inspect(connection).has_table("gp_workspace", schema="public"):
            for workspace_id in connection.scalars(text("SELECT id FROM public.gp_workspace ORDER BY id")).all():
                schema = schema_name(workspace_id)
                connection.execute(text(f'SET LOCAL search_path TO "{schema}"'))
                context.configure(connection=connection, target_metadata=Base.metadata, version_table_schema=schema)
                context.run_migrations()
            connection.execute(text("SET LOCAL search_path TO public"))
