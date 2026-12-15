import datetime
from sqlalchemy import Column, DateTime, ForeignKey, Index, Integer, JSON, String, Text
from sqlalchemy.orm import relationship
from app.infra.db.session import Base


def _utcnow() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)


class Conversation(Base):
    """会话主表"""

    __tablename__ = "conversations"

    id = Column(String(36), primary_key=True)
    title = Column(String(255), default="新对话")
    created_at = Column(DateTime, default=_utcnow)

    messages = relationship(
        "Message",
        back_populates="conversation",
        order_by="Message.created_at",
        cascade="all, delete-orphan",
    )


class Message(Base):
    """会话消息明细表"""

    __tablename__ = "messages"

    id = Column(String(36), primary_key=True)
    conversation_id = Column(String(36), ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    sender = Column(String(20), nullable=False)  # user / ai
    content = Column(Text, nullable=False)
    created_at = Column(DateTime, default=_utcnow)

    conversation = relationship("Conversation", back_populates="messages")


class DocumentRecord(Base):
    """制度文档元数据表"""

    __tablename__ = "documents"

    doc_id = Column(String(64), primary_key=True)
    org_id = Column(String(64), nullable=False, default="default", index=True)
    title = Column(String(512), nullable=False)
    filename = Column(String(512), nullable=False, index=True)
    version = Column(String(64), nullable=False, default="v1", index=True)
    effective_date = Column(String(64), default="")
    status = Column(String(32), nullable=False, default="active", index=True)
    summary = Column(Text, default="")
    keywords = Column(JSON, default=list)
    parent_count = Column(Integer, default=0)
    child_count = Column(Integer, default=0)
    created_at = Column(DateTime, default=_utcnow)

    parent_chunks = relationship(
        "ParentChunkModel",
        back_populates="document",
        cascade="all, delete-orphan",
    )


class ParentChunkModel(Base):
    """父块原文存储表（检索命中子块后按 parent_id 回溯完整章节上下文）"""

    __tablename__ = "parent_chunks"

    parent_id = Column(String(64), primary_key=True)
    doc_id = Column(String(64), ForeignKey("documents.doc_id", ondelete="CASCADE"), nullable=False, index=True)
    org_id = Column(String(64), nullable=False, default="default", index=True)
    parent_index = Column(Integer, nullable=False)
    section_path = Column(String(512), default="")
    page_start = Column(Integer, default=1)
    page_end = Column(Integer, default=1)
    content = Column(Text, nullable=False)
    metadata_json = Column(JSON, default=dict)
    created_at = Column(DateTime, default=_utcnow)

    document = relationship("DocumentRecord", back_populates="parent_chunks")

    __table_args__ = (
        # 用于快速拉取同文档相邻父块（parent_index - 1 / + 1）
        Index("idx_parent_doc_order", "doc_id", "parent_index"),
    )
