from typing import List, Optional
from pydantic import BaseModel, Field


class ChatRequest(BaseModel):
    """智能问答请求体"""

    question: str = Field(..., min_length=1, description="用户提问")
    session_id: Optional[str] = Field(default=None, description="会话 ID")
    org_ids: Optional[List[str]] = Field(
        default=None, description="用户可见单位 org_id 列表（用于前置权限隔离）"
    )
    doc_ids: Optional[List[str]] = Field(default=None, description="限定检索的文档 ID 列表")
    version: Optional[str] = Field(default=None, description="限定制度版本")


class ConversationUpdateRequest(BaseModel):
    """会话重命名请求体"""

    title: str = Field(..., min_length=1, max_length=255, description="新会话标题")


class CitationItem(BaseModel):
    """强制溯源引用项"""

    doc_id: str
    title: str
    filename: str
    version: str = "v1"
    section_path: str = ""
    page: int = 1
    url: str


class DocumentInfo(BaseModel):
    """知识库制度文档列表返回项（含版本链与状态信息）"""

    doc_id: str
    doc_group_id: str = ""
    org_id: str
    title: str
    filename: str
    version: str
    revision_seq: int = 1
    effective_date: str = ""
    status: str = "active"
    content_hash: str = ""
    supersedes_doc_id: Optional[str] = None
    storage_path: str = ""
    summary: str = ""
    keywords: List[str] = Field(default_factory=list)
    parent_count: int = 0
    child_count: int = 0
    version_count: int = 1
    created_at: str = ""
    updated_at: str = ""


class IngestionTaskInfo(BaseModel):
    """异步文档热更新任务进度"""

    task_id: str
    event_id: str
    event_type: str
    doc_group_id: str
    doc_id: str
    filename: str = ""
    version: str = "v1"
    status: str = "pending"
    message_id: str = ""
    retry_count: int = 0
    error_message: str = ""
    parent_count: int = 0
    child_count: int = 0
    created_at: str = ""
    updated_at: str = ""


class AsyncPublishResponse(BaseModel):
    """异步发布 / 回滚 / 废止事件提交响应"""

    message: str
    task_id: str
    event_id: str
    message_id: str = ""
    doc_group_id: str
    doc_id: str
    revision_seq: int = 1
    status: str = "pending"
    deduplicated: bool = False
