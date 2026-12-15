import time
from typing import Dict, List, Optional, Tuple
from app.core.config import settings
from app.core.logging import get_logger
from app.infra.llm.chat_client import ChatModelClient
from app.rag.prompts import QUERY_REWRITE_SYSTEM_PROMPT

logger = get_logger(__name__)


class QueryRewriter:
    """
    多轮对话 Query Rewrite（轻量模型 Qwen2.5-7B-Instruct + Few-Shot 约束）：
    将指代不明的追问改写为自包含的单条检索查询，避免过度改写。
    """

    def __init__(self, chat_client: Optional[ChatModelClient] = None):
        self.chat_client = chat_client or ChatModelClient()

    async def rewrite(
        self,
        question: str,
        history: Optional[List[Dict]] = None,
    ) -> Tuple[str, float]:
        """返回 (改写后的查询, 耗时毫秒)"""
        if not settings.ENABLE_QUERY_REWRITE or not history:
            return question.strip(), 0.0

        recent = history[-settings.QUERY_REWRITE_HISTORY_COUNT :]
        history_lines = [
            f"{'用户' if m.get('sender') == 'user' else 'AI'}：{m.get('content', '')[:300]}"
            for m in recent
        ]
        user_prompt = (
            f"历史：\n" + "\n".join(history_lines) + f"\n当前问题：{question}\n输出："
        )

        start = time.perf_counter()
        try:
            rewritten = await self.chat_client.ainvoke_text(
                system_prompt=QUERY_REWRITE_SYSTEM_PROMPT,
                user_prompt=user_prompt,
                use_rewriter=True,
            )
            elapsed_ms = (time.perf_counter() - start) * 1000.0
            # 防护：取首行且避免异常长输出
            first_line = rewritten.splitlines()[0].strip() if rewritten else ""
            if first_line and len(first_line) <= 200:
                return first_line, elapsed_ms
            return question.strip(), elapsed_ms
        except Exception as e:
            elapsed_ms = (time.perf_counter() - start) * 1000.0
            logger.warning("Query Rewrite 失败，回退原问题: %s", e)
            return question.strip(), elapsed_ms
