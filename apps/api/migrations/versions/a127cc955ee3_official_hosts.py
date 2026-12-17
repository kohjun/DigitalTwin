"""Manually reviewed official spaces and their decision history."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "a127cc955ee3"
down_revision = "bc472fa92d31"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    op.create_table(
        "gp_host_claim",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("gp_workspace.id"), nullable=False, index=True),
        sa.Column("member_id", sa.Uuid(), sa.ForeignKey("gp_membership.id", ondelete="SET NULL")),
        sa.Column("entry_id", sa.String(36), nullable=False, index=True),
        sa.Column("place_key", sa.String(24), nullable=False),
        sa.Column("publication", JSONB(), nullable=False),
        sa.Column("business", sa.String(80), nullable=False),
        sa.Column("contact", sa.String(160), nullable=False),
        sa.Column("evidence", sa.String(1500), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("reason", sa.String(500), nullable=False),
        sa.Column("inventory", JSONB(), nullable=False),
        sa.Column("notes", sa.String(1000), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("status IN ('pending','approved','declined','suspended','revoked')"),
    )
    # A dispute freezes the previous authority until an independent reviewer resolves it.
    op.execute("CREATE UNIQUE INDEX ux_gp_host_reserved ON gp_host_claim (place_key) "
               "WHERE member_id IS NOT NULL AND status IN ('approved','suspended')")
    op.execute("CREATE UNIQUE INDEX ux_gp_host_application ON gp_host_claim (workspace_id,place_key) "
               "WHERE member_id IS NOT NULL AND status IN ('pending','approved','suspended')")
    op.create_table(
        "gp_host_decision",
        sa.Column("host_id", sa.Uuid(), sa.ForeignKey("gp_host_claim.id"), primary_key=True),
        sa.Column("version", sa.Integer(), primary_key=True),
        sa.Column("actor_id", sa.Uuid()),
        sa.Column("action", sa.String(12), nullable=False),
        sa.Column("entry_id", sa.String(36), nullable=False),
        sa.Column("reason", sa.String(500), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_table("gp_host_decision")
        op.drop_table("gp_host_claim")
