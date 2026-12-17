"""Per-team simulation budget and monthly lookup for existing and new workspaces."""

from alembic import op
import sqlalchemy as sa

revision = "e26b1ac904f3"
down_revision = "a83c524d617e"
branch_labels = None
depends_on = None


def upgrade():
    op.create_index("ix_simulation_batch_created_at", "simulation_batch", ["created_at"])
    if not op.get_context().opts.get("version_table_schema"):
        op.add_column("gp_workspace", sa.Column("monthly_run_limit", sa.Integer()))


def downgrade():
    op.drop_index("ix_simulation_batch_created_at", table_name="simulation_batch")
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_column("gp_workspace", "monthly_run_limit")
