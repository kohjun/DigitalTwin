"""Separate, revocable public plans and per-user collections."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "bc472fa92d31"
down_revision = "f84ca0d31b6e"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    entries = op.create_table(
        "gp_public_layout",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("member_id", sa.Uuid(), sa.ForeignKey("gp_membership.id", ondelete="CASCADE"), index=True),
        sa.Column("layout_id", sa.Uuid()),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("details", JSONB(), nullable=False),
        sa.Column("snapshot", JSONB()),
        sa.Column("preview_id", sa.String(64)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("member_id", "layout_id", "revision"),
    )
    op.bulk_insert(entries, [{"id": key, "revision": 1, "details": {}} for key in ("cafe", "party", "banquet")])
    op.create_table(
        "gp_collection_reaction",
        sa.Column("entry_id", sa.String(36), sa.ForeignKey("gp_public_layout.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("account_id", sa.Uuid(), sa.ForeignKey("gp_account.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("liked", sa.Boolean(), nullable=False),
        sa.Column("saved", sa.Boolean(), nullable=False),
    )
    op.create_table(
        "gp_collection_copy",
        sa.Column("member_id", sa.Uuid(), sa.ForeignKey("gp_membership.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("request_id", sa.Uuid(), primary_key=True),
        sa.Column("entry_id", sa.String(36), nullable=False),
        sa.Column("venue_id", sa.Uuid(), nullable=False),
        sa.Column("layout_id", sa.Uuid(), nullable=False),
    )
    op.create_table(
        "gp_collection_note",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("entry_id", sa.String(36), sa.ForeignKey("gp_public_layout.id", ondelete="CASCADE"),
                  nullable=False, index=True),
        sa.Column("account_id", sa.Uuid(), sa.ForeignKey("gp_account.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("message", sa.String(500), nullable=False),
        sa.Column("change", JSONB()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("decision", sa.String(12)),
        sa.Column("result_revision", sa.Integer()),
    )


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        for table in ("gp_collection_note", "gp_collection_copy", "gp_collection_reaction", "gp_public_layout"):
            op.drop_table(table)
