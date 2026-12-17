"""Pin one installation revision per booking and retain its furniture demand."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "c5dfeaf18b30"
down_revision = "f170a645bc92"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "booking_reservation",
        sa.Column("event_id", sa.Uuid(), sa.ForeignKey("event.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("layout_id", sa.Uuid(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("allocation_order", sa.BigInteger(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("quantities", JSONB(), nullable=False),
        sa.ForeignKeyConstraint(["layout_id", "revision"], ["layout_revision.layout_id", "layout_revision.number"],
                                ondelete="CASCADE"),
    )
    op.create_index("ix_event_booking_window", "event", ["event_date", "starts_at"])


def downgrade():
    op.drop_index("ix_event_booking_window", table_name="event")
    op.drop_table("booking_reservation")
