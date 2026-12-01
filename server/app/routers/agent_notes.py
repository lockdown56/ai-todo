"""智能体运行备注：卡片上的一条自由文本用户备注。"""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent_runs import caller_from_payload, get_run
from app.auth import require_auth
from app.database import get_session
from app.schemas import AgentRunNoteResponse, AgentRunNoteUpdate

router = APIRouter(prefix="/api/v1/agent-runs/{run_id}/note", tags=["agent-runs"])

AuthPayload = Annotated[dict[str, Any], Depends(require_auth)]
SessionDep = Annotated[AsyncSession, Depends(get_session)]


@router.put("", response_model=AgentRunNoteResponse)
async def set_note(
    run_id: UUID,
    body: AgentRunNoteUpdate,
    payload: AuthPayload,
    session: SessionDep,
):
    """保存运行备注。

    备注是用户的批注，与检查项同源：只改写 ``note`` 字段，不改变运行的
    ``status``、``version``、``updated_at`` 和 ``status_changed_at``，因此
    智能体下一次带上 ``expected_version`` 的上报不会因为用户写备注而冲突。
    """
    run = await get_run(session, run_id=run_id, caller=caller_from_payload(payload))
    run.note = body.note
    await session.commit()
    return AgentRunNoteResponse(note=run.note)
