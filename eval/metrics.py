from typing import List, Optional, Sequence
import numpy as np
from app.schemas.retrieval import RetrievedChild


def is_hit(
    child: RetrievedChild,
    expected_titles: Sequence[str],
    expected_keywords: Sequence[str],
) -> bool:
    """
    文档/条款级命中判定（不绑定具体子块 ID，保证不同切片策略可横向对比）：
    1. 若标注了 expected_titles，要求命中文档标题或文件名包含其一；
    2. 若同时标注了 expected_keywords，要求命中的子块或章节路径命中至少一个条款关键词。
    """
    title_haystack = f"{child.title} {child.filename}"
    if expected_titles and not any(t in title_haystack for t in expected_titles):
        return False
    if expected_keywords:
        clause_haystack = f"{child.section_path} {child.content}"
        if not any(kw in clause_haystack for kw in expected_keywords):
            return False
    return True


def first_hit_rank(
    candidates: Sequence[RetrievedChild],
    expected_titles: Sequence[str],
    expected_keywords: Sequence[str],
    k: int = 5,
) -> Optional[int]:
    """返回前 K 条中首次命中的 1-based 排名，未命中返回 None"""
    for rank, child in enumerate(candidates[:k], start=1):
        if is_hit(child, expected_titles, expected_keywords):
            return rank
    return None


def compute_recall_and_mrr(
    ranks: List[Optional[int]],
) -> tuple[float, float]:
    """计算 Recall@K 与 MRR@K"""
    if not ranks:
        return 0.0, 0.0
    hits = [r for r in ranks if r is not None]
    recall = len(hits) / len(ranks)
    mrr = sum(1.0 / r for r in hits) / len(ranks)
    return recall, mrr


def compute_latency_percentiles(latencies_ms: List[float]) -> dict[str, float]:
    """计算 P50 / P95 / 均值延迟（毫秒）"""
    if not latencies_ms:
        return {"mean_ms": 0.0, "p50_ms": 0.0, "p95_ms": 0.0}
    arr = np.array(latencies_ms, dtype=float)
    return {
        "mean_ms": float(np.mean(arr)),
        "p50_ms": float(np.percentile(arr, 50)),
        "p95_ms": float(np.percentile(arr, 95)),
    }
