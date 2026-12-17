"""Project-scoped external access and pending changes in the account registry."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "f84ca0d31b6e"
down_revision = "9256ff739830"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    op.create_table(
        "gp_external_grant",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("membership_id", sa.Uuid(), sa.ForeignKey("gp_membership.id", ondelete="CASCADE"),
                  nullable=False, index=True),
        sa.Column("venue_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "gp_external_proposal",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("grant_id", sa.Uuid(), sa.ForeignKey("gp_external_grant.id", ondelete="CASCADE"), nullable=False),
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column("layout_id", sa.Uuid(), nullable=False),
        sa.Column("base_revision", sa.Integer(), nullable=False),
        sa.Column("payload", JSONB(), nullable=False),
        sa.Column("result_revision", sa.Integer()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("grant_id", "request_id"),
    )


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_table("gp_external_proposal")
        op.drop_table("gp_external_grant")
