import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.core.logging import setup_logging
from app.infra.db.session import close_db_engine
from app.infra.search.es_client import close_es_client
from app.rag.pipeline import RAGPipeline
from app.schemas.retrieval import RetrievalFilter, RetrievalMode
from eval.metrics import (
    compute_latency_percentiles,
    compute_recall_and_mrr,
    first_hit_rank,
)

# 标准消融实验组定义（严格对齐简历与笔记的 4 组对比）
ABLATION_EXPERIMENTS = [
    {
        "name": "1_dense_only",
        "mode": RetrievalMode.DENSE_ONLY,
        "rrf_top_k": 20,
        "enable_rerank": False,
    },
    {
        "name": "2_hybrid_rrf",
        "mode": RetrievalMode.HYBRID,
        "rrf_top_k": 20,
        "enable_rerank": False,
    },
    {
        "name": "3_hybrid_rerank_top50",
        "mode": RetrievalMode.HYBRID,
        "rrf_top_k": 50,
        "enable_rerank": True,
    },
    {
        "name": "4_hybrid_rerank_top20",
        "mode": RetrievalMode.HYBRID,
        "rrf_top_k": 20,
        "enable_rerank": True,
    },
]


def load_dataset(path: Path) -> List[Dict]:
    rows: List[Dict] = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


async def run_experiment(pipeline: RAGPipeline, samples: List[Dict], cfg: Dict, top_k: int) -> Dict:
    positive_ranks: List[Optional[int]] = []
    neg_total = 0
    neg_rejected = 0
    rerank_latencies: List[float] = []
    total_latencies: List[float] = []

    for sample in samples:
        filters = RetrievalFilter(org_ids=sample.get("org_ids"))
        trace, _ = await pipeline.retrieve(
            question=sample["query"],
            filters=filters,
            mode=cfg["mode"],
            rrf_top_k=cfg["rrf_top_k"],
            rerank_top_n=top_k,
            enable_rerank=cfg["enable_rerank"],
            fetch_parents=False,
        )
        rerank_latencies.append(trace.latency.rerank_ms)
        total_latencies.append(trace.latency.total_retrieval_ms)

        if sample.get("is_negative"):
            neg_total += 1
            if trace.low_confidence_rejected or not trace.reranked_children:
                neg_rejected += 1
        else:
            rank = first_hit_rank(
                trace.reranked_children,
                expected_titles=sample.get("expected_titles", []),
                expected_keywords=sample.get("expected_keywords", []),
                k=top_k,
            )
            positive_ranks.append(rank)

    recall, mrr = compute_recall_and_mrr(positive_ranks)
    rerank_stats = compute_latency_percentiles(rerank_latencies)
    total_stats = compute_latency_percentiles(total_latencies)
    reject_rate = (neg_rejected / neg_total) if neg_total else 1.0

    return {
        "experiment": cfg["name"],
        f"recall@{top_k}": round(recall * 100, 2),
        f"mrr@{top_k}": round(mrr, 4),
        "neg_reject_rate": round(reject_rate * 100, 2),
        "rerank_mean_ms": round(rerank_stats["mean_ms"], 1),
        "pipeline_p95_ms": round(total_stats["p95_ms"], 1),
    }


async def main(dataset_path: str, top_k: int) -> None:
    setup_logging()
    samples = load_dataset(Path(dataset_path))
    pipeline = RAGPipeline()

    print(f"加载评测集: {dataset_path} (共 {len(samples)} 条样本)\n")
    reports = []
    for cfg in ABLATION_EXPERIMENTS:
        report = await run_experiment(pipeline, samples, cfg, top_k=top_k)
        reports.append(report)
        print(json.dumps(report, ensure_ascii=False))

    await close_es_client()
    await close_db_engine()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="运行制度智能问答检索消融评测")
    parser.add_argument("--dataset", default="eval/datasets/sample.jsonl", help="JSONL 评测集路径")
    parser.add_argument("--top-k", type=int, default=5, help="Recall@K / MRR@K 的 K 值")
    args = parser.parse_args()
    asyncio.run(main(dataset_path=args.dataset, top_k=args.top_k))
