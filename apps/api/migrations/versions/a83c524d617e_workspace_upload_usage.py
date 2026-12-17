"""Measure original uploads and allow each workspace to set a budget."""

from alembic import op
import sqlalchemy as sa

revision = "a83c524d617e"
down_revision = "d4a81c5e7049"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("venue_asset", sa.Column("source_bytes", sa.BigInteger()))
    if not op.get_context().opts.get("version_table_schema"):
        op.add_column("gp_workspace", sa.Column("upload_limit_bytes", sa.BigInteger()))


def downgrade():
    op.drop_column("venue_asset", "source_bytes")
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_column("gp_workspace", "upload_limit_bytes")
