from __future__ import annotations

from datetime import date, datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class User(TimestampMixin, Base):
    __tablename__ = "users"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(String(320), unique=True, nullable=False)
    display_name: Mapped[str] = mapped_column(String(100), nullable=False)

    lists: Mapped[list[TaskList]] = relationship(back_populates="user")
    list_groups: Mapped[list[ListGroup]] = relationship(back_populates="user")
    tasks: Mapped[list[Task]] = relationship(back_populates="user")
    tags: Mapped[list[Tag]] = relationship(back_populates="user")
    smart_lists: Mapped[list[SmartList]] = relationship(back_populates="user")
    refresh_tokens: Mapped[list[RefreshToken]] = relationship(back_populates="user")


class ListGroup(TimestampMixin, Base):
    __tablename__ = "list_groups"
    __table_args__ = (Index("ix_list_groups_user_sort", "user_id", "sort_order"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    sort_order: Mapped[int] = mapped_column(BigInteger, nullable=False)
    is_collapsed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    user: Mapped[User] = relationship(back_populates="list_groups")
    lists: Mapped[list[TaskList]] = relationship(back_populates="group")


class TaskList(TimestampMixin, Base):
    __tablename__ = "task_lists"
    __table_args__ = (
        CheckConstraint("system_type IS NULL OR system_type = 'inbox'", name="ck_list_system_type"),
        Index("ix_lists_user_deleted_sort", "user_id", "deleted_at", "sort_order"),
        Index(
            "uq_active_inbox_per_user",
            "user_id",
            unique=True,
            postgresql_where=text("system_type = 'inbox' AND deleted_at IS NULL"),
            sqlite_where=text("system_type = 'inbox' AND deleted_at IS NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    group_id: Mapped[UUID | None] = mapped_column(ForeignKey("list_groups.id", ondelete="SET NULL"))
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    color: Mapped[str] = mapped_column(String(7), nullable=False, default="#6C5CE7")
    system_type: Mapped[str | None] = mapped_column(String(20))
    sort_order: Mapped[int] = mapped_column(BigInteger, nullable=False)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deletion_batch_id: Mapped[UUID | None]

    user: Mapped[User] = relationship(back_populates="lists")
    group: Mapped[ListGroup | None] = relationship(back_populates="lists")
    tasks: Mapped[list[Task]] = relationship(back_populates="task_list")


class SmartList(TimestampMixin, Base):
    __tablename__ = "smart_lists"
    __table_args__ = (Index("ix_smart_lists_user_sort", "user_id", "sort_order"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    color: Mapped[str] = mapped_column(String(7), nullable=False, default="#6C5CE7")
    sort_order: Mapped[int] = mapped_column(BigInteger, nullable=False)
    filters: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)

    user: Mapped[User] = relationship(back_populates="smart_lists")
    sources: Mapped[list[SmartListSource]] = relationship(
        back_populates="smart_list", cascade="all, delete-orphan", lazy="selectin"
    )
    group_sources: Mapped[list[SmartListGroupSource]] = relationship(
        back_populates="smart_list", cascade="all, delete-orphan", lazy="selectin"
    )


class SmartListSource(Base):
    __tablename__ = "smart_list_sources"
    __table_args__ = (Index("ix_smart_list_sources_list", "list_id", "smart_list_id"),)

    smart_list_id: Mapped[UUID] = mapped_column(
        ForeignKey("smart_lists.id", ondelete="CASCADE"), primary_key=True
    )
    list_id: Mapped[UUID] = mapped_column(
        ForeignKey("task_lists.id", ondelete="CASCADE"), primary_key=True
    )

    smart_list: Mapped[SmartList] = relationship(back_populates="sources")
    task_list: Mapped[TaskList] = relationship()


class SmartListGroupSource(Base):
    __tablename__ = "smart_list_group_sources"
    __table_args__ = (Index("ix_smart_list_group_sources_group", "group_id", "smart_list_id"),)

    smart_list_id: Mapped[UUID] = mapped_column(
        ForeignKey("smart_lists.id", ondelete="CASCADE"), primary_key=True
    )
    group_id: Mapped[UUID] = mapped_column(
        ForeignKey("list_groups.id", ondelete="CASCADE"), primary_key=True
    )

    smart_list: Mapped[SmartList] = relationship(back_populates="group_sources")
    list_group: Mapped[ListGroup] = relationship()


class Task(TimestampMixin, Base):
    __tablename__ = "tasks"
    __table_args__ = (
        CheckConstraint("priority IN (0, 1, 3, 5)", name="ck_task_priority"),
        CheckConstraint("status IN (0, 1, 2, 3)", name="ck_task_status"),
        Index("ix_tasks_user_deleted_status", "user_id", "deleted_at", "status"),
        Index("ix_tasks_user_list_deleted_sort", "user_id", "list_id", "deleted_at", "sort_order"),
        Index("ix_tasks_user_due_deleted_status", "user_id", "due_at", "deleted_at", "status"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    list_id: Mapped[UUID] = mapped_column(ForeignKey("task_lists.id"), nullable=False)
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    is_all_day: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    reminder_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    priority: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    status: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sort_order: Mapped[int] = mapped_column(BigInteger, nullable=False)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deletion_batch_id: Mapped[UUID | None]
    recurrence_type: Mapped[str | None] = mapped_column(String(20))
    recurrence_start_date: Mapped[date | None] = mapped_column(Date)
    recurrence_end_date: Mapped[date | None] = mapped_column(Date)
    recurrence_weekday: Mapped[int | None] = mapped_column(SmallInteger)
    recurrence_monthday: Mapped[int | None] = mapped_column(SmallInteger)
    reminder_offset_minutes: Mapped[int | None] = mapped_column(Integer)

    user: Mapped[User] = relationship(back_populates="tasks")
    task_list: Mapped[TaskList] = relationship(back_populates="tasks")
    checklist_items: Mapped[list[ChecklistItem]] = relationship(
        back_populates="task",
        cascade="all, delete-orphan",
        order_by="ChecklistItem.sort_order",
    )
    tags: Mapped[list[Tag]] = relationship(
        secondary="task_tags",
        back_populates="tasks",
        lazy="selectin",
    )
    occurrences: Mapped[list[TaskOccurrence]] = relationship(
        back_populates="task", cascade="all, delete-orphan"
    )


class TaskOccurrence(Base):
    __tablename__ = "task_occurrences"
    __table_args__ = (UniqueConstraint("task_id", "occurrence_date"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    task_id: Mapped[UUID] = mapped_column(
        ForeignKey("tasks.id", ondelete="CASCADE"), nullable=False, index=True
    )
    occurrence_date: Mapped[date] = mapped_column(Date, nullable=False)
    completed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    snapshot: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)

    task: Mapped[Task] = relationship(back_populates="occurrences")


class ChecklistItem(TimestampMixin, Base):
    __tablename__ = "checklist_items"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    task_id: Mapped[UUID] = mapped_column(
        ForeignKey("tasks.id", ondelete="CASCADE"), nullable=False
    )
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    is_completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sort_order: Mapped[int] = mapped_column(BigInteger, nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    task: Mapped[Task] = relationship(back_populates="checklist_items")


class Tag(TimestampMixin, Base):
    __tablename__ = "tags"
    __table_args__ = (
        Index("uq_tags_user_lower_name", "user_id", text("lower(name)"), unique=True),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(50), nullable=False)
    color: Mapped[str] = mapped_column(String(7), nullable=False, default="#6C5CE7")

    user: Mapped[User] = relationship(back_populates="tags")
    tasks: Mapped[list[Task]] = relationship(
        secondary="task_tags",
        back_populates="tags",
    )


class TaskTag(Base):
    __tablename__ = "task_tags"
    __table_args__ = (UniqueConstraint("task_id", "tag_id"),)

    task_id: Mapped[UUID] = mapped_column(
        ForeignKey("tasks.id", ondelete="CASCADE"), primary_key=True
    )
    tag_id: Mapped[UUID] = mapped_column(
        ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True
    )


class ApiKey(TimestampMixin, Base):
    __tablename__ = "api_keys"
    __table_args__ = (
        CheckConstraint("scope IN ('todo_full', 'agent_reporter')", name="ck_api_keys_scope"),
        Index("ix_api_keys_user", "user_id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    key_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    key_prefix: Mapped[str] = mapped_column(String(16), nullable=False)
    scope: Mapped[str] = mapped_column(String(20), nullable=False, default="todo_full")
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    user: Mapped[User] = relationship()


class AgentRun(Base):
    __tablename__ = "agent_runs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('running', 'waiting_user', 'succeeded', 'failed', 'cancelled', "
            "'dismissed')",
            name="ck_agent_runs_status",
        ),
        CheckConstraint("version > 0", name="ck_agent_runs_version"),
        Index("ix_agent_runs_user_status_updated", "user_id", "status", "updated_at", "id"),
        Index(
            "ix_agent_runs_user_status_changed",
            "user_id",
            "status",
            "status_changed_at",
            "id",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    reporter_key_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("api_keys.id", ondelete="SET NULL")
    )
    source: Mapped[str] = mapped_column(String(100), nullable=False)
    session_ref: Mapped[str | None] = mapped_column(String(300))
    session_url: Mapped[str | None] = mapped_column(String(1000))
    workspace_label: Mapped[str | None] = mapped_column(String(300))
    task_id: Mapped[UUID | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"))
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="running")
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    status_changed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    user: Mapped[User] = relationship()
    reporter_key: Mapped[ApiKey | None] = relationship()
    task: Mapped[Task | None] = relationship()
    checklist_items: Mapped[list[AgentRunItem]] = relationship(
        back_populates="run",
        cascade="all, delete-orphan",
        order_by="AgentRunItem.sort_order",
    )


class AgentRunItem(TimestampMixin, Base):
    """运行上的用户检查项，不参与运行状态与版本。"""

    __tablename__ = "agent_run_items"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    run_id: Mapped[UUID] = mapped_column(
        ForeignKey("agent_runs.id", ondelete="CASCADE"), nullable=False
    )
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    is_completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sort_order: Mapped[int] = mapped_column(BigInteger, nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    run: Mapped[AgentRun] = relationship(back_populates="checklist_items")


class AgentWriteReceipt(Base):
    __tablename__ = "agent_write_receipts"

    actor: Mapped[str] = mapped_column(String(100), primary_key=True)
    request_id: Mapped[UUID] = mapped_column(primary_key=True)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    run_id: Mapped[UUID] = mapped_column(ForeignKey("agent_runs.id"), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)


class RefreshToken(TimestampMixin, Base):
    __tablename__ = "refresh_tokens"
    __table_args__ = (Index("ix_refresh_tokens_user", "user_id"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    token_prefix: Mapped[str] = mapped_column(String(16), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    replaced_by_token_id: Mapped[UUID | None] = mapped_column(ForeignKey("refresh_tokens.id"))

    user: Mapped[User] = relationship(back_populates="refresh_tokens")
