"""Archive designs and feedback per workspace, with a separate token registry."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "932be7f6abad"
down_revision = "31afdd09bc77"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "design_edition",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("venue_id", sa.Uuid(), sa.ForeignKey("venue.id", ondelete="CASCADE"), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("request_id", sa.Uuid(), unique=True, nullable=False),
        sa.Column("payload_digest", sa.String(64), nullable=False),
        sa.Column("choice_key", sa.Uuid(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(100), nullable=False),
        sa.Column("scene", postgresql.JSONB(), nullable=False),
        sa.Column("report", postgresql.JSONB(), nullable=False),
        sa.UniqueConstraint("venue_id", "number"),
    )
    op.create_table(
        "edition_feedback",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("edition_id", sa.Uuid(), sa.ForeignKey("design_edition.id", ondelete="CASCADE"),
                  nullable=False, index=True),
        sa.Column("link_id", sa.Uuid(), nullable=False),
        sa.Column("decision", sa.String(12), nullable=False),
        sa.Column("content", postgresql.JSONB(), nullable=False),
    )
    if not op.get_context().opts.get("version_table_schema"):
        op.create_table(
            "gp_edition_link",
            sa.Column("id", sa.Uuid(), primary_key=True),
            sa.Column("digest", sa.String(64), unique=True, nullable=False),
            sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("gp_workspace.id", ondelete="CASCADE"), nullable=False),
            sa.Column("edition_id", sa.Uuid(), nullable=False, index=True),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("allow_review", sa.Boolean(), nullable=False),
        )


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_table("gp_edition_link")
    op.drop_table("edition_feedback")
    op.drop_table("design_edition")
