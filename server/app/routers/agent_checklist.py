"""智能体运行检查项：运行卡片上的用户备注清单。"""

from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent_runs import caller_from_payload, get_run
from app.auth import require_auth
from app.database import get_session
from app.errors import ApiError
from app.models import AgentRun, AgentRunItem
from app.repositories import next_sort_order
from app.schemas import ChecklistCreate, ChecklistResponse, ChecklistUpdate

router = APIRouter(prefix="/api/v1/agent-runs/{run_id}/items", tags=["agent-runs"])

AuthPayload = Annotated[dict[str, Any], Depends(require_auth)]
SessionDep = Annotated[AsyncSession, Depends(get_session)]


async def require_run(session: AsyncSession, run_id: UUID, payload: dict[str, Any]) -> AgentRun:
    """Read one run through the agent-run visibility rules shared by every caller."""
    return await get_run(session, run_id=run_id, caller=caller_from_payload(payload))


async def require_item(session: AsyncSession, run_id: UUID, item_id: UUID) -> AgentRunItem:
    item = await session.scalar(
        select(AgentRunItem).where(
            AgentRunItem.id == item_id,
            AgentRunItem.run_id == run_id,
        )
    )
    if item is None:
        raise ApiError(404, "AGENT_RUN_ITEM_NOT_FOUND", "检查项不存在")
    return item


@router.post("", response_model=ChecklistResponse, status_code=status.HTTP_201_CREATED)
async def create_item(
    run_id: UUID,
    body: ChecklistCreate,
    payload: AuthPayload,
    session: SessionDep,
):
    run = await require_run(session, run_id, payload)
    item = AgentRunItem(
        run_id=run.id,
        title=body.title,
        sort_order=await next_sort_order(session, AgentRunItem, AgentRunItem.run_id == run.id),
    )
    session.add(item)
    await session.commit()
    await session.refresh(item)
    return item


@router.patch("/{item_id}", response_model=ChecklistResponse)
async def update_item(
    run_id: UUID,
    item_id: UUID,
    body: ChecklistUpdate,
    payload: AuthPayload,
    session: SessionDep,
):
    await require_run(session, run_id, payload)
    item = await require_item(session, run_id, item_id)
    changes = body.model_dump(exclude_unset=True)
    if "is_completed" in changes and changes["is_completed"] != item.is_completed:
        item.completed_at = datetime.now(UTC) if changes["is_completed"] else None
    for key, value in changes.items():
        setattr(item, key, value)
    await session.commit()
    await session.refresh(item)
    return item


@router.delete("/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_item(
    run_id: UUID,
    item_id: UUID,
    payload: AuthPayload,
    session: SessionDep,
):
    await require_run(session, run_id, payload)
    item = await require_item(session, run_id, item_id)
    await session.delete(item)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
