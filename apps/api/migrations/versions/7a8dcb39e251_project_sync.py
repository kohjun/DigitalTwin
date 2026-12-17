"""Store team worksheets and per-member walkthroughs outside design archives."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "7a8dcb39e251"
down_revision = "4805e35d967a"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "edition_worksheet",
        sa.Column("edition_id", sa.Uuid(), sa.ForeignKey("design_edition.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("values", postgresql.JSONB(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "project_tour_path",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("venue_id", sa.Uuid(), sa.ForeignKey("venue.id", ondelete="CASCADE"), nullable=False),
        sa.Column("anchor", sa.String(80), nullable=False),
        sa.Column("scene", sa.String(96), nullable=False),
        sa.Column("member_id", sa.Uuid(), nullable=False, index=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("shared", sa.Boolean(), nullable=False),
        sa.Column("path", postgresql.JSONB(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("venue_id", "anchor", "scene", "member_id"),
    )


def downgrade():
    op.drop_table("project_tour_path")
    op.drop_table("edition_worksheet")
