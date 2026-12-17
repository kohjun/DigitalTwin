"""Store the digest of each account's current single-use recovery code."""

import sqlalchemy as sa
from alembic import op

revision = "c276fe30a1d4"
down_revision = "36f6da830c17"
branch_labels = None
depends_on = None


def upgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.add_column("gp_account", sa.Column("recovery_code_digest", sa.String(64), nullable=True))


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_column("gp_account", "recovery_code_digest")
