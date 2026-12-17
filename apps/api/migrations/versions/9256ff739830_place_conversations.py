"""Store private place conversations and idempotent save receipts per workspace."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "9256ff739830"
down_revision = "7f85aa4ab8d3"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "place_conversation",
        sa.Column("venue_id", sa.Uuid(), sa.ForeignKey("venue.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("venue_version_id", sa.Uuid(), sa.ForeignKey("venue_version.id", ondelete="CASCADE"), nullable=False),
        sa.Column("place", postgresql.JSONB(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("selected", sa.Uuid(), nullable=False),
        sa.Column("selected_layout_id", sa.Uuid(), nullable=False),
        sa.Column("choices", postgresql.JSONB(), nullable=False),
        sa.Column("keep_messages", sa.Boolean(), nullable=False),
        sa.Column("messages", postgresql.JSONB(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "place_conversation_receipt",
        sa.Column("request_id", sa.Uuid(), primary_key=True),
        sa.Column("venue_id", sa.Uuid(), sa.ForeignKey("venue.id", ondelete="CASCADE"), nullable=False),
        sa.Column("payload_digest", sa.String(64), nullable=False),
        sa.Column("receipt", postgresql.JSONB(), nullable=False),
    )
    op.create_index("ix_place_conversation_receipt_venue_id", "place_conversation_receipt", ["venue_id"])


def downgrade():
    op.drop_table("place_conversation_receipt")
    op.drop_table("place_conversation")
