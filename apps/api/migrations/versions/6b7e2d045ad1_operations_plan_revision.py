"""Archive each confirmed event operating sheet in its workspace."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "6b7e2d045ad1"
down_revision = "22bdedf159c8"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "operations_plan_revision",
        sa.Column("event_id", sa.Uuid(), sa.ForeignKey("event.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("version", sa.Integer(), primary_key=True),
        sa.Column("snapshot", JSONB(), nullable=False),
    )


def downgrade():
    op.drop_table("operations_plan_revision")
