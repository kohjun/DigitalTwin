"""Pin additional floor revisions without reassigning existing single-floor bookings."""

import sqlalchemy as sa
from alembic import op

revision = "83b9d42ac0ef"
down_revision = "c5dfeaf18b30"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "booking_reservation_floor",
        sa.Column("event_id", sa.Uuid(), sa.ForeignKey("booking_reservation.event_id", ondelete="CASCADE"), primary_key=True),
        sa.Column("layout_id", sa.Uuid(), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["layout_id", "revision"], ["layout_revision.layout_id", "layout_revision.number"],
                                deferrable=True, initially="DEFERRED"),
    )


def downgrade():
    # The previous application can only describe its primary floor. Refuse a
    # rollback that would retain combined demand while discarding its source pins.
    if op.get_bind().execute(sa.text("SELECT 1 FROM booking_reservation_floor LIMIT 1")).first():
        raise RuntimeError("복층 예약의 층별 배정 기록이 있어 이전 스키마로 되돌릴 수 없습니다")
    op.drop_table("booking_reservation_floor")
