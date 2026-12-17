"""Archive the plan used by a range of existing layout revisions on the next plan edit."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "0a884c5ae55c"
down_revision = "de39c81a402e"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("layout_geometry_history",
        sa.Column("layout_id", sa.Uuid(), sa.ForeignKey("layout.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("through_number", sa.Integer(), primary_key=True),
        sa.Column("geometry", JSONB(), nullable=False))


def downgrade():
    op.drop_table("layout_geometry_history")
