from typing import List, Optional
import httpx
from app.core.config import settings
from app.core.exceptions import ModelClientError


class EmbeddingClient:
    """
    异步向量化客户端（默认 Qwen3-Embedding-8B，1024 维，OpenAI 兼容接口）。
    内置自动分批机制与 trust_env=False，避免长批量请求超限或被系统代理阻塞。
    """

    def __init__(
        self,
        api_base: Optional[str] = None,
        api_key: Optional[str] = None,
        model: Optional[str] = None,
        dimensions: Optional[int] = None,
        batch_size: Optional[int] = None,
    ):
        self.api_base = (api_base or settings.effective_embedding_base).rstrip("/")
        self.api_key = api_key or settings.effective_embedding_key
        self.model = model or settings.EMBEDDING_MODEL_NAME
        self.dimensions = dimensions or settings.EMBEDDING_DIM
        self.batch_size = batch_size or settings.EMBEDDING_BATCH_SIZE

    async def _embed_batch(self, texts: List[str]) -> List[List[float]]:
        if not self.api_key:
            raise ModelClientError("未配置 EMBEDDING_API_KEY / LLM_API_KEY")

        url = f"{self.api_base}/embeddings"
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": self.model,
            "input": texts,
            "dimensions": self.dimensions,
        }
        try:
            async with httpx.AsyncClient(trust_env=False, timeout=45.0) as client:
                resp = await client.post(url, headers=headers, json=payload)
                # 部分兼容服务不支持 dimensions 参数，遇 400 时自动降级不带该字段重试
                if resp.status_code == 400 and "dimensions" in payload:
                    payload.pop("dimensions")
                    resp = await client.post(url, headers=headers, json=payload)
                resp.raise_for_status()
                data = resp.json()["data"]
                sorted_data = sorted(data, key=lambda item: item["index"])
                return [item["embedding"] for item in sorted_data]
        except Exception as e:
            raise ModelClientError(f"Embedding 请求失败: {e}") from e

    async def aembed_documents(self, texts: List[str]) -> List[List[float]]:
        """批量向量化文档子块"""
        if not texts:
            return []
        all_vectors: List[List[float]] = []
        for i in range(0, len(texts), self.batch_size):
            batch = texts[i : i + self.batch_size]
            vectors = await self._embed_batch(batch)
            all_vectors.extend(vectors)
        return all_vectors

    async def aembed_query(self, text: str) -> List[float]:
        """向量化单条查询"""
        vectors = await self._embed_batch([text])
        return vectors[0]
