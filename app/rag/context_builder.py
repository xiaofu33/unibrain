import time
from typing import Dict, List, Optional, Tuple
from app.core.config import settings
from app.core.logging import get_logger
from app.infra.db.repositories.chunk_repo import ParentChunkRepository
from app.infra.llm.chat_client import ChatModelClient
from app.rag.prompts import EXTRACTIVE_COMPRESS_SYSTEM_PROMPT
from app.schemas.retrieval import ParentContext, RetrievedChild

logger = get_logger(__name__)


class ParentContextBuilder:
    """
    父块回溯与上下文构建器：
    1. 命中子块后按 parent_id 去重并从 PostgreSQL 批量回溯父块原文；
    2. 按需拉取同文档相邻父块（parent_index ± 1）补充制度上下文；
    3. 总字符超过安全阈值（默认 35K）时，触发抽取式压缩，避免大海捞针与延迟飙升。
    """

    def __init__(
        self,
        chunk_repo: Optional[ParentChunkRepository] = None,
        chat_client: Optional[ChatModelClient] = None,
    ):
        self.chunk_repo = chunk_repo or ParentChunkRepository()
        self.chat_client = chat_client or ChatModelClient()

    async def build(
        self,
        query: str,
        reranked_children: List[RetrievedChild],
        include_adjacent: Optional[bool] = None,
    ) -> Tuple[List[ParentContext], str, bool, float, float]:
        """
        返回：(父块上下文列表, 拼装后的上下文字符串, 是否触发压缩, 回溯耗时ms, 压缩耗时ms)
        """
        if not reranked_children:
            return [], "", False, 0.0, 0.0

        use_adjacent = (
            settings.ENABLE_ADJACENT_PARENT
            if include_adjacent is None
            else include_adjacent
        )

        # 1. 按 parent_id 去重并保留每个父块的最高相关度分与排序顺序
        ordered_parent_ids: List[str] = []
        best_child_by_parent: Dict[str, RetrievedChild] = {}
        for child in reranked_children:
            pid = child.parent_id
            if not pid:
                continue
            if pid not in best_child_by_parent:
                ordered_parent_ids.append(pid)
                best_child_by_parent[pid] = child

        t0 = time.perf_counter()
        parent_map = await self.chunk_repo.get_by_ids(ordered_parent_ids)

        # 2. 按需拉取相邻父块（仅在命中父块正文偏短时补充前后文）
        adjacent_map = {}
        if use_adjacent and parent_map:
            adj_keys: List[Tuple[str, int]] = []
            existing_keys = {(p.doc_id, p.parent_index) for p in parent_map.values()}
            for pid in ordered_parent_ids:
                p_row = parent_map.get(pid)
                if p_row and len(p_row.content) < 1200:
                    for offset in (-1, 1):
                        cand = (p_row.doc_id, p_row.parent_index + offset)
                        if cand[1] >= 0 and cand not in existing_keys:
                            adj_keys.append(cand)
            if adj_keys:
                adjacent_map = await self.chunk_repo.get_adjacent_chunks(adj_keys)

        fetch_ms = (time.perf_counter() - t0) * 1000.0

        # 3. 组装父块上下文对象（若 PG 查不到则回退使用命中的子块原文）
        contexts: List[ParentContext] = []
        for pid in ordered_parent_ids:
            child = best_child_by_parent[pid]
            score = child.rerank_score if child.rerank_score is not None else child.rrf_score
            p_row = parent_map.get(pid)

            if p_row:
                parts: List[str] = []
                prev_row = adjacent_map.get((p_row.doc_id, p_row.parent_index - 1))
                next_row = adjacent_map.get((p_row.doc_id, p_row.parent_index + 1))
                if prev_row:
                    parts.append(f"[上文参考 - {prev_row.section_path}]\n{prev_row.content[:800]}")
                parts.append(p_row.content)
                if next_row:
                    parts.append(f"[下文参考 - {next_row.section_path}]\n{next_row.content[:800]}")

                meta = p_row.metadata_json or {}
                contexts.append(
                    ParentContext(
                        parent_id=p_row.parent_id,
                        doc_id=p_row.doc_id,
                        title=meta.get("title") or child.title,
                        filename=meta.get("filename") or child.filename,
                        storage_path=meta.get("storage_path") or "",
                        version=meta.get("version") or child.version,
                        section_path=p_row.section_path or child.section_path,
                        page_start=p_row.page_start,
                        page_end=p_row.page_end,
                        content="\n\n".join(parts),
                        top_score=score,
                    )
                )
            else:
                contexts.append(
                    ParentContext(
                        parent_id=pid,
                        doc_id=child.doc_id,
                        title=child.title,
                        filename=child.filename,
                        version=child.version,
                        section_path=child.section_path,
                        page_start=child.page,
                        page_end=child.page,
                        content=child.content,
                        top_score=score,
                    )
                )

        # 4. 格式化拼装上下文
        formatted_blocks = [
            (
                f"=== 证据 {idx} ===\n"
                f"制度：《{ctx.title}》 | 版本：{ctx.version} | "
                f"章节：{ctx.section_path} | 页码：第{ctx.page_start}页\n"
                f"{ctx.content}"
            )
            for idx, ctx in enumerate(contexts, start=1)
        ]
        assembled_context = "\n\n".join(formatted_blocks)

        # 5. 超阈值（默认 35K 字符）触发抽取式上下文压缩
        compressed = False
        compress_ms = 0.0
        if len(assembled_context) > settings.CONTEXT_COMPRESS_CHAR_LIMIT:
            t1 = time.perf_counter()
            try:
                assembled_context = await self.chat_client.ainvoke_text(
                    system_prompt=EXTRACTIVE_COMPRESS_SYSTEM_PROMPT,
                    user_prompt=f"【用户问题】\n{query}\n\n【候选制度原文】\n{assembled_context}",
                    use_rewriter=False,
                )
                compressed = True
            except Exception as e:
                logger.warning("抽取式上下文压缩失败，降级截断保留前 35K 字符: %s", e)
                assembled_context = assembled_context[: settings.CONTEXT_COMPRESS_CHAR_LIMIT]
            compress_ms = (time.perf_counter() - t1) * 1000.0

        return contexts, assembled_context, compressed, fetch_ms, compress_ms
