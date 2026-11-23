"""Add task workflow statuses.

Revision ID: 20261123_0008
Revises: 20261119_0007
"""

from collections.abc import Sequence

from alembic import op

revision: str = "20261123_0008"
down_revision: str | None = "20261119_0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint("ck_task_status", "tasks", type_="check")
    op.create_check_constraint("ck_task_status", "tasks", "status IN (0, 1, 2, 3)")


def downgrade() -> None:
    op.execute("UPDATE tasks SET status = 0 WHERE status IN (1, 3)")
    op.drop_constraint("ck_task_status", "tasks", type_="check")
    op.create_check_constraint("ck_task_status", "tasks", "status IN (0, 2)")
