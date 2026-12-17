"""Central account and workspace registry."""

from alembic import op
import sqlalchemy as sa

revision = "2893e1701a0f"
down_revision = "0bd28a015c9e"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    op.create_table("gp_account", sa.Column("id", sa.Uuid(), primary_key=True),
                    sa.Column("email", sa.String(254), nullable=False, unique=True),
                    sa.Column("password_hash", sa.String(250), nullable=False))
    op.create_table("gp_workspace", sa.Column("id", sa.Uuid(), primary_key=True), sa.Column("name", sa.String(100), nullable=False))
    workspace_fk = lambda: sa.ForeignKey("gp_workspace.id", ondelete="CASCADE")
    account_fk = lambda: sa.ForeignKey("gp_account.id", ondelete="CASCADE")
    op.create_table("gp_membership", sa.Column("id", sa.Uuid(), primary_key=True),
                    sa.Column("account_id", sa.Uuid(), account_fk(), nullable=False, index=True),
                    sa.Column("workspace_id", sa.Uuid(), workspace_fk(), nullable=False, index=True),
                    sa.Column("role", sa.String(12), nullable=False), sa.UniqueConstraint("account_id", "workspace_id"))
    op.create_table("gp_login_session", sa.Column("digest", sa.String(64), primary_key=True),
                    sa.Column("account_id", sa.Uuid(), account_fk(), nullable=False, index=True),
                    sa.Column("workspace_id", sa.Uuid(), workspace_fk(), nullable=False),
                    sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False))
    op.create_table("gp_invitation", sa.Column("digest", sa.String(64), primary_key=True),
                    sa.Column("workspace_id", sa.Uuid(), workspace_fk(), nullable=False, index=True),
                    sa.Column("role", sa.String(12), nullable=False), sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False))


def downgrade():
    if op.get_context().opts.get("version_table_schema"):
        return
    if op.get_bind().execute(sa.text("SELECT EXISTS (SELECT 1 FROM gp_workspace)")).scalar():
        raise RuntimeError("조직 데이터를 이전하고 워크스페이스를 정리한 후 다운그레이드하세요.")
    for name in ("gp_invitation", "gp_login_session", "gp_membership", "gp_workspace", "gp_account"):
        op.drop_table(name)
