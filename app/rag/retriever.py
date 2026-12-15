import time
from typing import Dict, List, Optional, Tuple
from app.core.config import settings
from app.infra.llm.embedding_client import EmbeddingClient
from app.infra.search.es_store import ElasticsearchChildStore
from app.schemas.retrieval import RetrievalFilter, RetrievalMode, RetrievedChild


def rrf_fuse_and_deduplicate(
    dense_results: List[RetrievedChild],
    bm25_results: List[RetrievedChild],
    rrf_k: int = 60,
    top_k: int = 20,
) -> List[RetrievedChild]:
    """
    应用层 child_id 去重 + 标准 RRF（Reciprocal Rank Fusion）融合排序：
    RRF_Score(d) = sum(1 / (k + rank_i(d))), 默认 k = 60。
    融合后严格截断至 Top-K（默认 Top20，用于控制下游 Cross-Encoder 重排耗时）。
    """
    merged: Dict[str, RetrievedChild] = {}

    for rank, item in enumerate(dense_results, start=1):
        cid = item.child_id
        score_delta = 1.0 / (rrf_k + rank)
        if cid not in merged:
            merged[cid] = item.model_copy(
                update={"dense_rank": rank, "rrf_score": score_delta}
            )
        else:
            existing = merged[cid]
            merged[cid] = existing.model_copy(
                update={
                    "dense_rank": existing.dense_rank or rank,
                    "rrf_score": existing.rrf_score + score_delta,
                }
            )

    for rank, item in enumerate(bm25_results, start=1):
        cid = item.child_id
        score_delta = 1.0 / (rrf_k + rank)
        if cid not in merged:
            merged[cid] = item.model_copy(
                update={"bm25_rank": rank, "rrf_score": score_delta}
            )
        else:
            existing = merged[cid]
            merged[cid] = existing.model_copy(
                update={
                    "bm25_rank": existing.bm25_rank or rank,
                    "rrf_score": existing.rrf_score + score_delta,
                }
            )

    ranked = sorted(
        merged.values(),
        key=lambda x: (
            -x.rrf_score,
            x.dense_rank if x.dense_rank is not None else 10**6,
            x.bm25_rank if x.bm25_rank is not None else 10**6,
        ),
    )
    return ranked[:top_k]


class HybridRetriever:
    """
    Dense + BM25 混合检索器：
    1. 前置权限与元数据过滤（org_id IN [...] / version / status）；
    2. 单次 ES _msearch 并发召回 Dense 与 BM25 候选子块；
    3. 应用层按 child_id 去重 + RRF(k=60) 融合排序并截断 Top-K。
    """

    def __init__(
        self,
        es_store: Optional[ElasticsearchChildStore] = None,
        embedding_client: Optional[EmbeddingClient] = None,
    ):
        self.es_store = es_store or ElasticsearchChildStore()
        self.embedding_client = embedding_client or EmbeddingClient()

    async def retrieve(
        self,
        query: str,
        mode: RetrievalMode = RetrievalMode.HYBRID,
        filters: Optional[RetrievalFilter] = None,
        dense_top_k: Optional[int] = None,
        bm25_top_k: Optional[int] = None,
        rrf_k: Optional[int] = None,
        rrf_top_k: Optional[int] = None,
    ) -> Tuple[List[RetrievedChild], Dict[str, float], int, int]:
        """
        执行召回与融合，返回：
        (融合截断后的候选子块列表, 耗时统计字典, dense召回数, bm25召回数)
        """
        d_k = dense_top_k or settings.DENSE_TOP_K
        b_k = bm25_top_k or settings.BM25_TOP_K
        k_param = rrf_k or settings.RRF_K
        final_top_k = rrf_top_k or settings.RRF_TOP_K

        timings = {"embedding_ms": 0.0, "es_msearch_ms": 0.0, "rrf_ms": 0.0}

        # 1. 仅当需要向量路时计算 Query Embedding
        query_vector: Optional[List[float]] = None
        if mode in (RetrievalMode.HYBRID, RetrievalMode.DENSE_ONLY):
            t0 = time.perf_counter()
            query_vector = await self.embedding_client.aembed_query(query)
            timings["embedding_ms"] = (time.perf_counter() - t0) * 1000.0

        # 2. 单次 ES _msearch 并发执行双路查询
        t1 = time.perf_counter()
        dense_hits, bm25_hits = await self.es_store.msearch_dense_and_bm25(
            query_text=query,
            query_vector=query_vector,
            mode=mode,
            filters=filters,
            dense_top_k=d_k,
            bm25_top_k=b_k,
        )
        timings["es_msearch_ms"] = (time.perf_counter() - t1) * 1000.0

        # 3. child_id 去重 + RRF 融合排序 + Top-K 截断
        t2 = time.perf_counter()
        fused = rrf_fuse_and_deduplicate(
            dense_results=dense_hits,
            bm25_results=bm25_hits,
            rrf_k=k_param,
            top_k=final_top_k,
        )
        timings["rrf_ms"] = (time.perf_counter() - t2) * 1000.0

        return fused, timings, len(dense_hits), len(bm25_hits)
