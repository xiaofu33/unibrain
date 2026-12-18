from enum import Enum
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class BlockType(str, Enum):
    """统一文档块类型（屏蔽 MinerU / Docling / PyMuPDF 解析差异）"""

    HEADING = "heading"
    PARAGRAPH = "paragraph"
    TABLE = "table"
    IMAGE = "image"


class DocumentBlock(BaseModel):
    """归一化后的标准版面块"""

    type: BlockType
    content: str = ""
    level: int = 0  # 仅 heading 有效：1=章, 2=节, 3=条
    page: int = 1
    bbox: Optional[List[float]] = None
    image_base64: Optional[str] = None
    enhanced_text: Optional[str] = None  # 经 VLM 转写增强后的语义文本
    extra: Dict[str, Any] = Field(default_factory=dict)


class DocumentMetadata(BaseModel):
    """制度文档结构化与语义元数据"""

    doc_id: str
    doc_group_id: str = ""
    org_id: str = "default"
    title: str
    filename: str
    version: str = "v1"
    revision_seq: int = 1
    effective_date: str = ""
    status: str = "active"  # indexing / active / deprecated / failed
    content_hash: str = ""
    supersedes_doc_id: Optional[str] = None
    storage_path: str = ""
    summary: str = ""
    keywords: List[str] = Field(default_factory=list)


class NormalizedDocument(BaseModel):
    """统一文档中间表示（Parser 与下游 Cleaning/Chunking 的解耦边界）"""

    filename: str
    parser_name: str
    total_pages: int = 1
    blocks: List[DocumentBlock] = Field(default_factory=list)
    raw_markdown: str = ""


class ParentChunkSchema(BaseModel):
    """父块模型（按章/语义边界切分，持久化于 PostgreSQL）"""

    parent_id: str
    doc_id: str
    org_id: str = "default"
    parent_index: int
    section_path: str = ""
    page_start: int = 1
    page_end: int = 1
    content: str
    metadata: Dict[str, Any] = Field(default_factory=dict)


class ChildChunkSchema(BaseModel):
    """子块模型（细粒度 300-500 字切分，写入 Elasticsearch 8.x）"""

    child_id: str
    parent_id: str
    doc_id: str
    doc_group_id: str = ""
    org_id: str = "default"
    parent_index: int
    child_index: int
    title: str
    filename: str
    version: str = "v1"
    revision_seq: int = 1
    status: str = "active"
    section_path: str = ""
    page: int = 1
    summary: str = ""
    keywords: List[str] = Field(default_factory=list)
    # 注入上下文头部前缀后的检索文本
    content: str
    # 原始子块文本（不含头部前缀）
    raw_content: str = ""
    embedding: Optional[List[float]] = None
