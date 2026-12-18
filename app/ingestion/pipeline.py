from pathlib import Path
from typing import Awaitable, Callable, Dict, Optional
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

StageCallback = Callable[[str], Awaitable[None]]


class IngestionPipeline:
    """
    文档处理与双库入库主编排（支持离线同步入库与 RocketMQ 蓝绿热更新）：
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
        doc_id: Optional[str] = None,
        doc_group_id: Optional[str] = None,
        revision_seq: int = 1,
        content_hash: str = "",
        supersedes_doc_id: Optional[str] = None,
        storage_path: str = "",
        on_stage: Optional[StageCallback] = None,
    ) -> Dict[str, object]:
        """执行完整文档解析、切片与双库写入流程，返回入库统计信息"""
        resolved_org = (org_id or settings.DEFAULT_ORG_ID).strip()

        if on_stage:
            await on_stage("parsing")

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
            doc_id=doc_id,
            doc_group_id=doc_group_id,
            revision_seq=revision_seq,
            content_hash=content_hash,
            supersedes_doc_id=supersedes_doc_id,
            storage_path=storage_path or filename,
        )
        # 5. 父子切片
        parents, children = self.chunker.chunk(cleaned_doc, meta)

        # 6. 向量化子块（先算完向量再写库，避免删旧后因外部 API 失败丢数据）
        if on_stage:
            await on_stage("embedding")
        if children:
            vectors = await self.embedding_client.aembed_documents([c.content for c in children])
            for child, vec in zip(children, vectors):
                child.embedding = vec

        # 7. 幂等清理当前 doc_id 可能存在的残余数据（不影响同组其他历史版本）
        if on_stage:
            await on_stage("indexing")
        await self.es_store.delete_by_doc_id(meta.doc_id)
        await self.chunk_repo.delete_by_doc_id(meta.doc_id)

        # 8. 双库持久化：PG 存文档元数据与父块原文，ES 存子块向量与倒排索引
        await self.doc_repo.upsert(
            meta,
            parent_count=len(parents),
            child_count=len(children),
        )
        await self.chunk_repo.save_batch(parents)
        await self.es_store.bulk_index_children(children)

        logger.info(
            "入库完成: doc_id=%s, group=%s, rev=%d, status=%s, title=%s, parser=%s, parents=%d, children=%d",
            meta.doc_id,
            meta.doc_group_id,
            meta.revision_seq,
            meta.status,
            meta.title,
            normalized_doc.parser_name,
            len(parents),
            len(children),
        )
        return {
            "doc_id": meta.doc_id,
            "doc_group_id": meta.doc_group_id,
            "title": meta.title,
            "filename": meta.filename,
            "org_id": meta.org_id,
            "version": meta.version,
            "revision_seq": meta.revision_seq,
            "status": meta.status,
            "parser": normalized_doc.parser_name,
            "parent_chunks": len(parents),
            "child_chunks": len(children),
        }

    async def ingest_version_shadow(
        self,
        file_path: str,
        filename: str,
        doc_id: str,
        doc_group_id: str,
        revision_seq: int,
        org_id: Optional[str] = None,
        version: Optional[str] = None,
        effective_date: Optional[str] = None,
        content_hash: str = "",
        supersedes_doc_id: Optional[str] = None,
        storage_path: str = "",
        on_stage: Optional[StageCallback] = None,
    ) -> Dict[str, object]:
        """
        影子入库（Shadow Indexing）：
        全程以 status='indexing' 写入 PG 与 ES，线上检索（强过滤 status='active'）零感知。
        若中途失败，自动清理本次残余的 indexing 脏数据，绝不影响线上旧版本。
        """
        try:
            return await self.ingest_file(
                file_path=file_path,
                filename=filename,
                org_id=org_id,
                version=version,
                effective_date=effective_date,
                status="indexing",
                doc_id=doc_id,
                doc_group_id=doc_group_id,
                revision_seq=revision_seq,
                content_hash=content_hash,
                supersedes_doc_id=supersedes_doc_id,
                storage_path=storage_path,
                on_stage=on_stage,
            )
        except Exception:
            # 清理本次失败的 indexing 残余（保留 DocumentRecord 置为 failed 便于管理端排障）
            try:
                await self.es_store.delete_by_doc_id(doc_id)
                await self.chunk_repo.delete_by_doc_id(doc_id)
                await self.doc_repo.update_status(doc_id, "failed")
            except Exception as cleanup_err:
                logger.warning("清理失败影子入库残余异常 doc_id=%s: %s", doc_id, cleanup_err)
            raise

    async def activate_version_blue_green(
        self,
        doc_group_id: str,
        target_doc_id: str,
        revision_seq: int,
    ) -> Dict[str, object]:
        """
        蓝绿原子切换：
        1. 乱序防护：若同制度系列已有更大 revision_seq 的 active 版本，则将本次版本归档为 deprecated；
        2. 零中断顺序：先将 ES 新版置为 active，再将 ES 旧版置为 deprecated，最后单事务切换 PG 状态。
        """
        current_active = await self.doc_repo.get_active_by_group(doc_group_id)
        if (
            current_active
            and current_active.doc_id != target_doc_id
            and (current_active.revision_seq or 0) > revision_seq
        ):
            logger.warning(
                "检测到乱序旧版本事件，仅归档不覆盖线上版本: group=%s, incoming=%s(rev=%d), active=%s(rev=%d)",
                doc_group_id,
                target_doc_id,
                revision_seq,
                current_active.doc_id,
                current_active.revision_seq,
            )
            await self.es_store.update_status_by_doc_id(target_doc_id, "deprecated")
            await self.doc_repo.update_status(target_doc_id, "deprecated")
            return {
                "activated": False,
                "final_status": "deprecated",
                "deprecated_doc_ids": [],
            }

        # 先激活新版，再废止旧版，彻底消除检索空白窗口
        await self.es_store.update_status_by_doc_id(target_doc_id, "active")
        old_active_ids = await self.doc_repo.switch_active_version(doc_group_id, target_doc_id)
        for old_id in old_active_ids:
            await self.es_store.update_status_by_doc_id(old_id, "deprecated")

        logger.info(
            "蓝绿热切换完成: group=%s, active=%s, deprecated=%s",
            doc_group_id,
            target_doc_id,
            old_active_ids,
        )
        return {
            "activated": True,
            "final_status": "active",
            "deprecated_doc_ids": old_active_ids,
        }

    async def rollback_to_version(
        self,
        doc_group_id: str,
        target_doc_id: str,
    ) -> Dict[str, object]:
        """秒级回滚至指定历史版本（直接反转 PG 与 ES 状态，无需重跑解析和向量化）"""
        target = await self.doc_repo.get_by_id(target_doc_id)
        if not target:
            raise ValueError(f"目标历史版本不存在: {target_doc_id}")
        if (target.doc_group_id or target.doc_id) != doc_group_id:
            raise ValueError(f"目标版本 {target_doc_id} 不属于制度系列 {doc_group_id}")
        if target.status == "failed":
            raise ValueError(f"目标版本 {target_doc_id} 入库失败，无法回滚")

        await self.es_store.update_status_by_doc_id(target_doc_id, "active")
        old_active_ids = await self.doc_repo.switch_active_version(doc_group_id, target_doc_id)
        for old_id in old_active_ids:
            await self.es_store.update_status_by_doc_id(old_id, "deprecated")

        logger.info(
            "制度秒级回滚完成: group=%s, target=%s, deprecated=%s",
            doc_group_id,
            target_doc_id,
            old_active_ids,
        )
        return {
            "doc_group_id": doc_group_id,
            "active_doc_id": target_doc_id,
            "deprecated_doc_ids": old_active_ids,
        }

    async def deprecate_version(self, doc_id: str) -> bool:
        """废止/下架指定版本（保留历史记录与父子块，仅从在线检索移除）"""
        record = await self.doc_repo.get_by_id(doc_id)
        if not record:
            return False
        await self.es_store.update_status_by_doc_id(doc_id, "deprecated")
        await self.doc_repo.update_status(doc_id, "deprecated")
        logger.info("制度版本已废止: doc_id=%s, group=%s", doc_id, record.doc_group_id)
        return True

    async def delete_document(self, doc_id: str) -> bool:
        """同步物理删除 PG（文档+父块）、ES 子块及本地原文件"""
        record = await self.doc_repo.get_by_id(doc_id)
        if not record:
            return False

        await self.es_store.delete_by_doc_id(doc_id)
        await self.doc_repo.delete_by_id(doc_id)

        rel_path = record.storage_path or record.filename
        local_file = Path(settings.UPLOAD_DIR) / rel_path
        if local_file.exists():
            try:
                local_file.unlink()
                # 若按 doc_id 隔离的子目录已空，顺手清理空目录
                if local_file.parent != Path(settings.UPLOAD_DIR):
                    try:
                        local_file.parent.rmdir()
                    except OSError:
                        pass
            except OSError as e:
                logger.warning("删除本地文件失败 %s: %s", local_file, e)
        return True
