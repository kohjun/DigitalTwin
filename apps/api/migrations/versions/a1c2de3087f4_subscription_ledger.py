"""Store workspace subscriptions and durable payment attempts in the public registry."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "a1c2de3087f4"
down_revision = "83b9d42ac0ef"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    time = sa.DateTime(timezone=True)
    op.create_table(
        "gp_subscription",
        sa.Column(
            "workspace_id", sa.Uuid(), sa.ForeignKey("gp_workspace.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column("owner_id", sa.Uuid(), nullable=False),
        sa.Column("agreement_id", sa.Uuid(), nullable=False, unique=True),
        sa.Column("provider_context", sa.String(100), nullable=False),
        sa.Column("customer_key", sa.String(64), nullable=False, unique=True),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("terms", JSONB, nullable=False),
        sa.Column("consent_at", time, nullable=False),
        sa.Column("checkout_expires", time, nullable=False),
        sa.Column("billing_ref", sa.Text()),
        sa.Column("anchor_day", sa.Integer()),
        sa.Column("paid_from", time),
        sa.Column("paid_through", time),
        sa.Column("cancel_at_end", sa.Boolean(), nullable=False),
        sa.Column("next_action_at", time),
    )
    op.create_index("ix_gp_subscription_due", "gp_subscription", ["next_action_at"])
    op.create_table(
        "gp_billing_invoice",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "workspace_id", sa.Uuid(), sa.ForeignKey("gp_workspace.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("agreement_id", sa.Uuid(), nullable=False),
        sa.Column("provider_context", sa.String(100), nullable=False),
        sa.Column("consent_at", time, nullable=False),
        sa.Column("consented_by", sa.Uuid(), nullable=False),
        sa.Column("period_no", sa.Integer(), nullable=False),
        sa.Column("terms", JSONB, nullable=False),
        sa.Column("period_start", time, nullable=False),
        sa.Column("period_end", time, nullable=False),
        sa.Column("paid_at", time),
        sa.Column("receipt_url", sa.Text()),
        sa.Column("status", sa.String(16), nullable=False),
        sa.UniqueConstraint("agreement_id", "period_no"),
    )
    op.create_index("ix_gp_billing_invoice_workspace_id", "gp_billing_invoice", ["workspace_id"])
    op.create_table(
        "gp_billing_attempt",
        sa.Column("order_id", sa.String(48), primary_key=True),
        sa.Column(
            "invoice_id",
            sa.Uuid(),
            sa.ForeignKey("gp_billing_invoice.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("sent_at", time),
        sa.Column("receipt_digest", sa.String(64)),
        sa.UniqueConstraint("invoice_id", "number"),
    )


def downgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM gp_subscription)")):
        raise RuntimeError("구독 및 거래 원장을 보존한 뒤 다운그레이드하세요.")
    op.drop_table("gp_billing_attempt")
    op.drop_table("gp_billing_invoice")
    op.drop_table("gp_subscription")
