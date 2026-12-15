from typing import List, Optional
from sqlalchemy import delete, select
from app.infra.db.models import DocumentRecord
from app.infra.db.session import AsyncSessionLocal
from app.schemas.document import DocumentMetadata


class DocumentRepository:
    """制度文档元数据仓储"""

    async def upsert(
        self,
        meta: DocumentMetadata,
        parent_count: int = 0,
        child_count: int = 0,
    ) -> DocumentRecord:
        """新增或更新文档记录"""
        async with AsyncSessionLocal() as session:
            existing = await session.get(DocumentRecord, meta.doc_id)
            if existing:
                existing.org_id = meta.org_id
                existing.title = meta.title
                existing.filename = meta.filename
                existing.version = meta.version
                existing.effective_date = meta.effective_date
                existing.status = meta.status
                existing.summary = meta.summary
                existing.keywords = meta.keywords
                existing.parent_count = parent_count
                existing.child_count = child_count
                record = existing
            else:
                record = DocumentRecord(
                    doc_id=meta.doc_id,
                    org_id=meta.org_id,
                    title=meta.title,
                    filename=meta.filename,
                    version=meta.version,
                    effective_date=meta.effective_date,
                    status=meta.status,
                    summary=meta.summary,
                    keywords=meta.keywords,
                    parent_count=parent_count,
                    child_count=child_count,
                )
                session.add(record)
            await session.commit()
            return record

    async def list_all(self, org_ids: Optional[List[str]] = None) -> List[DocumentRecord]:
        """按创建时间倒序列出文档"""
        async with AsyncSessionLocal() as session:
            stmt = select(DocumentRecord).order_by(DocumentRecord.created_at.desc())
            if org_ids:
                stmt = stmt.where(DocumentRecord.org_id.in_(org_ids))
            result = await session.execute(stmt)
            return list(result.scalars().all())

    async def get_by_id(self, doc_id: str) -> Optional[DocumentRecord]:
        async with AsyncSessionLocal() as session:
            return await session.get(DocumentRecord, doc_id)

    async def get_by_filename(self, filename: str) -> Optional[DocumentRecord]:
        async with AsyncSessionLocal() as session:
            stmt = select(DocumentRecord).where(DocumentRecord.filename == filename).limit(1)
            result = await session.execute(stmt)
            return result.scalar_one_or_none()

    async def delete_by_id(self, doc_id: str) -> int:
        """删除文档记录（级联删除关联父块）"""
        async with AsyncSessionLocal() as session:
            stmt = delete(DocumentRecord).where(DocumentRecord.doc_id == doc_id)
            result = await session.execute(stmt)
            await session.commit()
            return result.rowcount or 0
