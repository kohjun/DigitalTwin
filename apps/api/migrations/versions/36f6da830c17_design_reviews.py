"""Keep workspace review records for issued layout revisions."""

from alembic import op
import sqlalchemy as sa

revision = "36f6da830c17"
down_revision = "0a884c5ae55c"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    op.add_column("gp_shared_design", sa.Column("allow_review", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table("gp_design_review",
        sa.Column("share_id", sa.Uuid(), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("gp_workspace.id", ondelete="CASCADE"), nullable=False),
        sa.Column("layout_id", sa.Uuid(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("submission_id", sa.Uuid(), nullable=False),
        sa.Column("decision", sa.String(24), nullable=False),
        sa.Column("reviewer", sa.String(80), nullable=False),
        sa.Column("note", sa.String(1200), nullable=False),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=False))
    op.create_index("ix_gp_design_review_revision", "gp_design_review", ["workspace_id", "layout_id", "revision"])


def downgrade():
    if not op.get_context().opts.get("version_table_schema"):
        op.drop_table("gp_design_review")
        op.drop_column("gp_shared_design", "allow_review")
