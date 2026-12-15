from pathlib import Path
from typing import Dict, Optional
from app.core.config import settings
from app.core.logging import get_logger
from app.infra.db.repositories.chunk_repo import ParentChunkRepository
from app.infra.db.repositories.document_repo import DocumentRepository
from app.infra.llm.embedding_client import EmbeddingClient
from app.infra.search.es_store import ElasticsearchChildStore
from app.ingestion.chunker import ParentChildChunker
from app.ingestion.cleaner import DocumentCleaner
from app.ingestion.metadata_extractor import MetadataExtractor
from app.ingestion.parsers.fallback_parser import FallbackDocumentParser
from app.ingestion.parsers.mineru_parser import MinerUParser
from app.ingestion.vlm_enhancer import VLMEnhancer
from app.schemas.document import NormalizedDocument

logger = get_logger(__name__)


class IngestionPipeline:
    """
    离线文档处理与双库入库主编排：
    PDF -> MinerU解析(降级PyMuPDF) -> 统一Schema归一化 -> VLM图表增强
        -> 清洗去噪 -> Metadata提取 -> 父子切片 -> PG存父块 + ES存子块向量与BM25。
    """

    def __init__(
        self,
        mineru_parser: Optional[MinerUParser] = None,
        fallback_parser: Optional[FallbackDocumentParser] = None,
        vlm_enhancer: Optional[VLMEnhancer] = None,
        cleaner: Optional[DocumentCleaner] = None,
        metadata_extractor: Optional[MetadataExtractor] = None,
        chunker: Optional[ParentChildChunker] = None,
        embedding_client: Optional[EmbeddingClient] = None,
        doc_repo: Optional[DocumentRepository] = None,
        chunk_repo: Optional[ParentChunkRepository] = None,
        es_store: Optional[ElasticsearchChildStore] = None,
    ):
        self.mineru_parser = mineru_parser or MinerUParser()
        self.fallback_parser = fallback_parser or FallbackDocumentParser()
        self.vlm_enhancer = vlm_enhancer or VLMEnhancer()
        self.cleaner = cleaner or DocumentCleaner()
        self.metadata_extractor = metadata_extractor or MetadataExtractor()
        self.chunker = chunker or ParentChildChunker()
        self.embedding_client = embedding_client or EmbeddingClient()
        self.doc_repo = doc_repo or DocumentRepository()
        self.chunk_repo = chunk_repo or ParentChunkRepository()
        self.es_store = es_store or ElasticsearchChildStore()

    async def _parse_document(self, file_path: str, filename: str) -> NormalizedDocument:
        """优先调用 MinerU 解析 PDF，未配置或调用失败时平滑降级到 PyMuPDF"""
        ext = Path(filename).suffix.lower()
        if ext == ".pdf" and self.mineru_parser.is_configured:
            try:
                return await self.mineru_parser.parse(file_path, filename)
            except Exception as e:
                logger.warning("MinerU 解析失败，自动降级至 PyMuPDF: %s", e)
        return await self.fallback_parser.parse(file_path, filename)

    async def ingest_file(
        self,
        file_path: str,
        filename: str,
        org_id: Optional[str] = None,
        version: Optional[str] = None,
        effective_date: Optional[str] = None,
        status: str = "active",
    ) -> Dict[str, object]:
        """执行完整离线入库流程，返回入库统计信息"""
        resolved_org = (org_id or settings.DEFAULT_ORG_ID).strip()

        # 1. 版面解析与统一 Document Schema 归一化
        normalized_doc = await self._parse_document(file_path, filename)
        # 2. VLM 图表/复杂表格语义增强（混合策略）
        enhanced_doc = await self.vlm_enhancer.enhance(normalized_doc)
        # 3. 清洗去噪与结构规范化
        cleaned_doc = self.cleaner.clean(enhanced_doc)
        # 4. 提取结构化与语义 Metadata
        meta = self.metadata_extractor.extract(
            cleaned_doc,
            org_id=resolved_org,
            version=version,
            effective_date=effective_date,
            status=status,
        )
        # 5. 父子切片
        parents, children = self.chunker.chunk(cleaned_doc, meta)

        # 6. 幂等覆盖：若同 doc_id 已存在，先清理旧父子块
        await self.es_store.delete_by_doc_id(meta.doc_id)
        await self.chunk_repo.delete_by_doc_id(meta.doc_id)

        # 7. 向量化子块（Qwen3-Embedding-8B 1024维）
        if children:
            vectors = await self.embedding_client.aembed_documents([c.content for c in children])
            for child, vec in zip(children, vectors):
                child.embedding = vec

        # 8. 双库持久化：PG 存文档元数据与父块原文，ES 存子块向量与倒排索引
        await self.doc_repo.upsert(
            meta,
            parent_count=len(parents),
            child_count=len(children),
        )
        await self.chunk_repo.save_batch(parents)
        await self.es_store.bulk_index_children(children)

        logger.info(
            "入库完成: doc_id=%s, title=%s, parser=%s, parents=%d, children=%d",
            meta.doc_id,
            meta.title,
            normalized_doc.parser_name,
            len(parents),
            len(children),
        )
        return {
            "doc_id": meta.doc_id,
            "title": meta.title,
            "filename": meta.filename,
            "org_id": meta.org_id,
            "version": meta.version,
            "parser": normalized_doc.parser_name,
            "parent_chunks": len(parents),
            "child_chunks": len(children),
        }

    async def delete_document(self, doc_id: str) -> bool:
        """同步删除 PG（文档+父块）、ES 子块及本地原文件"""
        record = await self.doc_repo.get_by_id(doc_id)
        if not record:
            return False

        await self.es_store.delete_by_doc_id(doc_id)
        await self.doc_repo.delete_by_id(doc_id)

        local_file = Path(settings.UPLOAD_DIR) / record.filename
        if local_file.exists():
            try:
                local_file.unlink()
            except OSError as e:
                logger.warning("删除本地文件失败 %s: %s", local_file, e)
        return True
