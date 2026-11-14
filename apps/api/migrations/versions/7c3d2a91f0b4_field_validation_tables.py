"""field validation tables

Revision ID: 7c3d2a91f0b4
Revises: 58e7f9d330ab
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = '7c3d2a91f0b4'
down_revision = '58e7f9d330ab'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table('actual_observation',
    sa.Column('event_id', sa.Uuid(), nullable=False),
    sa.Column('position', sa.Integer(), nullable=False),
    sa.Column('kind', sa.String(length=30), nullable=False),
    sa.Column('target_ref', sa.String(length=100), nullable=True),
    sa.Column('t_start', sa.Time(), nullable=True),
    sa.Column('t_end', sa.Time(), nullable=True),
    sa.Column('value', sa.Float(), nullable=False),
    sa.Column('method', sa.String(length=30), nullable=False),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['event_id'], ['event.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_actual_observation_event_id'), 'actual_observation', ['event_id'], unique=False)
    op.create_table('prediction',
    sa.Column('event_id', sa.Uuid(), nullable=False),
    sa.Column('batch_id', sa.Uuid(), nullable=False),
    sa.Column('input_sha256', sa.String(length=64), nullable=False),
    sa.Column('blind', sa.Boolean(), nullable=False),
    sa.Column('note', sa.Text(), nullable=False),
    sa.Column('rerun_batch_id', sa.Uuid(), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['batch_id'], ['simulation_batch.id'], ),
    sa.ForeignKeyConstraint(['event_id'], ['event.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['rerun_batch_id'], ['simulation_batch.id'], ),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('event_id', 'batch_id')
    )
    op.create_index(op.f('ix_prediction_batch_id'), 'prediction', ['batch_id'], unique=False)
    op.create_index(op.f('ix_prediction_event_id'), 'prediction', ['event_id'], unique=False)
    op.create_table('behavior_model',
    sa.Column('version', sa.String(length=50), nullable=False),
    sa.Column('event_type', sa.String(length=50), nullable=False),
    sa.Column('params', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('notes', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('synthetic', sa.Boolean(), nullable=False),
    sa.Column('calibrated_from_event_id', sa.Uuid(), nullable=True),
    sa.Column('calibrated_from_prediction_id', sa.Uuid(), nullable=True),
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['calibrated_from_event_id'], ['event.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['calibrated_from_prediction_id'], ['prediction.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('version')
    )
    op.create_index(op.f('ix_behavior_model_event_type'), 'behavior_model', ['event_type'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_behavior_model_event_type'), table_name='behavior_model')
    op.drop_table('behavior_model')
    op.drop_index(op.f('ix_prediction_event_id'), table_name='prediction')
    op.drop_index(op.f('ix_prediction_batch_id'), table_name='prediction')
    op.drop_table('prediction')
    op.drop_index(op.f('ix_actual_observation_event_id'), table_name='actual_observation')
    op.drop_table('actual_observation')
