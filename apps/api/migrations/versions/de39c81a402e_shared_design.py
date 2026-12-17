"""Revocable immutable design snapshots."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "de39c81a402e"
down_revision = "2893e1701a0f"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    op.create_table("gp_shared_design", sa.Column("id", sa.Uuid(), primary_key=True),
                    sa.Column("digest", sa.String(64), nullable=False, unique=True),
                    sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("gp_workspace.id", ondelete="CASCADE"), nullable=False, index=True),
                    sa.Column("layout_id", sa.Uuid(), nullable=False, index=True), sa.Column("revision", sa.Integer(), nullable=False),
                    sa.Column("snapshot", JSONB(), nullable=False), sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False))


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_table("gp_shared_design")
