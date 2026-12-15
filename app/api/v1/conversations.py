from fastapi import APIRouter, Depends
from app.api.deps import get_history_repo
from app.infra.db.repositories.history_repo import HistoryRepository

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
