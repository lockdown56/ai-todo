"""add smart list group sources

Revision ID: 20261124_0009
Revises: 20261123_0008
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261124_0009"
down_revision: str | None = "20261123_0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "smart_list_group_sources",
        sa.Column(
            "smart_list_id",
            sa.Uuid(),
            sa.ForeignKey("smart_lists.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "group_id",
            sa.Uuid(),
            sa.ForeignKey("list_groups.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )
    op.create_index(
        "ix_smart_list_group_sources_group",
        "smart_list_group_sources",
        ["group_id", "smart_list_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_smart_list_group_sources_group", table_name="smart_list_group_sources")
    op.drop_table("smart_list_group_sources")
