"""Preserve the two offered plans and the customer's selected revision."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "34eb8c7062a1"
down_revision = "a1c2de3087f4"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    op.add_column("gp_design_review", sa.Column("option", sa.String(1)))
    op.add_column("gp_design_review", sa.Column("compared", JSONB(), nullable=False, server_default="[]"))
    op.create_check_constraint("ck_design_review_option", "gp_design_review", "option IN ('a', 'b')")


def downgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    op.drop_constraint("ck_design_review_option", "gp_design_review", type_="check")
    op.drop_column("gp_design_review", "compared")
    op.drop_column("gp_design_review", "option")
