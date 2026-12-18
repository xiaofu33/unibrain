from typing import Dict, List, Optional, Tuple
from sqlalchemy import delete, func, select, update
from app.infra.db.models import DocumentRecord
from app.infra.db.session import AsyncSessionLocal
from app.schemas.document import DocumentMetadata


class DocumentRepository:
    """制度文档版本元数据仓储（支持多版本保留与蓝绿状态切换）"""

    async def upsert(
        self,
        meta: DocumentMetadata,
        parent_count: int = 0,
        child_count: int = 0,
    ) -> DocumentRecord:
        """新增或更新文档版本记录"""
        resolved_group_id = meta.doc_group_id or meta.doc_id
        async with AsyncSessionLocal() as session:
            existing = await session.get(DocumentRecord, meta.doc_id)
            if existing:
                existing.doc_group_id = resolved_group_id
                existing.org_id = meta.org_id
                existing.title = meta.title
                existing.filename = meta.filename
                existing.version = meta.version
                existing.revision_seq = meta.revision_seq
                existing.effective_date = meta.effective_date
                existing.status = meta.status
                existing.content_hash = meta.content_hash
                existing.supersedes_doc_id = meta.supersedes_doc_id
                existing.storage_path = meta.storage_path or existing.storage_path or meta.filename
                existing.summary = meta.summary
                existing.keywords = meta.keywords
                existing.parent_count = parent_count
                existing.child_count = child_count
                record = existing
            else:
                record = DocumentRecord(
                    doc_id=meta.doc_id,
                    doc_group_id=resolved_group_id,
                    org_id=meta.org_id,
                    title=meta.title,
                    filename=meta.filename,
                    version=meta.version,
                    revision_seq=meta.revision_seq,
                    effective_date=meta.effective_date,
                    status=meta.status,
                    content_hash=meta.content_hash,
                    supersedes_doc_id=meta.supersedes_doc_id,
                    storage_path=meta.storage_path or meta.filename,
                    summary=meta.summary,
                    keywords=meta.keywords,
                    parent_count=parent_count,
                    child_count=child_count,
                )
                session.add(record)
            await session.commit()
            return record

    async def list_all(
        self,
        org_ids: Optional[List[str]] = None,
        status: Optional[str] = None,
    ) -> List[DocumentRecord]:
        """按更新时间/创建时间倒序列出文档记录"""
        async with AsyncSessionLocal() as session:
            stmt = select(DocumentRecord).order_by(
                DocumentRecord.updated_at.desc(),
                DocumentRecord.created_at.desc(),
            )
            if org_ids:
                stmt = stmt.where(DocumentRecord.org_id.in_(org_ids))
            if status:
                stmt = stmt.where(DocumentRecord.status == status)
            result = await session.execute(stmt)
            return list(result.scalars().all())

    async def list_grouped_overview(
        self,
        org_ids: Optional[List[str]] = None,
        include_deprecated: bool = False,
    ) -> Tuple[List[DocumentRecord], Dict[str, int]]:
        """
        返回每个制度系列（doc_group_id）的代表版本及该系列总版本数：
        - 优先选当前 active 版本；
        - 若无 active 版本（如正在首次入库或已全部废止），选 revision_seq 最大的版本。
        """
        records = await self.list_all(org_ids=org_ids)
        version_counts: Dict[str, int] = {}
        grouped: Dict[str, List[DocumentRecord]] = {}

        for rec in records:
            gid = rec.doc_group_id or rec.doc_id
            version_counts[gid] = version_counts.get(gid, 0) + 1
            grouped.setdefault(gid, []).append(rec)

        representatives: List[DocumentRecord] = []
        for gid, vers in grouped.items():
            # 优先取 active，其次取 revision_seq 最大者
            active_vers = [v for v in vers if v.status == "active"]
            if active_vers:
                rep = max(active_vers, key=lambda x: (x.revision_seq or 0, x.created_at))
            else:
                rep = max(vers, key=lambda x: (x.revision_seq or 0, x.created_at))
                if not include_deprecated and rep.status == "deprecated":
                    continue
            representatives.append(rep)

        representatives.sort(
            key=lambda x: (x.updated_at or x.created_at, x.created_at),
            reverse=True,
        )
        return representatives, version_counts

    async def list_versions(self, doc_group_id: str) -> List[DocumentRecord]:
        """按版本号倒序列出同一制度系列的全部历史版本"""
        async with AsyncSessionLocal() as session:
            stmt = (
                select(DocumentRecord)
                .where(DocumentRecord.doc_group_id == doc_group_id)
                .order_by(DocumentRecord.revision_seq.desc(), DocumentRecord.created_at.desc())
            )
            result = await session.execute(stmt)
            return list(result.scalars().all())

    async def get_by_id(self, doc_id: str) -> Optional[DocumentRecord]:
        async with AsyncSessionLocal() as session:
            return await session.get(DocumentRecord, doc_id)

    async def get_by_filename(self, filename: str) -> Optional[DocumentRecord]:
        async with AsyncSessionLocal() as session:
            stmt = (
                select(DocumentRecord)
                .where(DocumentRecord.filename == filename)
                .order_by(DocumentRecord.revision_seq.desc(), DocumentRecord.created_at.desc())
                .limit(1)
            )
            result = await session.execute(stmt)
            return result.scalar_one_or_none()

    async def get_active_by_group(self, doc_group_id: str) -> Optional[DocumentRecord]:
        """获取指定制度系列当前生效的 active 版本"""
        async with AsyncSessionLocal() as session:
            stmt = (
                select(DocumentRecord)
                .where(
                    DocumentRecord.doc_group_id == doc_group_id,
                    DocumentRecord.status == "active",
                )
                .order_by(DocumentRecord.revision_seq.desc())
                .limit(1)
            )
            result = await session.execute(stmt)
            return result.scalar_one_or_none()

    async def get_next_revision_seq(self, doc_group_id: str) -> int:
        """获取同制度系列下的下一个单调递增版本序号"""
        async with AsyncSessionLocal() as session:
            stmt = select(func.max(DocumentRecord.revision_seq)).where(
                DocumentRecord.doc_group_id == doc_group_id
            )
            result = await session.execute(stmt)
            max_seq = result.scalar_one_or_none()
            return (int(max_seq) if max_seq is not None else 0) + 1

    async def find_active_by_hash(
        self,
        content_hash: str,
        org_id: str = "default",
        doc_group_id: Optional[str] = None,
    ) -> Optional[DocumentRecord]:
        """按内容哈希检测同组织（或同制度系列）是否已存在完全相同的生效/入库中文档"""
        if not content_hash:
            return None
        async with AsyncSessionLocal() as session:
            stmt = select(DocumentRecord).where(
                DocumentRecord.org_id == org_id,
                DocumentRecord.content_hash == content_hash,
                DocumentRecord.status.in_(["active", "indexing"]),
            )
            if doc_group_id:
                stmt = stmt.where(DocumentRecord.doc_group_id == doc_group_id)
            stmt = stmt.order_by(DocumentRecord.created_at.desc()).limit(1)
            result = await session.execute(stmt)
            return result.scalar_one_or_none()

    async def switch_active_version(
        self,
        doc_group_id: str,
        target_doc_id: str,
    ) -> List[str]:
        """
        在单事务内完成蓝绿状态切换：
        将同组其他 active 版本置为 deprecated，将目标版本置为 active。
        返回被置为 deprecated 的旧版本 doc_id 列表。
        """
        async with AsyncSessionLocal() as session:
            old_stmt = select(DocumentRecord.doc_id).where(
                DocumentRecord.doc_group_id == doc_group_id,
                DocumentRecord.status == "active",
                DocumentRecord.doc_id != target_doc_id,
            )
            old_ids = list((await session.execute(old_stmt)).scalars().all())

            if old_ids:
                await session.execute(
                    update(DocumentRecord)
                    .where(DocumentRecord.doc_id.in_(old_ids))
                    .values(status="deprecated")
                )

            await session.execute(
                update(DocumentRecord)
                .where(DocumentRecord.doc_id == target_doc_id)
                .values(status="active")
            )
            await session.commit()
            return old_ids

    async def update_status(self, doc_id: str, status: str) -> int:
        """单独更新指定版本的状态"""
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                update(DocumentRecord)
                .where(DocumentRecord.doc_id == doc_id)
                .values(status=status)
            )
            await session.commit()
            return result.rowcount or 0

    async def get_storage_paths_by_doc_ids(self, doc_ids: List[str]) -> Dict[str, str]:
        """按 doc_id 批量查询文档相对存储路径，返回 {doc_id: storage_path 或 filename}"""
        if not doc_ids:
            return {}
        async with AsyncSessionLocal() as session:
            stmt = select(
                DocumentRecord.doc_id,
                DocumentRecord.storage_path,
                DocumentRecord.filename,
            ).where(DocumentRecord.doc_id.in_(doc_ids))
            rows = (await session.execute(stmt)).all()
            return {
                doc_id: (storage_path or filename or "")
                for doc_id, storage_path, filename in rows
            }

    async def delete_by_id(self, doc_id: str) -> int:
        """删除文档记录（级联删除关联父块）"""
        async with AsyncSessionLocal() as session:
            stmt = delete(DocumentRecord).where(DocumentRecord.doc_id == doc_id)
            result = await session.execute(stmt)
            await session.commit()
            return result.rowcount or 0
