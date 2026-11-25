import base64
import calendar
import hashlib
import json
import secrets
from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import and_, false, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings, get_settings
from app.constants import (
    DEFAULT_INBOX_NAME,
    DEFAULT_USER_EMAIL,
    DEFAULT_USER_ID,
    DEFAULT_USER_NAME,
    SORT_GAP,
)
from app.errors import ApiError
from app.models import (
    ApiKey,
    ListGroup,
    RefreshToken,
    SmartList,
    Tag,
    Task,
    TaskList,
    TaskOccurrence,
    User,
)
from app.repositories import get_group, get_list, get_smart_list, get_task, task_with_details
from app.schemas import TaskDateSection, TaskSort, TaskView

API_KEY_PREFIX = "tdl_"
API_KEY_PREFIX_DISPLAY_LEN = 12
REFRESH_TOKEN_PREFIX = "tdr_"
REFRESH_TOKEN_PREFIX_DISPLAY_LEN = 12


def recurrence_occurs_on(task: Task, day: date) -> bool:
    kind = task.recurrence_type
    start = task.recurrence_start_date
    if (
        not kind
        or not start
        or day < start
        or (task.recurrence_end_date and day > task.recurrence_end_date)
    ):
        return False
    if kind == "daily":
        return True
    if kind == "weekdays":
        return day.weekday() < 5
    if kind == "weekly":
        return day.weekday() == task.recurrence_weekday
    if kind == "monthly":
        target = min(
            task.recurrence_monthday or start.day, calendar.monthrange(day.year, day.month)[1]
        )
        return day.day == target
    return False


async def initialize_data(session: AsyncSession) -> None:
    user = await session.get(User, DEFAULT_USER_ID)
    if user is None:
        session.add(
            User(
                id=DEFAULT_USER_ID,
                email=DEFAULT_USER_EMAIL,
                display_name=DEFAULT_USER_NAME,
            )
        )
        await session.flush()

    inbox = await session.scalar(
        select(TaskList).where(
            TaskList.user_id == DEFAULT_USER_ID,
            TaskList.system_type == "inbox",
            TaskList.deleted_at.is_(None),
        )
    )
    if inbox is None:
        session.add(
            TaskList(
                user_id=DEFAULT_USER_ID,
                name=DEFAULT_INBOX_NAME,
                color="#6C5CE7",
                system_type="inbox",
                sort_order=SORT_GAP,
            )
        )
    await session.commit()


async def get_inbox(session: AsyncSession) -> TaskList:
    inbox = await session.scalar(
        select(TaskList).where(
            TaskList.user_id == DEFAULT_USER_ID,
            TaskList.system_type == "inbox",
            TaskList.deleted_at.is_(None),
        )
    )
    if inbox is None:
        raise ApiError(409, "INBOX_NOT_INITIALIZED", "系统收集箱尚未初始化")
    return inbox


async def require_list(
    session: AsyncSession, list_id: UUID, *, include_deleted: bool = False
) -> TaskList:
    task_list = await get_list(session, list_id, include_deleted=include_deleted)
    if task_list is None:
        raise ApiError(404, "LIST_NOT_FOUND", "清单不存在")
    return task_list


async def require_task(
    session: AsyncSession, task_id: UUID, *, include_deleted: bool = False
) -> Task:
    task = await get_task(session, task_id, include_deleted=include_deleted)
    if task is None:
        raise ApiError(404, "TASK_NOT_FOUND", "任务不存在")
    return task


async def require_group(session: AsyncSession, group_id: UUID) -> ListGroup:
    group = await get_group(session, group_id)
    if group is None:
        raise ApiError(404, "GROUP_NOT_FOUND", "分组不存在")
    return group


async def require_smart_list(session: AsyncSession, smart_list_id: UUID):
    smart_list = await get_smart_list(session, smart_list_id)
    if smart_list is None:
        raise ApiError(404, "SMART_LIST_NOT_FOUND", "智能清单不存在")
    return smart_list


def apply_smart_list_filters(query, smart_list: SmartList, status: int | None = None):
    source_ids = [source.list_id for source in smart_list.sources]
    group_ids = [source.group_id for source in smart_list.group_sources]
    filters = smart_list.filters
    statuses = [
        candidate
        for value in filters.get("statuses", ["active"])
        for candidate in ((0, 1, 3) if value == "active" else (2,))
    ]
    query = query.join(TaskList, TaskList.id == Task.list_id).where(
        Task.deleted_at.is_(None),
        Task.status.in_(statuses),
        TaskList.archived_at.is_(None),
        TaskList.deleted_at.is_(None),
    )
    source_conditions = []
    if source_ids:
        source_conditions.append(TaskList.id.in_(source_ids))
    if group_ids:
        source_conditions.append(TaskList.group_id.in_(group_ids))
    if not source_conditions:
        query = query.where(false())
    else:
        query = query.where(or_(*source_conditions))
    if status is not None:
        if status not in statuses:
            return query.where(False)
        query = query.where(Task.status == status)
    priorities = filters.get("priorities", [])
    if priorities:
        query = query.where(Task.priority.in_(priorities))
    tag_ids = filters.get("tag_ids", [])
    if tag_ids:
        query = query.where(Task.tags.any(Tag.id.in_([UUID(value) for value in tag_ids])))
    date_filter = filters.get("date")
    if not date_filter:
        return query
    mode = date_filter["mode"]
    timezone = ZoneInfo(get_settings().app_timezone)
    local_today = datetime.now(timezone).date()
    if mode == "none":
        return query.where(Task.due_at.is_(None), Task.recurrence_type.is_(None))
    if mode == "overdue":
        start = datetime.combine(local_today, datetime.min.time(), timezone)
        return query.where(Task.due_at < start)
    if mode == "today":
        start_date = end_date = local_today
    elif mode == "tomorrow":
        start_date = end_date = local_today + timedelta(days=1)
    elif mode == "this_week":
        start_date = local_today - timedelta(days=local_today.weekday())
        end_date = start_date + timedelta(days=6)
    elif mode == "next_7_days":
        start_date, end_date = local_today, local_today + timedelta(days=6)
    else:
        start_date = date.fromisoformat(date_filter["start"])
        end_date = date.fromisoformat(date_filter["end"])
    start = datetime.combine(start_date, datetime.min.time(), timezone)
    end = datetime.combine(end_date + timedelta(days=1), datetime.min.time(), timezone)
    return query.where(Task.due_at >= start, Task.due_at < end)


async def require_tags(session: AsyncSession, tag_ids: list[UUID]) -> list[Tag]:
    unique_ids = list(dict.fromkeys(tag_ids))
    if not unique_ids:
        return []
    tags = list(
        (
            await session.scalars(
                select(Tag).where(Tag.user_id == DEFAULT_USER_ID, Tag.id.in_(unique_ids))
            )
        ).all()
    )
    if len(tags) != len(unique_ids):
        raise ApiError(422, "TAG_NOT_FOUND", "一个或多个标签不存在")
    by_id = {tag.id: tag for tag in tags}
    return [by_id[tag_id] for tag_id in unique_ids]


def validate_task_dates(due_at: datetime | None, reminder_at: datetime | None) -> None:
    if reminder_at and due_at is None:
        raise ApiError(422, "DUE_DATE_REQUIRED", "设置提醒时间前必须先设置截止时间")
    if reminder_at and due_at and reminder_at > due_at:
        raise ApiError(422, "INVALID_REMINDER", "提醒时间不得晚于截止时间")


async def delete_list(session: AsyncSession, task_list: TaskList) -> None:
    if task_list.system_type == "inbox":
        raise ApiError(409, "SYSTEM_LIST_PROTECTED", "系统收集箱不可删除")
    now = datetime.now(UTC)
    batch_id = uuid4()
    task_list.deleted_at = now
    task_list.deletion_batch_id = batch_id
    await session.execute(
        update(Task)
        .where(Task.list_id == task_list.id, Task.deleted_at.is_(None))
        .values(deleted_at=now, deletion_batch_id=batch_id, updated_at=now)
    )
    await session.commit()


async def restore_list(session: AsyncSession, task_list: TaskList) -> TaskList:
    batch_id = task_list.deletion_batch_id
    task_list.deleted_at = None
    task_list.deletion_batch_id = None
    if batch_id:
        await session.execute(
            update(Task)
            .where(Task.list_id == task_list.id, Task.deletion_batch_id == batch_id)
            .values(deleted_at=None, deletion_batch_id=None, updated_at=datetime.now(UTC))
        )
    await session.commit()
    await session.refresh(task_list)
    return task_list


async def archive_list(session: AsyncSession, task_list: TaskList) -> TaskList:
    if task_list.system_type == "inbox":
        raise ApiError(409, "SYSTEM_LIST_PROTECTED", "系统收集箱不可归档")
    if task_list.archived_at is None:
        task_list.archived_at = datetime.now(UTC)
        await session.commit()
        await session.refresh(task_list)
    return task_list


async def unarchive_list(session: AsyncSession, task_list: TaskList) -> TaskList:
    if task_list.archived_at is not None:
        task_list.archived_at = None
        await session.commit()
        await session.refresh(task_list)
    return task_list


async def delete_group(session: AsyncSession, group: ListGroup) -> None:
    await session.execute(
        update(TaskList)
        .where(TaskList.group_id == group.id)
        .values(group_id=None, updated_at=datetime.now(UTC))
    )
    await session.delete(group)
    await session.commit()


async def delete_task(session: AsyncSession, task: Task) -> None:
    now = datetime.now(UTC)
    task.deleted_at = now
    task.deletion_batch_id = uuid4()
    await session.commit()


async def restore_task(session: AsyncSession, task: Task) -> Task:
    parent = await get_list(session, task.list_id)
    if parent is None:
        raise ApiError(409, "LIST_DELETED", "所属清单已删除，请先恢复清单")
    task.deleted_at = None
    task.deletion_batch_id = None
    await session.commit()
    return await require_task(session, task.id)


def encode_cursor(value: object, task_id: UUID) -> str:
    if isinstance(value, datetime):
        value = value.isoformat()
    raw = json.dumps({"value": value, "id": str(task_id)}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str) -> tuple[object, UUID]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded).decode())
        return data["value"], UUID(data["id"])
    except (ValueError, KeyError, json.JSONDecodeError) as exc:
        raise ApiError(422, "INVALID_CURSOR", "分页游标无效") from exc


def task_sorting(query, sort: TaskSort, cursor: str | None):
    if sort == "manual":
        query = query.order_by(Task.sort_order.asc(), Task.id.asc())
        field, descending = Task.sort_order, False
    elif sort == "created_asc":
        query = query.order_by(Task.created_at.asc(), Task.id.asc())
        field, descending = Task.created_at, False
    elif sort == "created_desc":
        query = query.order_by(Task.created_at.desc(), Task.id.desc())
        field, descending = Task.created_at, True
    elif sort == "priority_desc":
        query = query.order_by(Task.priority.desc(), Task.id.asc())
        field, descending = Task.priority, True
    else:
        query = query.order_by(Task.due_at.asc().nulls_last(), Task.id.asc())
        field, descending = Task.due_at, False

    if not cursor:
        return query

    value, task_id = decode_cursor(cursor)
    if field is Task.created_at and isinstance(value, str):
        value = datetime.fromisoformat(value)

    if sort == "due_asc":
        if value is None:
            return query.where(Task.due_at.is_(None), Task.id > task_id)
        parsed = datetime.fromisoformat(str(value))
        return query.where(
            or_(
                Task.due_at > parsed,
                Task.due_at.is_(None),
                and_(Task.due_at == parsed, Task.id > task_id),
            )
        )
    if sort == "priority_desc":
        return query.where(or_(field < value, and_(field == value, Task.id > task_id)))
    if descending:
        return query.where(or_(field < value, and_(field == value, Task.id < task_id)))
    return query.where(or_(field > value, and_(field == value, Task.id > task_id)))


def cursor_value(task: Task, sort: TaskSort) -> object:
    return {
        "manual": task.sort_order,
        "created_asc": task.created_at,
        "created_desc": task.created_at,
        "due_asc": task.due_at,
        "priority_desc": task.priority,
    }[sort]


async def list_tasks(
    session: AsyncSession,
    *,
    view: TaskView | None,
    list_id: UUID | None,
    smart_list_id: UUID | None = None,
    date_section: TaskDateSection | None = None,
    status: int | None = None,
    active_only: bool = False,
    query_text: str | None,
    sort: TaskSort,
    limit: int,
    cursor: str | None,
) -> tuple[list[Task], str | None]:
    query = task_with_details().where(Task.user_id == DEFAULT_USER_ID)

    archived_list_ids = select(TaskList.id).where(
        TaskList.user_id == DEFAULT_USER_ID,
        TaskList.archived_at.is_not(None),
    )

    if smart_list_id:
        smart_list = await require_smart_list(session, smart_list_id)
        query = apply_smart_list_filters(query, smart_list, status)
        if active_only:
            query = query.where(Task.status != 2)
    elif list_id:
        await require_list(session, list_id)
        status_filter = Task.status == status if status is not None else Task.status != 2
        query = query.where(
            Task.list_id == list_id,
            Task.deleted_at.is_(None),
            status_filter,
        )
    elif view == "trash":
        query = query.where(Task.deleted_at.is_not(None))
    elif view == "completed":
        query = query.where(
            Task.deleted_at.is_(None),
            Task.status == 2,
            Task.list_id.not_in(archived_list_ids),
        )
    else:
        query = query.where(
            Task.deleted_at.is_(None),
            Task.status != 2,
            Task.list_id.not_in(archived_list_ids),
        )
        if view == "inbox":
            inbox = await get_inbox(session)
            query = query.where(Task.list_id == inbox.id)
        elif view == "today":
            timezone = ZoneInfo(get_settings().app_timezone)
            local_now = datetime.now(timezone)
            start = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
            end = start + timedelta(days=1)
            if date_section == "overdue":
                query = query.where(Task.due_at < start, Task.recurrence_type.is_(None))
            else:
                query = query.where(
                    or_(
                        and_(Task.due_at >= start, Task.due_at < end),
                        Task.recurrence_type.is_not(None),
                    )
                )

    if query_text and (cleaned := query_text.strip()):
        pattern = f"%{cleaned}%"
        query = query.where(or_(Task.title.ilike(pattern), Task.description.ilike(pattern)))

    timezone = ZoneInfo(get_settings().app_timezone)
    today = datetime.now(timezone).date()
    if status != 2:
        completed_today = select(TaskOccurrence.task_id).where(
            TaskOccurrence.task_id == Task.id,
            TaskOccurrence.occurrence_date == today,
        )
        query = query.where(or_(Task.recurrence_type.is_(None), ~completed_today.exists()))

    query = task_sorting(query, sort, cursor).limit(limit + 1)
    tasks = list((await session.scalars(query)).unique().all())
    if view == "today" and date_section != "overdue":
        tasks = [
            task
            for task in tasks
            if recurrence_occurs_on(task, today)
            or (
                task.recurrence_type is None
                and task.due_at is not None
                and task.due_at.astimezone(timezone).date() == today
            )
        ]
    has_more = len(tasks) > limit
    tasks = tasks[:limit]
    next_cursor = (
        encode_cursor(cursor_value(tasks[-1], sort), tasks[-1].id) if has_more and tasks else None
    )
    return tasks, next_cursor


def _hash_secret(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def _hash_api_key(raw: str) -> str:
    return _hash_secret(raw)


def create_api_key(
    session: AsyncSession, name: str, *, scope: str = "todo_full"
) -> tuple[ApiKey, str]:
    raw = API_KEY_PREFIX + secrets.token_urlsafe(32)
    api_key = ApiKey(
        user_id=DEFAULT_USER_ID,
        name=name,
        key_hash=_hash_api_key(raw),
        key_prefix=raw[:API_KEY_PREFIX_DISPLAY_LEN],
        scope=scope,
    )
    session.add(api_key)
    return api_key, raw


def _expires_at_utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def create_refresh_token(session: AsyncSession, settings: Settings) -> tuple[RefreshToken, str]:
    raw = REFRESH_TOKEN_PREFIX + secrets.token_urlsafe(32)
    refresh_token = RefreshToken(
        user_id=DEFAULT_USER_ID,
        token_hash=_hash_secret(raw),
        token_prefix=raw[:REFRESH_TOKEN_PREFIX_DISPLAY_LEN],
        expires_at=datetime.now(UTC) + timedelta(seconds=settings.auth_refresh_token_ttl_seconds),
    )
    session.add(refresh_token)
    return refresh_token, raw


async def require_refresh_token(session: AsyncSession, raw: str) -> RefreshToken:
    if not raw.startswith(REFRESH_TOKEN_PREFIX):
        raise ApiError(401, "REFRESH_TOKEN_INVALID", "刷新凭据无效或已失效")
    refresh_token = await session.scalar(
        select(RefreshToken).where(RefreshToken.token_hash == _hash_secret(raw))
    )
    if refresh_token is None or refresh_token.revoked_at is not None:
        raise ApiError(401, "REFRESH_TOKEN_INVALID", "刷新凭据无效或已失效")
    if _expires_at_utc(refresh_token.expires_at) <= datetime.now(UTC):
        raise ApiError(401, "REFRESH_TOKEN_EXPIRED", "登录已过期，请重新登录")
    return refresh_token


async def rotate_refresh_token(
    session: AsyncSession, raw: str, settings: Settings
) -> tuple[RefreshToken, str]:
    old_token = await require_refresh_token(session, raw)
    new_token, new_raw = create_refresh_token(session, settings)
    await session.flush()
    now = datetime.now(UTC)
    old_token.last_used_at = now
    old_token.revoked_at = now
    old_token.replaced_by_token_id = new_token.id
    await session.commit()
    await session.refresh(new_token)
    return new_token, new_raw


async def revoke_refresh_token(session: AsyncSession, raw: str) -> bool:
    if not raw.startswith(REFRESH_TOKEN_PREFIX):
        return False
    refresh_token = await session.scalar(
        select(RefreshToken).where(RefreshToken.token_hash == _hash_secret(raw))
    )
    if refresh_token is None:
        return False
    if refresh_token.revoked_at is None:
        refresh_token.revoked_at = datetime.now(UTC)
        await session.commit()
        return True
    return False


async def list_api_keys(session: AsyncSession) -> list[ApiKey]:
    result = await session.scalars(
        select(ApiKey).where(ApiKey.user_id == DEFAULT_USER_ID).order_by(ApiKey.created_at.desc())
    )
    return list(result.all())


async def get_api_key(session: AsyncSession, key_id: UUID) -> ApiKey | None:
    return await session.scalar(
        select(ApiKey).where(ApiKey.id == key_id, ApiKey.user_id == DEFAULT_USER_ID)
    )


async def verify_api_key(session: AsyncSession, raw: str) -> ApiKey:
    key_hash = _hash_api_key(raw)
    api_key = await session.scalar(select(ApiKey).where(ApiKey.key_hash == key_hash))
    if api_key is None:
        raise ApiError(401, "INVALID_API_KEY", "API Key 无效或已吊销")
    if api_key.expires_at is not None and api_key.expires_at <= datetime.now(UTC):
        raise ApiError(401, "API_KEY_EXPIRED", "API Key 已过期")
    await session.execute(
        update(ApiKey).where(ApiKey.id == api_key.id).values(last_used_at=datetime.now(UTC))
    )
    return api_key
