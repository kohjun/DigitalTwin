"""Per-workspace stock for built-in furniture and uploaded models."""

from alembic import op
import sqlalchemy as sa

revision = "d4a81c5e7049"
down_revision = "7bd361a9d02f"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("furniture_stock",
        sa.Column("model_key", sa.String(), primary_key=True),
        sa.Column("label", sa.String(200), nullable=False),
        sa.Column("quantity", sa.Integer()),
        sa.Column("revision", sa.Integer(), nullable=False))


def downgrade():
    op.drop_table("furniture_stock")
