import time
import urllib.parse
from typing import AsyncIterator, Dict, List, Optional, Tuple
from app.core.config import settings
from app.core.logging import get_logger
from app.infra.db.repositories.document_repo import DocumentRepository
from app.infra.db.repositories.history_repo import HistoryRepository
from app.infra.llm.chat_client import ChatModelClient
from app.infra.llm.rerank_client import RerankClient
from app.rag.citation_normalizer import (
    normalize_book_titles,
    normalize_book_titles_stream,
)
from app.rag.context_builder import ParentContextBuilder
from app.rag.prompts import (
    LOW_CONFIDENCE_FALLBACK_MSG,
    QA_SYSTEM_PROMPT,
    build_qa_user_prompt,
)
from app.rag.query_rewriter import QueryRewriter
from app.rag.retriever import HybridRetriever
from app.schemas.api import CitationItem
from app.schemas.retrieval import (
    AnswerTraceResult,
    ParentContext,
    RetrievalFilter,
    RetrievalMode,
    RetrievalTrace,
    StageLatency,
)

logger = get_logger(__name__)


class RAGPipeline:
    """
    在线制度问答主编排（同时作为离线 Eval 的同源检索入口）：
    Query Rewrite -> ES _msearch (Dense+BM25+org_id Filter) -> child_id去重+RRF(Top20)
        -> Rerank(Top20->Top5) -> 低置信度兜底 -> PG父块回溯(+35K抽取压缩) -> 强约束流式生成 + 溯源。
    """

    def __init__(
        self,
        query_rewriter: Optional[QueryRewriter] = None,
        retriever: Optional[HybridRetriever] = None,
        rerank_client: Optional[RerankClient] = None,
        context_builder: Optional[ParentContextBuilder] = None,
        chat_client: Optional[ChatModelClient] = None,
        history_repo: Optional[HistoryRepository] = None,
        doc_repo: Optional[DocumentRepository] = None,
    ):
        self.query_rewriter = query_rewriter or QueryRewriter()
        self.retriever = retriever or HybridRetriever()
        self.rerank_client = rerank_client or RerankClient()
        self.context_builder = context_builder or ParentContextBuilder()
        self.chat_client = chat_client or ChatModelClient()
        self.history_repo = history_repo or HistoryRepository()
        self.doc_repo = doc_repo or DocumentRepository()

    async def retrieve(
        self,
        question: str,
        history: Optional[List[Dict]] = None,
        filters: Optional[RetrievalFilter] = None,
        mode: RetrievalMode = RetrievalMode.HYBRID,
        rrf_top_k: Optional[int] = None,
        rerank_top_n: Optional[int] = None,
        enable_rerank: Optional[bool] = None,
        fetch_parents: bool = True,
    ) -> Tuple[RetrievalTrace, str]:
        """
        执行完整检索、精排与父块回溯，返回 (RetrievalTrace, 拼装后的上下文文本)。
        离线评测可直接调用此方法并自由切换 mode / rrf_top_k / enable_rerank。
        """
        total_start = time.perf_counter()
        latency = StageLatency()

        # 1. 多轮对话 Query Rewrite
        rewritten_query, latency.rewrite_ms = await self.query_rewriter.rewrite(
            question, history
        )

        # 2. ES _msearch 双路召回 + child_id 去重 + RRF 融合截断（默认 Top20）
        fused_candidates, ret_timings, dense_cnt, bm25_cnt = await self.retriever.retrieve(
            query=rewritten_query,
            mode=mode,
            filters=filters,
            rrf_top_k=rrf_top_k,
        )
        latency.embedding_ms = ret_timings["embedding_ms"]
        latency.es_msearch_ms = ret_timings["es_msearch_ms"]
        latency.rrf_ms = ret_timings["rrf_ms"]

        # 3. Rerank 精排（默认 Top20 -> Top5）
        use_rerank = settings.ENABLE_RERANK if enable_rerank is None else enable_rerank
        top_n = rerank_top_n or settings.RERANK_TOP_N

        if use_rerank and fused_candidates:
            reranked, latency.rerank_ms = await self.rerank_client.arerank(
                query=rewritten_query,
                candidates=fused_candidates,
                top_n=top_n,
            )
        else:
            reranked = fused_candidates[:top_n]

        # 4. 低置信度拦截判定（仅在 Rerank 返回了真实分数时启用）
        low_confidence = False
        if not reranked:
            low_confidence = True
        elif (
            use_rerank
            and reranked[0].rerank_score is not None
            and reranked[0].rerank_score < settings.RERANK_SCORE_THRESHOLD
        ):
            low_confidence = True

        # 5. 通过 parent_id 回溯 PG 父块 + 抽取式压缩
        parent_contexts: List[ParentContext] = []
        assembled_context = ""
        compressed = False
        if fetch_parents and reranked and not low_confidence:
            (
                parent_contexts,
                assembled_context,
                compressed,
                latency.parent_fetch_ms,
                latency.compress_ms,
            ) = await self.context_builder.build(rewritten_query, reranked)

        latency.total_retrieval_ms = (time.perf_counter() - total_start) * 1000.0

        trace = RetrievalTrace(
            original_query=question,
            rewritten_query=rewritten_query,
            mode=mode,
            dense_count=dense_cnt,
            bm25_count=bm25_cnt,
            fused_candidates=fused_candidates,
            reranked_children=reranked,
            parent_contexts=parent_contexts,
            low_confidence_rejected=low_confidence,
            compressed=compressed,
            latency=latency,
        )
        return trace, assembled_context

    @staticmethod
    def build_citations(
        parent_contexts: List[ParentContext],
        storage_path_map: Optional[Dict[str, str]] = None,
    ) -> List[CitationItem]:
        """构建去重后的强制溯源引用列表"""
        citations: List[CitationItem] = []
        seen = set()
        for ctx in parent_contexts:
            key = (ctx.doc_id, ctx.section_path, ctx.page_start)
            if key in seen:
                continue
            seen.add(key)
            rel_path = (storage_path_map or {}).get(ctx.doc_id) or ctx.storage_path or ctx.filename
            # 保留目录分隔符 /，仅对路径各段中的中文及特殊字符做 URL 编码
            safe_path = urllib.parse.quote(rel_path.lstrip("/"), safe="/")
            citations.append(
                CitationItem(
                    doc_id=ctx.doc_id,
                    title=ctx.title,
                    filename=ctx.filename,
                    version=ctx.version,
                    section_path=ctx.section_path,
                    page=ctx.page_start,
                    url=f"/static/uploads/{safe_path}#page={ctx.page_start}",
                )
            )
        return citations

    async def answer_stream(
        self,
        question: str,
        session_id: Optional[str] = None,
        filters: Optional[RetrievalFilter] = None,
    ) -> AsyncIterator[str]:
        """流式执行制度问答并附带强制溯源原文链接"""
        history = await self.history_repo.get_messages(session_id) if session_id else []
        trace, context = await self.retrieve(
            question=question,
            history=history,
            filters=filters,
        )

        logger.info(
            "检索链路完成 | query='%s' | rewritten='%s' | dense=%d | bm25=%d | fused=%d | "
            "rerank_ms=%.1f | total_ms=%.1f | rejected=%s",
            question[:30],
            trace.rewritten_query[:30],
            trace.dense_count,
            trace.bm25_count,
            len(trace.fused_candidates),
            trace.latency.rerank_ms,
            trace.latency.total_retrieval_ms,
            trace.low_confidence_rejected,
        )

        if trace.low_confidence_rejected or not context:
            yield LOW_CONFIDENCE_FALLBACK_MSG
            return

        allowed_titles = [ctx.title for ctx in trace.parent_contexts if ctx.title]
        user_prompt = build_qa_user_prompt(
            context=context,
            question=question,
            allowed_titles=allowed_titles,
        )
        raw_stream = self.chat_client.astream_answer(
            system_prompt=QA_SYSTEM_PROMPT,
            user_prompt=user_prompt,
        )
        async for delta in normalize_book_titles_stream(
            raw_stream,
            canonical_titles=allowed_titles,
            context_text=context,
        ):
            yield delta

        doc_ids = list({ctx.doc_id for ctx in trace.parent_contexts if ctx.doc_id})
        storage_path_map: Dict[str, str] = {}
        if doc_ids:
            try:
                storage_path_map = await self.doc_repo.get_storage_paths_by_doc_ids(doc_ids)
            except Exception as e:
                logger.warning("查询文档存储路径失败，回退使用 filename 拼接溯源链接: %s", e)

        citations = self.build_citations(trace.parent_contexts, storage_path_map=storage_path_map)
        if citations:
            # 使用标准 Markdown 分隔线与空行，避免 <hr/> 触发 CommonMark HTML Block 吞并后续链接
            yield "\n\n---\n\n**📚 制度原文溯源：**\n\n"
            for c in citations:
                sec = f" · {c.section_path}" if c.section_path else ""
                yield f"- [《{c.title}》（{c.version}{sec}，第{c.page}页）]({c.url})\n"

    async def answer(
        self,
        question: str,
        session_id: Optional[str] = None,
        filters: Optional[RetrievalFilter] = None,
    ) -> str:
        """非流式问答适配"""
        parts: List[str] = []
        async for chunk in self.answer_stream(question, session_id=session_id, filters=filters):
            parts.append(chunk)
        return "".join(parts)

    async def answer_with_trace(
        self,
        question: str,
        history: Optional[List[Dict[str, str]]] = None,
        filters: Optional[RetrievalFilter] = None,
        mode: RetrievalMode = RetrievalMode.HYBRID,
        rrf_top_k: Optional[int] = None,
        rerank_top_n: Optional[int] = None,
        enable_rerank: Optional[bool] = None,
    ) -> AnswerTraceResult:
        """
        非流式只读评测入口（同源复用真实检索、Prompt 与溯源逻辑）：
        - 直接接收内存态 history（支撑确定性多轮评测，不读写 PostgreSQL）；
        - 返回正文、溯源、实际送入模型的上下文、检索 Trace 与生成耗时。
        """
        trace, context = await self.retrieve(
            question=question,
            history=history,
            filters=filters,
            mode=mode,
            rrf_top_k=rrf_top_k,
            rerank_top_n=rerank_top_n,
            enable_rerank=enable_rerank,
            fetch_parents=True,
        )

        if trace.low_confidence_rejected or not context:
            return AnswerTraceResult(
                question=question,
                answer_text=LOW_CONFIDENCE_FALLBACK_MSG,
                full_response=LOW_CONFIDENCE_FALLBACK_MSG,
                citations=[],
                assembled_context=context,
                is_fallback_rejected=True,
                trace=trace,
                generation_ms=0.0,
            )

        gen_start = time.perf_counter()
        allowed_titles = [ctx.title for ctx in trace.parent_contexts if ctx.title]
        user_prompt = build_qa_user_prompt(
            context=context,
            question=question,
            allowed_titles=allowed_titles,
        )
        raw_answer_text = await self.chat_client.ainvoke_text(
            system_prompt=QA_SYSTEM_PROMPT,
            user_prompt=user_prompt,
            use_rewriter=False,
        )
        answer_text = normalize_book_titles(
            raw_answer_text,
            canonical_titles=allowed_titles,
            context_text=context,
        )
        generation_ms = (time.perf_counter() - gen_start) * 1000.0

        doc_ids = list({ctx.doc_id for ctx in trace.parent_contexts if ctx.doc_id})
        storage_path_map: Dict[str, str] = {}
        if doc_ids:
            try:
                storage_path_map = await self.doc_repo.get_storage_paths_by_doc_ids(doc_ids)
            except Exception as e:
                logger.warning("查询文档存储路径失败，回退使用 filename 拼接溯源链接: %s", e)

        citations = self.build_citations(trace.parent_contexts, storage_path_map=storage_path_map)
        full_parts = [answer_text]
        if citations:
            full_parts.append("\n\n---\n\n**📚 制度原文溯源：**\n\n")
            for c in citations:
                sec = f" · {c.section_path}" if c.section_path else ""
                full_parts.append(f"- [《{c.title}》（{c.version}{sec}，第{c.page}页）]({c.url})\n")

        return AnswerTraceResult(
            question=question,
            answer_text=answer_text,
            full_response="".join(full_parts),
            citations=citations,
            assembled_context=context,
            is_fallback_rejected=False,
            trace=trace,
            generation_ms=generation_ms,
        )
