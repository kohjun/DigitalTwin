"""Retain the selected floor revisions with a customer's decision."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "7bd361a9d02f"
down_revision = "c276fe30a1d4"
branch_labels = None
depends_on = None


def upgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.add_column("gp_design_review", sa.Column("scope", JSONB(), nullable=False, server_default="[]"))


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_column("gp_design_review", "scope")
