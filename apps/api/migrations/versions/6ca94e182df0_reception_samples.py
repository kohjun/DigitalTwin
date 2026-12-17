"""Persist anonymous event reception timings and their measured-input reruns."""

import sqlalchemy as sa
from alembic import op

revision = "6ca94e182df0"
down_revision = "6b7e2d045ad1"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "reception_sample",
        sa.Column("event_id", sa.Uuid(), sa.ForeignKey("event.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("mode", sa.String(12), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("layout_id", sa.Uuid(), nullable=False),
        sa.Column("layout_revision", sa.Integer(), nullable=False),
        sa.Column("station_id", sa.Text(), nullable=False),
        sa.Column("station_label", sa.Text(), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("arrived_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column("voided", sa.Boolean(), nullable=False),
        sa.UniqueConstraint("event_id", "mode", "number"),
        sa.CheckConstraint("mode in ('field', 'practice')"),
        sa.CheckConstraint("version > 0 and number > 0"),
        sa.CheckConstraint("started_at is null or arrived_at <= started_at"),
        sa.CheckConstraint("finished_at is null or (started_at is not null and started_at <= finished_at)"),
    )
    op.create_table(
        "reception_adjustment",
        sa.Column(
            "prediction_id", sa.Uuid(), sa.ForeignKey("prediction.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column("mode", sa.String(12), primary_key=True),
        sa.Column("batch_id", sa.Uuid(), sa.ForeignKey("simulation_batch.id"), nullable=False),
        sa.Column("sample_hash", sa.String(64), nullable=False),
    )


def downgrade():
    op.drop_table("reception_adjustment")
    op.drop_table("reception_sample")
