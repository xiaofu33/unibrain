import datetime
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import relationship
from app.infra.db.session import Base

# PostgreSQL 使用原生 JSONB，SQLite 等本地测试库自动回退为标准 JSON
JSONB_TYPE = JSON().with_variant(JSONB, "postgresql")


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
    """制度文档版本元数据表（每次审批发布生成独立 doc_id，同制度共享 doc_group_id）"""

    __tablename__ = "documents"

    doc_id = Column(String(64), primary_key=True)
    doc_group_id = Column(String(64), nullable=False, default="", index=True)
    org_id = Column(String(64), nullable=False, default="default", index=True)
    title = Column(String(512), nullable=False)
    filename = Column(String(512), nullable=False, index=True)
    version = Column(String(64), nullable=False, default="v1", index=True)
    revision_seq = Column(Integer, nullable=False, default=1)
    effective_date = Column(String(64), default="")
    # indexing（影子入库中）/ active（当前生效）/ deprecated（历史归档/已废止）/ failed（入库失败）
    status = Column(String(32), nullable=False, default="active", index=True)
    content_hash = Column(String(64), default="", index=True)
    supersedes_doc_id = Column(String(64), nullable=True)
    storage_path = Column(String(512), default="")
    summary = Column(Text, default="")
    keywords = Column(JSON, default=list)
    parent_count = Column(Integer, default=0)
    child_count = Column(Integer, default=0)
    created_at = Column(DateTime, default=_utcnow)
    updated_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)

    parent_chunks = relationship(
        "ParentChunkModel",
        back_populates="document",
        cascade="all, delete-orphan",
    )

    __table_args__ = (
        Index("idx_doc_group_rev", "doc_group_id", "revision_seq"),
    )


class IngestionTask(Base):
    """异步文档热更新任务与 MQ 消费幂等记录表"""

    __tablename__ = "ingestion_tasks"

    task_id = Column(String(64), primary_key=True)
    event_id = Column(String(64), unique=True, nullable=False, index=True)
    # DOC_PUBLISHED / DOC_ROLLBACK / DOC_DEPRECATED
    event_type = Column(String(32), nullable=False, index=True)
    doc_group_id = Column(String(64), nullable=False, index=True)
    doc_id = Column(String(64), nullable=False, index=True)
    filename = Column(String(512), default="")
    version = Column(String(64), default="v1")
    # pending / parsing / indexing / switching / completed / failed
    status = Column(String(32), nullable=False, default="pending", index=True)
    message_id = Column(String(128), default="")
    retry_count = Column(Integer, default=0)
    error_message = Column(Text, default="")
    parent_count = Column(Integer, default=0)
    child_count = Column(Integer, default=0)
    created_at = Column(DateTime, default=_utcnow)
    updated_at = Column(DateTime, default=_utcnow, onupdate=_utcnow)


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


class EvalRun(Base):
    """评测跑批主表（Eval-as-Code 混合存储：数据集由 Git JSONL 管理，跑批结果持久化入库）"""

    __tablename__ = "eval_runs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    run_id = Column(String(128), unique=True, nullable=False, index=True)
    profile = Column(String(64), nullable=False, default="e2e", index=True)
    dataset_name = Column(String(255), nullable=False, default="", index=True)
    dataset_path = Column(String(512), nullable=False, default="")
    dataset_hash = Column(String(64), nullable=False, default="", index=True)
    git_commit = Column(String(64), nullable=False, default="")
    config_snapshot = Column(JSONB_TYPE, nullable=False, default=dict)
    metrics_summary = Column(JSONB_TYPE, nullable=False, default=dict)
    breakdown_by_category = Column(JSONB_TYPE, nullable=False, default=dict)
    root_cause_counts = Column(JSONB_TYPE, nullable=False, default=dict)
    gate_violations = Column(JSONB_TYPE, nullable=False, default=list)
    gate_passed = Column(Boolean, nullable=False, default=False, index=True)
    total_cases = Column(Integer, nullable=False, default=0)
    passed_cases = Column(Integer, nullable=False, default=0)
    high_risk_failed_count = Column(Integer, nullable=False, default=0)
    duration_ms = Column(Float, nullable=False, default=0.0)
    created_at = Column(DateTime, nullable=False, default=_utcnow, index=True)

    case_results = relationship(
        "EvalCaseResult",
        back_populates="eval_run",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )

    __table_args__ = (
        Index("idx_eval_runs_filter", "dataset_name", "profile", "gate_passed", "created_at"),
    )


class EvalCaseResult(Base):
    """单条评测用例明细表（外键级联删除，Trace 单独存储供详情抽屉懒加载）"""

    __tablename__ = "eval_case_results"

    id = Column(Integer, primary_key=True, autoincrement=True)
    run_id = Column(
        String(128),
        ForeignKey("eval_runs.run_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    case_id = Column(String(128), nullable=False)
    category = Column(String(64), nullable=False, default="", index=True)
    is_high_risk = Column(Boolean, nullable=False, default=False)
    passed = Column(Boolean, nullable=False, default=False)
    failure_stage = Column(String(64), nullable=False, default="none")
    latency_ms = Column(Float, nullable=False, default=0.0)
    scores = Column(JSONB_TYPE, nullable=False, default=dict)
    trace_payload = Column(JSONB_TYPE, nullable=False, default=dict)
    created_at = Column(DateTime, nullable=False, default=_utcnow)

    eval_run = relationship("EvalRun", back_populates="case_results")

    __table_args__ = (
        UniqueConstraint("run_id", "case_id", name="uq_eval_case_run_case"),
        Index("idx_eval_case_run_passed_risk", "run_id", "passed", "is_high_risk"),
    )


class EvalBadCase(Base):
    """线上反馈与人工巡检 Bad Case 收件箱（支持状态流转与一键导出标准 JSONL）"""

    __tablename__ = "eval_bad_cases"

    id = Column(Integer, primary_key=True, autoincrement=True)
    query = Column(Text, nullable=False)
    answer = Column(Text, nullable=False, default="")
    expected_notes = Column(Text, nullable=False, default="")
    reason_category = Column(String(64), nullable=False, default="other", index=True)
    # chat_feedback / manual
    source = Column(String(32), nullable=False, default="chat_feedback", index=True)
    # pending / triaged / promoted / ignored
    status = Column(String(32), nullable=False, default="pending", index=True)
    session_id = Column(String(64), nullable=True, index=True)
    message_id = Column(String(64), nullable=True)
    trace_snapshot = Column(JSONB_TYPE, nullable=False, default=dict)
    promoted_case_id = Column(String(128), nullable=True, index=True)
    created_at = Column(DateTime, nullable=False, default=_utcnow, index=True)
    updated_at = Column(DateTime, nullable=False, default=_utcnow, onupdate=_utcnow)

    __table_args__ = (
        Index("idx_eval_bad_cases_filter", "status", "reason_category", "source", "created_at"),
    )
