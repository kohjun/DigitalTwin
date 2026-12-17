"""Keep one-time rental payment attempts separate from recurring workspace charges."""

import sqlalchemy as sa
from alembic import op

revision = "31afdd09bc77"
down_revision = "b88aa135d221"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    op.create_table(
        "gp_rental_payment",
        sa.Column("order_id", sa.String(40), primary_key=True),
        sa.Column("rental_id", sa.Uuid(), sa.ForeignKey("gp_rental.id"), index=True, nullable=False),
        sa.Column("mode", sa.String(8), nullable=False),
        sa.Column("merchant", sa.String(64), nullable=False),
        sa.Column("amount_krw", sa.Integer(), nullable=False),
        sa.Column("state", sa.String(12), nullable=False),
        sa.Column("payment_digest", sa.String(64)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_table("gp_rental_payment")
