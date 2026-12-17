"""Allow spatial design layouts to exist independently of events."""

from alembic import op
import sqlalchemy as sa

revision = "0bd28a015c9e"
down_revision = "9e4b6c1d2a70"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("layout", sa.Column("venue_version_id", sa.Uuid(), nullable=True))
    op.execute("UPDATE layout SET venue_version_id = event.venue_version_id FROM event WHERE layout.event_id = event.id")
    op.alter_column("layout", "venue_version_id", nullable=False)
    op.create_foreign_key("fk_layout_venue_version", "layout", "venue_version", ["venue_version_id"], ["id"], ondelete="CASCADE")
    op.create_index("ix_layout_venue_version_id", "layout", ["venue_version_id"])
    op.alter_column("layout", "event_id", nullable=True)


def downgrade():
    if op.get_bind().execute(sa.text("SELECT EXISTS (SELECT 1 FROM layout WHERE event_id IS NULL)")).scalar():
        raise RuntimeError("독립 공간 배치가 있어 이전 스키마로 되돌릴 수 없습니다.")
    op.alter_column("layout", "event_id", nullable=False)
    op.drop_column("layout", "venue_version_id")
