"""Keep the original scene binary with each new design edition in its tenant schema."""

import sqlalchemy as sa
from alembic import op

revision = "4805e35d967a"
down_revision = "932be7f6abad"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("design_edition", sa.Column("model_data", sa.LargeBinary()))
    op.add_column("design_edition", sa.Column("model_format", sa.String(20)))
    op.add_column("design_edition", sa.Column("model_size", sa.Integer()))
    op.add_column("design_edition", sa.Column("model_sha256", sa.String(64)))
    op.create_check_constraint(
        "ck_design_edition_model", "design_edition",
        "(model_data IS NULL AND model_format IS NULL AND model_size IS NULL AND model_sha256 IS NULL) OR "
        "(model_data IS NOT NULL AND model_format IS NOT NULL AND model_size IS NOT NULL AND "
        "model_sha256 IS NOT NULL AND model_format = 'glb-v1' AND model_size = octet_length(model_data) "
        "AND model_size BETWEEN 1 AND 62914560 AND length(model_sha256) = 64)",
    )


def downgrade():
    op.drop_constraint("ck_design_edition_model", "design_edition", type_="check")
    for name in ("model_sha256", "model_size", "model_format", "model_data"):
        op.drop_column("design_edition", name)
