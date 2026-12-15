import json
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from app.api.deps import get_history_repo, get_rag_pipeline
from app.core.logging import get_logger
from app.infra.db.repositories.history_repo import HistoryRepository
from app.rag.pipeline import RAGPipeline
from app.schemas.api import ChatRequest
from app.schemas.retrieval import RetrievalFilter

logger = get_logger(__name__)
router = APIRouter()


@router.post("/chat")
async def chat_stream(
    request: ChatRequest,
    rag_pipeline: RAGPipeline = Depends(get_rag_pipeline),
    history_repo: HistoryRepository = Depends(get_history_repo),
):
    """SSE 流式制度智能问答接口（支持 org_ids 权限隔离与版本前置过滤）"""
    try:
        session_id = request.session_id
        if not session_id:
            session_id = await history_repo.create_conversation("新对话")

        await history_repo.add_message(session_id, "user", request.question)

        filters = RetrievalFilter(
            org_ids=request.org_ids,
            doc_ids=request.doc_ids,
            version=request.version,
        )

        async def event_generator():
            full_answer = ""
            async for chunk in rag_pipeline.answer_stream(
                question=request.question,
                session_id=session_id,
                filters=filters,
            ):
                full_answer += chunk
                payload = json.dumps(
                    {"delta": chunk, "session_id": session_id},
                    ensure_ascii=False,
                )
                yield f"data: {payload}\n\n"

            await history_repo.add_message(session_id, "ai", full_answer)

        return StreamingResponse(event_generator(), media_type="text/event-stream")
    except Exception as e:
        logger.exception("问答请求异常")
        raise HTTPException(status_code=500, detail=str(e))
