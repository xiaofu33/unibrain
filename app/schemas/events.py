from datetime import datetime, timezone
from enum import Enum
from typing import Optional
from pydantic import BaseModel, Field


class DocumentEventType(str, Enum):
    """制度文档生命周期 MQ 事件类型（映射 RocketMQ Tag）"""

    DOC_PUBLISHED = "DOC_PUBLISHED"
    DOC_ROLLBACK = "DOC_ROLLBACK"
    DOC_DEPRECATED = "DOC_DEPRECATED"


class DocumentLifecycleEvent(BaseModel):
    """
    跨服务文档热更新标准事件契约（SpringBoot 审核发布 -> RocketMQ -> Python Worker）：
    - event_id：全局唯一事件 ID，作为消费端幂等键；
    - doc_group_id：逻辑制度 ID，作为 RocketMQ FIFO MessageGroup 保证同制度严格有序；
    - doc_id：物理版本 ID，每次审批发布唯一；
    - revision_seq：同制度系列下单调递增序号，防止极端乱序覆盖。
    """

    event_id: str
    task_id: str
    event_type: DocumentEventType
    doc_group_id: str
    doc_id: str
    revision_seq: int = 1
    filename: str = ""
    storage_path: str = ""
    org_id: str = "default"
    version: Optional[str] = None
    effective_date: Optional[str] = None
    content_hash: str = ""
    supersedes_doc_id: Optional[str] = None
    published_at: str = Field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )
