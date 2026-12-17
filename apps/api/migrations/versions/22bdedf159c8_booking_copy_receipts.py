"""Remember newly created bookings when the same copy request is retried."""

import sqlalchemy as sa
from alembic import op

revision = "22bdedf159c8"
down_revision = "34eb8c7062a1"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("booking_copy_receipt",
        sa.Column("request_id", sa.Uuid(), primary_key=True),
        sa.Column("payload_digest", sa.String(64), nullable=False),
        sa.Column("event_id", sa.Uuid(), sa.ForeignKey("event.id", ondelete="CASCADE"), nullable=False, unique=True))


def downgrade():
    op.drop_table("booking_copy_receipt")
