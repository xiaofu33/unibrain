from typing import List, Optional
from sqlalchemy import select, update
from app.infra.db.models import IngestionTask
from app.infra.db.session import AsyncSessionLocal


class IngestionTaskRepository:
    """异步热更新任务与 MQ 消费幂等仓储"""

    async def create_task(
        self,
        task_id: str,
        event_id: str,
        event_type: str,
        doc_group_id: str,
        doc_id: str,
        filename: str = "",
        version: str = "v1",
        status: str = "pending",
        message_id: str = "",
    ) -> IngestionTask:
        """创建异步任务记录"""
        async with AsyncSessionLocal() as session:
            task = IngestionTask(
                task_id=task_id,
                event_id=event_id,
                event_type=event_type,
                doc_group_id=doc_group_id,
                doc_id=doc_id,
                filename=filename,
                version=version,
                status=status,
                message_id=message_id,
            )
            session.add(task)
            await session.commit()
            return task

    async def get_by_task_id(self, task_id: str) -> Optional[IngestionTask]:
        async with AsyncSessionLocal() as session:
            return await session.get(IngestionTask, task_id)

    async def get_by_event_id(self, event_id: str) -> Optional[IngestionTask]:
        async with AsyncSessionLocal() as session:
            stmt = select(IngestionTask).where(IngestionTask.event_id == event_id).limit(1)
            result = await session.execute(stmt)
            return result.scalar_one_or_none()

    async def list_recent(
        self,
        limit: int = 20,
        doc_group_id: Optional[str] = None,
    ) -> List[IngestionTask]:
        """按创建时间倒序返回最近的异步任务列表"""
        async with AsyncSessionLocal() as session:
            stmt = select(IngestionTask).order_by(IngestionTask.created_at.desc()).limit(limit)
            if doc_group_id:
                stmt = stmt.where(IngestionTask.doc_group_id == doc_group_id)
            result = await session.execute(stmt)
            return list(result.scalars().all())

    async def update_status(
        self,
        event_id: str,
        status: str,
        *,
        message_id: Optional[str] = None,
        error_message: Optional[str] = None,
        retry_count: Optional[int] = None,
        parent_count: Optional[int] = None,
        child_count: Optional[int] = None,
    ) -> int:
        """按 event_id 更新任务阶段状态与统计信息"""
        values = {"status": status}
        if message_id is not None:
            values["message_id"] = message_id
        if error_message is not None:
            values["error_message"] = error_message
        if retry_count is not None:
            values["retry_count"] = retry_count
        if parent_count is not None:
            values["parent_count"] = parent_count
        if child_count is not None:
            values["child_count"] = child_count

        async with AsyncSessionLocal() as session:
            result = await session.execute(
                update(IngestionTask)
                .where(IngestionTask.event_id == event_id)
                .values(**values)
            )
            await session.commit()
            return result.rowcount or 0
