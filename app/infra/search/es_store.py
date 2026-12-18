from typing import Any, Dict, List, Optional, Tuple
from elasticsearch import AsyncElasticsearch
from elasticsearch.helpers import async_bulk
from app.core.config import settings
from app.core.logging import get_logger
from app.infra.search.es_client import get_es_client
from app.infra.search.mapping import build_child_chunk_index_body
from app.schemas.document import ChildChunkSchema
from app.schemas.retrieval import RetrievalFilter, RetrievalMode, RetrievedChild

logger = get_logger(__name__)


class ElasticsearchChildStore:
    """Elasticsearch 8.x 子块存储与 _msearch 双路混合检索封装"""

    def __init__(
        self,
        client: Optional[AsyncElasticsearch] = None,
        index_name: Optional[str] = None,
    ):
        self._client = client or get_es_client()
        self.index_name = index_name or settings.ES_INDEX_NAME

    async def ensure_index(self, recreate: bool = False) -> None:
        """确保子块索引存在且包含显式 Mapping"""
        exists = await self._client.indices.exists(index=self.index_name)
        if exists and recreate:
            await self._client.indices.delete(index=self.index_name)
            exists = False
            logger.warning("已删除旧 ES 索引准备重建: %s", self.index_name)

        if not exists:
            body = build_child_chunk_index_body()
            await self._client.indices.create(index=self.index_name, body=body)
            logger.info("已创建 ES 索引及显式 Mapping: %s", self.index_name)
        else:
            # 兼容存量索引：幂等补齐热更新新增字段映射
            try:
                await self._client.indices.put_mapping(
                    index=self.index_name,
                    properties={
                        "doc_group_id": {"type": "keyword"},
                        "revision_seq": {"type": "integer"},
                    },
                )
            except Exception as e:
                logger.debug("ES 存量索引补充 Mapping 跳过: %s", e)

    async def bulk_index_children(self, children: List[ChildChunkSchema]) -> int:
        """批量写入子块（以 child_id 作为 ES _id，天然幂等）"""
        if not children:
            return 0

        await self.ensure_index()
        actions = []
        for child in children:
            if not child.embedding:
                raise ValueError(f"子块 {child.child_id} 缺少 embedding 向量，无法写入 ES")
            actions.append(
                {
                    "_index": self.index_name,
                    "_id": child.child_id,
                    "_source": {
                        "child_id": child.child_id,
                        "parent_id": child.parent_id,
                        "doc_id": child.doc_id,
                        "doc_group_id": child.doc_group_id or child.doc_id,
                        "org_id": child.org_id,
                        "parent_index": child.parent_index,
                        "child_index": child.child_index,
                        "title": child.title,
                        "filename": child.filename,
                        "version": child.version,
                        "revision_seq": child.revision_seq,
                        "status": child.status,
                        "section_path": child.section_path,
                        "page": child.page,
                        "summary": child.summary,
                        "keywords": child.keywords,
                        "content": child.content,
                        "raw_content": child.raw_content,
                        "embedding": child.embedding,
                    },
                }
            )

        success, errors = await async_bulk(self._client, actions, raise_on_error=False)
        if errors:
            logger.error("ES 批量写入存在失败项: %s", errors[:3])
        await self._client.indices.refresh(index=self.index_name)
        logger.info("ES 子块写入完成: 成功 %d / 总计 %d", success, len(children))
        return success

    async def delete_by_doc_id(self, doc_id: str) -> int:
        """按 doc_id 删除对应文档的全部子块"""
        exists = await self._client.indices.exists(index=self.index_name)
        if not exists:
            return 0
        resp = await self._client.delete_by_query(
            index=self.index_name,
            body={"query": {"term": {"doc_id": doc_id}}},
            refresh=True,
        )
        deleted = int(resp.get("deleted", 0))
        logger.info("已从 ES 删除文档 %s 的 %d 条子块", doc_id, deleted)
        return deleted

    async def update_status_by_doc_id(self, doc_id: str, status: str) -> int:
        """按 doc_id 原子更新子块状态（支撑蓝绿切换 active/deprecated 与秒级回滚）"""
        exists = await self._client.indices.exists(index=self.index_name)
        if not exists:
            return 0
        resp = await self._client.update_by_query(
            index=self.index_name,
            body={
                "query": {"term": {"doc_id": doc_id}},
                "script": {
                    "source": "ctx._source.status = params.status",
                    "lang": "painless",
                    "params": {"status": status},
                },
            },
            refresh=True,
            conflicts="proceed",
        )
        updated = int(resp.get("updated", 0))
        logger.info("已更新 ES 文档 %s 的 %d 条子块状态为 %s", doc_id, updated, status)
        return updated

    @staticmethod
    def build_filter_clauses(filters: Optional[RetrievalFilter]) -> List[Dict[str, Any]]:
        """
        构建前置过滤条件（Pre-filtering）：
        - org_id IN [...] 权限隔离（直接命中倒排与 Bitset 缓存）
        - doc_id / version / status 元数据过滤
        - 默认强过滤 status='active'，确保影子入库（indexing）与已废止（deprecated）文档不被召回
        """
        if not filters:
            return [{"term": {"status": "active"}}]
        clauses: List[Dict[str, Any]] = []
        if filters.org_ids:
            clauses.append({"terms": {"org_id": filters.org_ids}})
        if filters.doc_ids:
            clauses.append({"terms": {"doc_id": filters.doc_ids}})
        if filters.version:
            clauses.append({"term": {"version": filters.version}})
        if filters.status:
            clauses.append({"term": {"status": filters.status}})
        return clauses

    def _build_dense_body(
        self,
        query_vector: List[float],
        top_k: int,
        filter_clauses: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        knn: Dict[str, Any] = {
            "field": "embedding",
            "query_vector": query_vector,
            "k": top_k,
            "num_candidates": max(top_k * 3, 100),
        }
        if filter_clauses:
            knn["filter"] = {"bool": {"filter": filter_clauses}}
        return {
            "size": top_k,
            "knn": knn,
            "_source": {"excludes": ["embedding"]},
        }

    def _build_bm25_body(
        self,
        query_text: str,
        top_k: int,
        filter_clauses: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        bool_query: Dict[str, Any] = {
            "must": [
                {
                    "multi_match": {
                        "query": query_text,
                        "fields": [
                            "content^1.0",
                            "title^2.0",
                            "section_path^1.5",
                            "keywords^1.5",
                            "summary^1.2",
                        ],
                    }
                }
            ]
        }
        if filter_clauses:
            bool_query["filter"] = filter_clauses
        return {
            "size": top_k,
            "query": {"bool": bool_query},
            "_source": {"excludes": ["embedding"]},
        }

    @staticmethod
    def _hits_to_children(hits: List[Dict[str, Any]], channel: str) -> List[RetrievedChild]:
        results: List[RetrievedChild] = []
        for rank, hit in enumerate(hits, start=1):
            src = hit.get("_source", {})
            child = RetrievedChild(
                child_id=src.get("child_id") or hit.get("_id", ""),
                parent_id=src.get("parent_id", ""),
                doc_id=src.get("doc_id", ""),
                org_id=src.get("org_id", "default"),
                parent_index=int(src.get("parent_index", 0)),
                title=src.get("title", ""),
                filename=src.get("filename", ""),
                version=src.get("version", "v1"),
                section_path=src.get("section_path", ""),
                page=int(src.get("page", 1)),
                content=src.get("content", ""),
                dense_rank=rank if channel == "dense" else None,
                bm25_rank=rank if channel == "bm25" else None,
            )
            results.append(child)
        return results

    async def msearch_dense_and_bm25(
        self,
        query_text: str,
        query_vector: Optional[List[float]],
        mode: RetrievalMode = RetrievalMode.HYBRID,
        filters: Optional[RetrievalFilter] = None,
        dense_top_k: int = 30,
        bm25_top_k: int = 30,
    ) -> Tuple[List[RetrievedChild], List[RetrievedChild]]:
        """
        通过单次 ES _msearch（单次 HTTP RTT、ES 内部并行）执行 Dense 与 BM25 召回。
        支持按 mode 切换 dense_only / bm25_only / hybrid，供线上与消融评测共用。
        """
        exists = await self._client.indices.exists(index=self.index_name)
        if not exists:
            return [], []

        filter_clauses = self.build_filter_clauses(filters)
        searches: List[Dict[str, Any]] = []
        channels: List[str] = []

        if mode in (RetrievalMode.HYBRID, RetrievalMode.DENSE_ONLY) and query_vector:
            searches.append({"index": self.index_name})
            searches.append(self._build_dense_body(query_vector, dense_top_k, filter_clauses))
            channels.append("dense")

        if mode in (RetrievalMode.HYBRID, RetrievalMode.BM25_ONLY) and query_text.strip():
            searches.append({"index": self.index_name})
            searches.append(self._build_bm25_body(query_text, bm25_top_k, filter_clauses))
            channels.append("bm25")

        if not searches:
            return [], []

        resp = await self._client.msearch(searches=searches)
        responses = resp.get("responses", [])

        dense_results: List[RetrievedChild] = []
        bm25_results: List[RetrievedChild] = []

        for channel, sub_resp in zip(channels, responses):
            if "error" in sub_resp:
                logger.error("ES _msearch [%s] 子查询报错: %s", channel, sub_resp["error"])
                continue
            hits = sub_resp.get("hits", {}).get("hits", [])
            if channel == "dense":
                dense_results = self._hits_to_children(hits, "dense")
            elif channel == "bm25":
                bm25_results = self._hits_to_children(hits, "bm25")

        return dense_results, bm25_results
