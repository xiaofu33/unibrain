import time
from typing import List, Optional, Tuple
import httpx
from app.core.config import settings
from app.core.logging import get_logger
from app.schemas.retrieval import RetrievedChild

logger = get_logger(__name__)


class RerankClient:
    """
    异步 Cross-Encoder 重排客户端（默认 bge-reranker-v2-m3）。
    兼容 SiliconFlow / Jina / vLLM / 智谱标准 Rerank HTTP 协议，并返回精确重排耗时。
    """

    def __init__(
        self,
        api_url: Optional[str] = None,
        api_key: Optional[str] = None,
        model: Optional[str] = None,
    ):
        self.api_url = api_url or settings.effective_rerank_url
        self.api_key = api_key or settings.effective_rerank_key
        self.model = model or settings.RERANK_MODEL_NAME

    async def arerank(
        self,
        query: str,
        candidates: List[RetrievedChild],
        top_n: int = 5,
    ) -> Tuple[List[RetrievedChild], float]:
        """
        对候选子块执行 Cross-Encoder 精排，返回 (TopN 重排结果, 耗时毫秒)。
        若重排服务不可用，自动降级返回 RRF 原始前 top_n 条，保障可用性。
        """
        if not candidates:
            return [], 0.0

        if not settings.ENABLE_RERANK or not self.api_key:
            return candidates[:top_n], 0.0

        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": self.model,
            "query": query,
            "documents": [c.content for c in candidates],
            "top_n": min(top_n, len(candidates)),
        }

        start = time.perf_counter()
        try:
            async with httpx.AsyncClient(trust_env=False, timeout=30.0) as client:
                resp = await client.post(self.api_url, headers=headers, json=payload)
                resp.raise_for_status()
                data = resp.json()

            elapsed_ms = (time.perf_counter() - start) * 1000.0
            results = data.get("results", [])

            reranked: List[RetrievedChild] = []
            for item in results:
                idx = int(item["index"])
                if 0 <= idx < len(candidates):
                    score = float(item.get("relevance_score", item.get("score", 0.0)))
                    doc = candidates[idx].model_copy(update={"rerank_score": score})
                    reranked.append(doc)

            reranked.sort(key=lambda x: x.rerank_score or 0.0, reverse=True)
            return reranked[:top_n], elapsed_ms
        except Exception as e:
            elapsed_ms = (time.perf_counter() - start) * 1000.0
            logger.warning("Rerank 调用失败，降级使用粗排 Top%d: %s", top_n, e)
            return candidates[:top_n], elapsed_ms
