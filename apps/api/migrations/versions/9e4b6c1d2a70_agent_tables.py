"""agent tables

Revision ID: 9e4b6c1d2a70
Revises: 7c3d2a91f0b4
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = '9e4b6c1d2a70'
down_revision = '7c3d2a91f0b4'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table('agent_session',
    sa.Column('layout_id', sa.Uuid(), nullable=False),
    sa.Column('model', sa.String(length=60), nullable=False),
    sa.Column('transcript', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('usage', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('turns', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['layout_id'], ['layout.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_agent_session_layout_id'), 'agent_session', ['layout_id'], unique=False)
    op.create_table('agent_proposal',
    sa.Column('session_id', sa.Uuid(), nullable=False),
    sa.Column('layout_id', sa.Uuid(), nullable=False),
    sa.Column('turn', sa.Integer(), nullable=False),
    sa.Column('base_revision', sa.Integer(), nullable=False),
    sa.Column('summary', sa.Text(), nullable=False),
    sa.Column('options', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('simulate', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    sa.Column('status', sa.String(length=20), nullable=False),
    sa.Column('chosen_option', sa.Integer(), nullable=True),
    sa.Column('applied_revision', sa.Integer(), nullable=True),
    sa.Column('batch_id', sa.Uuid(), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['batch_id'], ['simulation_batch.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['layout_id'], ['layout.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['session_id'], ['agent_session.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_agent_proposal_layout_id'), 'agent_proposal', ['layout_id'], unique=False)
    op.create_index(op.f('ix_agent_proposal_session_id'), 'agent_proposal', ['session_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_agent_proposal_session_id'), table_name='agent_proposal')
    op.drop_index(op.f('ix_agent_proposal_layout_id'), table_name='agent_proposal')
    op.drop_table('agent_proposal')
    op.drop_index(op.f('ix_agent_session_layout_id'), table_name='agent_session')
    op.drop_table('agent_session')
