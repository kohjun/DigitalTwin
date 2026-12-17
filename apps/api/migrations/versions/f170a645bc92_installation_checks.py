"""Field installation readings for a specific saved layout revision."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "f170a645bc92"
down_revision = "e26b1ac904f3"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("installation_check",
        sa.Column("revision_id", sa.Uuid(), sa.ForeignKey("layout_revision.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("submission_id", sa.Uuid(), primary_key=True),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reading", JSONB(), nullable=False),
        sa.Column("target", JSONB(), nullable=False))


def downgrade():
    op.drop_table("installation_check")
