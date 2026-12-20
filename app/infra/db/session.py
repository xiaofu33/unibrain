from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import declarative_base
from app.core.config import settings

# PostgreSQL 异步数据库引擎
engine = create_async_engine(
    settings.database_url,
    echo=settings.DB_ECHO,
    pool_pre_ping=True,
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)

Base = declarative_base()

# 老库平滑升级：补齐热更新版本管理字段与索引（幂等执行）
_COMPAT_MIGRATIONS = [
    "ALTER TABLE documents ADD COLUMN IF NOT EXISTS doc_group_id VARCHAR(64) NOT NULL DEFAULT ''",
    "ALTER TABLE documents ADD COLUMN IF NOT EXISTS revision_seq INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_hash VARCHAR(64) DEFAULT ''",
    "ALTER TABLE documents ADD COLUMN IF NOT EXISTS supersedes_doc_id VARCHAR(64)",
    "ALTER TABLE documents ADD COLUMN IF NOT EXISTS storage_path VARCHAR(512) DEFAULT ''",
    "ALTER TABLE documents ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW()",
    "UPDATE documents SET doc_group_id = doc_id WHERE doc_group_id = '' OR doc_group_id IS NULL",
    "UPDATE documents SET storage_path = filename WHERE (storage_path = '' OR storage_path IS NULL) AND filename <> ''",
    "CREATE INDEX IF NOT EXISTS ix_documents_doc_group_id ON documents (doc_group_id)",
    "CREATE INDEX IF NOT EXISTS ix_documents_content_hash ON documents (content_hash)",
    "CREATE INDEX IF NOT EXISTS idx_doc_group_rev ON documents (doc_group_id, revision_seq)",
    # 评测模块幂等索引补齐（确保老库升级或外部建表后索引一致）
    "CREATE INDEX IF NOT EXISTS idx_eval_runs_filter ON eval_runs (dataset_name, profile, gate_passed, created_at)",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_eval_case_run_case ON eval_case_results (run_id, case_id)",
    "CREATE INDEX IF NOT EXISTS idx_eval_case_run_passed_risk ON eval_case_results (run_id, passed, is_high_risk)",
    "CREATE INDEX IF NOT EXISTS idx_eval_bad_cases_filter ON eval_bad_cases (status, reason_category, source, created_at)",
]


async def init_db_tables() -> None:
    """自动创建尚未存在的业务数据表，并对旧版 documents 表执行幂等字段补齐"""
    # 确保所有 ORM 模型已注册到 Base.metadata
    from app.infra.db import models as _models  # noqa: F401

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        for sql in _COMPAT_MIGRATIONS:
            await conn.execute(text(sql))


async def close_db_engine() -> None:
    """关闭数据库连接池"""
    await engine.dispose()
