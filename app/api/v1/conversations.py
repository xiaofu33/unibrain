from fastapi import APIRouter, Depends, HTTPException
from app.api.deps import get_history_repo
from app.infra.db.repositories.history_repo import HistoryRepository
from app.schemas.api import ConversationUpdateRequest

router = APIRouter()


@router.post("/conversations")
async def create_conversation(
    history_repo: HistoryRepository = Depends(get_history_repo),
):
    session_id = await history_repo.create_conversation("新对话")
    return {"session_id": session_id}


@router.get("/conversations")
async def list_conversations(
    history_repo: HistoryRepository = Depends(get_history_repo),
):
    convs = await history_repo.list_conversations()
    return {"conversations": convs}


@router.get("/conversations/{session_id}/messages")
async def get_messages(
    session_id: str,
    history_repo: HistoryRepository = Depends(get_history_repo),
):
    msgs = await history_repo.get_messages(session_id)
    return {"messages": msgs}


@router.patch("/conversations/{session_id}")
async def rename_conversation(
    session_id: str,
    payload: ConversationUpdateRequest,
    history_repo: HistoryRepository = Depends(get_history_repo),
):
    if not payload.title.strip():
        raise HTTPException(status_code=400, detail="会话标题不能为空")
    updated = await history_repo.rename_conversation(session_id, payload.title)
    if not updated:
        raise HTTPException(status_code=404, detail="会话不存在")
    return {"conversation": updated}


@router.delete("/conversations/{session_id}")
async def delete_conversation(
    session_id: str,
    history_repo: HistoryRepository = Depends(get_history_repo),
):
    deleted = await history_repo.delete_conversation(session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="会话不存在")
    return {"deleted": True, "session_id": session_id}
