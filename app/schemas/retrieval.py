from enum import Enum
from typing import Dict, List, Optional
from pydantic import BaseModel, Field
from app.schemas.api import CitationItem


class RetrievalMode(str, Enum):
    """检索模式（支持线上运行及离线消融对比）"""

    DENSE_ONLY = "dense_only"
    BM25_ONLY = "bm25_only"
    HYBRID = "hybrid"


class RetrievalFilter(BaseModel):
    """前置过滤条件（Pre-filtering，直接下推至 ES 查询）"""

    org_ids: Optional[List[str]] = None
    doc_ids: Optional[List[str]] = None
    version: Optional[str] = None
    status: Optional[str] = "active"


class RetrievedChild(BaseModel):
    """检索命中的候选子块"""

    child_id: str
    parent_id: str
    doc_id: str
    org_id: str = "default"
    parent_index: int = 0
    title: str = ""
    filename: str = ""
    version: str = "v1"
    section_path: str = ""
    page: int = 1
    content: str
    dense_rank: Optional[int] = None
    bm25_rank: Optional[int] = None
    rrf_score: float = 0.0
    rerank_score: Optional[float] = None


class ParentContext(BaseModel):
    """回溯后的父块及相邻上下文证据"""

    parent_id: str
    doc_id: str
    title: str
    filename: str
    storage_path: str = ""
    version: str
    section_path: str
    page_start: int
    page_end: int
    content: str
    top_score: float = 0.0


class StageLatency(BaseModel):
    """检索与问答各阶段耗时追踪（毫秒）"""

    rewrite_ms: float = 0.0
    embedding_ms: float = 0.0
    es_msearch_ms: float = 0.0
    rrf_ms: float = 0.0
    rerank_ms: float = 0.0
    parent_fetch_ms: float = 0.0
    compress_ms: float = 0.0
    total_retrieval_ms: float = 0.0


class RetrievalTrace(BaseModel):
    """完整检索链路追踪对象（同时供线上日志与离线 Eval 使用）"""

    original_query: str
    rewritten_query: str
    mode: RetrievalMode = RetrievalMode.HYBRID
    dense_count: int = 0
    bm25_count: int = 0
    fused_candidates: List[RetrievedChild] = Field(default_factory=list)
    reranked_children: List[RetrievedChild] = Field(default_factory=list)
    parent_contexts: List[ParentContext] = Field(default_factory=list)
    low_confidence_rejected: bool = False
    compressed: bool = False
    latency: StageLatency = Field(default_factory=StageLatency)
    extra: Dict[str, object] = Field(default_factory=dict)


class AnswerTraceResult(BaseModel):
    """端到端问答完整追踪对象（同源复用检索 Trace、上下文、正文与溯源）"""

    question: str
    answer_text: str = ""
    full_response: str = ""
    citations: List[CitationItem] = Field(default_factory=list)
    assembled_context: str = ""
    is_fallback_rejected: bool = False
    trace: RetrievalTrace
    generation_ms: float = 0.0
