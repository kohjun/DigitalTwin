"""Private, revision-pinned rental inquiries in the account registry."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "b88aa135d221"
down_revision = "a127cc955ee3"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    op.create_table(
        "gp_rental",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("requester_id", sa.Uuid(), nullable=False),
        sa.Column("host_id", sa.Uuid(), sa.ForeignKey("gp_host_claim.id"), index=True, nullable=False),
        sa.Column("host_version", sa.Integer(), nullable=False),
        sa.Column("place_key", sa.String(64), nullable=False),
        sa.Column("venue", JSONB(), nullable=False),
        sa.Column("attachment", JSONB(), nullable=False),
        sa.Column("equipment", JSONB(), nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("guests", sa.Integer(), nullable=False),
        sa.Column("contact", sa.String(160), nullable=False),
        sa.Column("message", sa.String(1000), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("reply", sa.String(1000), nullable=False),
        sa.Column("amount_krw", sa.Integer()),
        sa.Column("payment_mode", sa.String(12)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("paid_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_gp_rental_place_time", "gp_rental", ["place_key", "starts_at", "ends_at"])
    op.create_index("ix_gp_rental_request", "gp_rental", ["requester_id", "request_id"], unique=True)


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_table("gp_rental")
