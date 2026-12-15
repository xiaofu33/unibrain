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
    """知识库制度文档列表返回项"""

    doc_id: str
    org_id: str
    title: str
    filename: str
    version: str
    effective_date: str = ""
    status: str = "active"
    summary: str = ""
    keywords: List[str] = Field(default_factory=list)
    parent_count: int = 0
    child_count: int = 0
