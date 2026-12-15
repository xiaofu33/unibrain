from typing import Dict, List, Tuple
from sqlalchemy import delete, or_, and_, select
from app.infra.db.models import ParentChunkModel
from app.infra.db.session import AsyncSessionLocal
from app.schemas.document import ParentChunkSchema


class ParentChunkRepository:
    """父块存储与回溯仓储"""

    async def save_batch(self, parents: List[ParentChunkSchema]) -> int:
        """批量写入父块"""
        if not parents:
            return 0
        async with AsyncSessionLocal() as session:
            models = [
                ParentChunkModel(
                    parent_id=p.parent_id,
                    doc_id=p.doc_id,
                    org_id=p.org_id,
                    parent_index=p.parent_index,
                    section_path=p.section_path,
                    page_start=p.page_start,
                    page_end=p.page_end,
                    content=p.content,
                    metadata_json=p.metadata,
                )
                for p in parents
            ]
            session.add_all(models)
            await session.commit()
            return len(models)

    async def get_by_ids(self, parent_ids: List[str]) -> Dict[str, ParentChunkModel]:
        """按 parent_id 批量回溯父块，返回 {parent_id: ParentChunkModel}"""
        if not parent_ids:
            return {}
        async with AsyncSessionLocal() as session:
            stmt = select(ParentChunkModel).where(ParentChunkModel.parent_id.in_(parent_ids))
            result = await session.execute(stmt)
            rows = result.scalars().all()
            return {row.parent_id: row for row in rows}

    async def get_adjacent_chunks(
        self,
        doc_index_pairs: List[Tuple[str, int]],
    ) -> Dict[Tuple[str, int], ParentChunkModel]:
        """
        根据 (doc_id, parent_index) 列表批量拉取相邻父块，
        用于为命中父块补充前后上下文。
        """
        if not doc_index_pairs:
            return {}
        conditions = [
            and_(
                ParentChunkModel.doc_id == doc_id,
                ParentChunkModel.parent_index == idx,
            )
            for doc_id, idx in doc_index_pairs
            if idx >= 0
        ]
        if not conditions:
            return {}
        async with AsyncSessionLocal() as session:
            stmt = select(ParentChunkModel).where(or_(*conditions))
            result = await session.execute(stmt)
            rows = result.scalars().all()
            return {(row.doc_id, row.parent_index): row for row in rows}

    async def delete_by_doc_id(self, doc_id: str) -> int:
        async with AsyncSessionLocal() as session:
            stmt = delete(ParentChunkModel).where(ParentChunkModel.doc_id == doc_id)
            result = await session.execute(stmt)
            await session.commit()
            return result.rowcount or 0
