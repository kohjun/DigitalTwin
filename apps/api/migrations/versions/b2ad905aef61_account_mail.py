"""Keep verification challenges only in the shared identity registry."""

import sqlalchemy as sa
from alembic import op

revision = "b2ad905aef61"
down_revision = "6ca94e182df0"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    op.add_column("gp_account", sa.Column("email_verified", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table(
        "gp_mail_challenge",
        sa.Column("recipient", sa.String(64), primary_key=True),
        sa.Column("purpose", sa.String(12), nullable=False),
        sa.Column("code_digest", sa.String(64), nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=False, index=True),
        sa.Column("window_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("sent_count", sa.Integer(), nullable=False),
        sa.Column("failures", sa.Integer(), nullable=False),
    )


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_table("gp_mail_challenge")
        op.drop_column("gp_account", "email_verified")
