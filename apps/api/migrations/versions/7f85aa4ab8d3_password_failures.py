"""Share short-lived password attempt counters across API replicas."""

import sqlalchemy as sa
from alembic import op

revision = "7f85aa4ab8d3"
down_revision = "b2ad905aef61"
branch_labels = None
depends_on = None


def upgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.create_table(
            "gp_password_failure",
            sa.Column("recipient", sa.String(64), primary_key=True),
            sa.Column("failures", sa.Integer(), nullable=False),
            sa.Column("last_failed", sa.DateTime(timezone=True), nullable=False, index=True),
        )


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_table("gp_password_failure")
