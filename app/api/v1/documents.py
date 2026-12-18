import hashlib
import os
import shutil
import uuid
from pathlib import Path
from typing import List, Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from app.api.deps import (
    get_document_repo,
    get_ingestion_pipeline,
    get_mq_producer,
    get_task_repo,
)
from app.core.config import settings
from app.core.logging import get_logger
from app.infra.db.models import DocumentRecord, IngestionTask
from app.infra.db.repositories.document_repo import DocumentRepository
from app.infra.db.repositories.task_repo import IngestionTaskRepository
from app.infra.mq.rocketmq_client import RocketMQEventProducer
from app.ingestion.pipeline import IngestionPipeline
from app.schemas.api import AsyncPublishResponse, DocumentInfo, IngestionTaskInfo
from app.schemas.events import DocumentEventType, DocumentLifecycleEvent

logger = get_logger(__name__)
router = APIRouter()


def _format_dt(dt) -> str:
    return dt.isoformat() if dt else ""


def _to_document_info(record: DocumentRecord, version_count: int = 1) -> dict:
    return DocumentInfo(
        doc_id=record.doc_id,
        doc_group_id=record.doc_group_id or record.doc_id,
        org_id=record.org_id,
        title=record.title,
        filename=record.filename,
        version=record.version,
        revision_seq=record.revision_seq or 1,
        effective_date=record.effective_date or "",
        status=record.status,
        content_hash=record.content_hash or "",
        supersedes_doc_id=record.supersedes_doc_id,
        storage_path=record.storage_path or record.filename,
        summary=record.summary or "",
        keywords=record.keywords or [],
        parent_count=record.parent_count or 0,
        child_count=record.child_count or 0,
        version_count=version_count,
        created_at=_format_dt(record.created_at),
        updated_at=_format_dt(record.updated_at or record.created_at),
    ).model_dump()


def _to_task_info(task: IngestionTask) -> dict:
    return IngestionTaskInfo(
        task_id=task.task_id,
        event_id=task.event_id,
        event_type=task.event_type,
        doc_group_id=task.doc_group_id,
        doc_id=task.doc_id,
        filename=task.filename or "",
        version=task.version or "v1",
        status=task.status,
        message_id=task.message_id or "",
        retry_count=task.retry_count or 0,
        error_message=task.error_message or "",
        parent_count=task.parent_count or 0,
        child_count=task.child_count or 0,
        created_at=_format_dt(task.created_at),
        updated_at=_format_dt(task.updated_at or task.created_at),
    ).model_dump()


async def _publish_document_async(
    file: UploadFile,
    doc_group_id: Optional[str],
    org_id: Optional[str],
    version: Optional[str],
    effective_date: Optional[str],
    doc_repo: DocumentRepository,
    task_repo: IngestionTaskRepository,
    mq_producer: RocketMQEventProducer,
) -> dict:
    """
    模拟 SpringBoot 制度系统审核通过后的“发布”动作：
    1. 落盘并计算文件 SHA256（按 doc_id 隔离路径，保留全部历史原文件）；
    2. 校验同制度系列下是否重复发布相同文件；
    3. 写入 PG 异步任务表（pending）；
    4. 向 RocketMQ 5.x 投递 FIFO 顺序事件（DOC_PUBLISHED），立即返回任务 ID。
    """
    if not file.filename:
        raise HTTPException(status_code=400, detail="未提供有效文件名")

    safe_filename = Path(file.filename).name
    resolved_org = (org_id or settings.DEFAULT_ORG_ID).strip()
    resolved_group_id = (doc_group_id or "").strip() or f"grp_{uuid.uuid4().hex[:12]}"
    new_doc_id = f"doc_{uuid.uuid4().hex[:16]}"
    event_id = f"evt_{uuid.uuid4().hex[:16]}"
    task_id = f"task_{uuid.uuid4().hex[:16]}"

    # 按 doc_id 隔离目录存储原文件，确保同名换版不覆盖历史版本的 PDF
    rel_storage_path = f"{new_doc_id}/{safe_filename}"
    abs_file_path = Path(settings.UPLOAD_DIR) / rel_storage_path
    abs_file_path.parent.mkdir(parents=True, exist_ok=True)

    hasher = hashlib.sha256()
    try:
        with open(abs_file_path, "wb") as buffer:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                hasher.update(chunk)
                buffer.write(chunk)
    except Exception as e:
        shutil.rmtree(abs_file_path.parent, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"文件保存失败: {e}")

    content_hash = hasher.hexdigest()

    # 全局按 org_id + content_hash 去重（无论是否指定 doc_group_id，相同文件均幂等跳过）
    dup = await doc_repo.find_active_by_hash(
        content_hash=content_hash,
        org_id=resolved_org,
        doc_group_id=doc_group_id.strip() if doc_group_id else None,
    )
    if dup:
        shutil.rmtree(abs_file_path.parent, ignore_errors=True)
        return AsyncPublishResponse(
            message=f"知识库中已存在完全相同的生效文档「{dup.filename}」，已自动跳过重复发布",
            task_id="",
            event_id="",
            doc_group_id=dup.doc_group_id or dup.doc_id,
            doc_id=dup.doc_id,
            revision_seq=dup.revision_seq or 1,
            status="completed",
            deduplicated=True,
        ).model_dump()

    current_active = await doc_repo.get_active_by_group(resolved_group_id)
    next_rev = await doc_repo.get_next_revision_seq(resolved_group_id)
    supersedes_id = current_active.doc_id if current_active else None

    event = DocumentLifecycleEvent(
        event_id=event_id,
        task_id=task_id,
        event_type=DocumentEventType.DOC_PUBLISHED,
        doc_group_id=resolved_group_id,
        doc_id=new_doc_id,
        revision_seq=next_rev,
        filename=safe_filename,
        storage_path=rel_storage_path,
        org_id=resolved_org,
        version=(version or "").strip() or None,
        effective_date=(effective_date or "").strip() or None,
        content_hash=content_hash,
        supersedes_doc_id=supersedes_id,
    )

    await task_repo.create_task(
        task_id=task_id,
        event_id=event_id,
        event_type=event.event_type.value,
        doc_group_id=resolved_group_id,
        doc_id=new_doc_id,
        filename=safe_filename,
        version=event.version or f"v{next_rev}",
        status="pending",
    )

    try:
        message_id = await mq_producer.publish_event(event)
        await task_repo.update_status(event_id, "pending", message_id=message_id)
    except Exception as e:
        logger.exception("发送 RocketMQ 发布事件失败: %s", safe_filename)
        await task_repo.update_status(event_id, "failed", error_message=f"RocketMQ 投递失败: {e}")
        shutil.rmtree(abs_file_path.parent, ignore_errors=True)
        raise HTTPException(
            status_code=503,
            detail=f"发布事件投递 RocketMQ 失败，请确认 RocketMQ 5.x Proxy ({settings.ROCKETMQ_ENDPOINTS}) 已启动: {e}",
        )

    return AsyncPublishResponse(
        message="文档已提交异步热更新队列，正在后台解析并执行蓝绿切换",
        task_id=task_id,
        event_id=event_id,
        message_id=message_id,
        doc_group_id=resolved_group_id,
        doc_id=new_doc_id,
        revision_seq=next_rev,
        status="pending",
        deduplicated=False,
    ).model_dump()


@router.post("/documents/upload", status_code=202)
@router.post("/documents/publish", status_code=202)
async def publish_document(
    file: UploadFile = File(...),
    doc_group_id: Optional[str] = Form(default=None),
    org_id: Optional[str] = Form(default=None),
    version: Optional[str] = Form(default=None),
    effective_date: Optional[str] = Form(default=None),
    doc_repo: DocumentRepository = Depends(get_document_repo),
    task_repo: IngestionTaskRepository = Depends(get_task_repo),
    mq_producer: RocketMQEventProducer = Depends(get_mq_producer),
):
    """异步发布制度文档（新增制度或为已有制度发布新版本），投递 RocketMQ 5.x 顺序队列"""
    return await _publish_document_async(
        file=file,
        doc_group_id=doc_group_id,
        org_id=org_id,
        version=version,
        effective_date=effective_date,
        doc_repo=doc_repo,
        task_repo=task_repo,
        mq_producer=mq_producer,
    )


@router.get("/documents")
async def list_documents(
    org_ids: Optional[List[str]] = Query(default=None),
    include_all_versions: bool = Query(default=False),
    include_deprecated: bool = Query(default=True),
    doc_repo: DocumentRepository = Depends(get_document_repo),
):
    """
    获取知识库制度文档列表：
    - 默认按制度系列（doc_group_id）聚合展示当前生效/最新版本，并附带 version_count；
    - 传入 include_all_versions=true 时返回全部历史版本明细。
    """
    try:
        if include_all_versions:
            records = await doc_repo.list_all(org_ids=org_ids)
            counts = {}
            for r in records:
                gid = r.doc_group_id or r.doc_id
                counts[gid] = counts.get(gid, 0) + 1
            items = [_to_document_info(r, counts.get(r.doc_group_id or r.doc_id, 1)) for r in records]
        else:
            reps, counts = await doc_repo.list_grouped_overview(
                org_ids=org_ids,
                include_deprecated=include_deprecated,
            )
            items = [_to_document_info(r, counts.get(r.doc_group_id or r.doc_id, 1)) for r in reps]

        return {
            "documents": [item["filename"] for item in items],
            "items": items,
        }
    except Exception as e:
        logger.exception("获取文档列表失败")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/documents/tasks")
async def list_ingestion_tasks(
    limit: int = Query(default=20, ge=1, le=100),
    doc_group_id: Optional[str] = Query(default=None),
    task_repo: IngestionTaskRepository = Depends(get_task_repo),
):
    """获取近期异步热更新任务列表（供前端展示发布/回滚实时进度）"""
    try:
        tasks = await task_repo.list_recent(limit=limit, doc_group_id=doc_group_id)
        return {"tasks": [_to_task_info(t) for t in tasks]}
    except Exception as e:
        logger.exception("获取异步任务列表失败")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/documents/tasks/{task_id}")
async def get_ingestion_task(
    task_id: str,
    task_repo: IngestionTaskRepository = Depends(get_task_repo),
):
    """查询单条异步热更新任务状态"""
    task = await task_repo.get_by_task_id(task_id)
    if not task:
        raise HTTPException(status_code=404, detail=f"未找到任务: {task_id}")
    return _to_task_info(task)


@router.get("/documents/groups/{doc_group_id}/versions")
async def list_document_versions(
    doc_group_id: str,
    doc_repo: DocumentRepository = Depends(get_document_repo),
):
    """查询同一制度系列的完整历史版本线（按 revision_seq 倒序）"""
    try:
        versions = await doc_repo.list_versions(doc_group_id)
        total = len(versions)
        return {
            "doc_group_id": doc_group_id,
            "total": total,
            "versions": [_to_document_info(v, total) for v in versions],
        }
    except Exception as e:
        logger.exception("获取制度历史版本失败: %s", doc_group_id)
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/documents/{doc_id}/rollback", status_code=202)
async def rollback_document_version(
    doc_id: str,
    doc_repo: DocumentRepository = Depends(get_document_repo),
    task_repo: IngestionTaskRepository = Depends(get_task_repo),
    mq_producer: RocketMQEventProducer = Depends(get_mq_producer),
):
    """向 RocketMQ 投递秒级回滚事件，将指定历史版本重新切换为 active"""
    record = await doc_repo.get_by_id(doc_id)
    if not record:
        raise HTTPException(status_code=404, detail=f"未找到目标历史版本: {doc_id}")
    if record.status == "active":
        return AsyncPublishResponse(
            message="该版本当前已是生效版本，无需回滚",
            task_id="",
            event_id="",
            doc_group_id=record.doc_group_id or record.doc_id,
            doc_id=record.doc_id,
            revision_seq=record.revision_seq or 1,
            status="completed",
            deduplicated=True,
        ).model_dump()
    if record.status == "failed":
        raise HTTPException(status_code=400, detail="入库失败的版本不支持回滚")

    group_id = record.doc_group_id or record.doc_id
    event_id = f"evt_{uuid.uuid4().hex[:16]}"
    task_id = f"task_{uuid.uuid4().hex[:16]}"
    event = DocumentLifecycleEvent(
        event_id=event_id,
        task_id=task_id,
        event_type=DocumentEventType.DOC_ROLLBACK,
        doc_group_id=group_id,
        doc_id=record.doc_id,
        revision_seq=record.revision_seq or 1,
        filename=record.filename,
        storage_path=record.storage_path or record.filename,
        org_id=record.org_id,
        version=record.version,
    )

    await task_repo.create_task(
        task_id=task_id,
        event_id=event_id,
        event_type=event.event_type.value,
        doc_group_id=group_id,
        doc_id=record.doc_id,
        filename=record.filename,
        version=record.version,
        status="pending",
    )

    try:
        message_id = await mq_producer.publish_event(event)
        await task_repo.update_status(event_id, "pending", message_id=message_id)
    except Exception as e:
        await task_repo.update_status(event_id, "failed", error_message=f"RocketMQ 投递失败: {e}")
        raise HTTPException(status_code=503, detail=f"回滚事件投递 RocketMQ 失败: {e}")

    return AsyncPublishResponse(
        message=f"已提交回滚至版本「{record.version}」任务，正在执行状态切换",
        task_id=task_id,
        event_id=event_id,
        message_id=message_id,
        doc_group_id=group_id,
        doc_id=record.doc_id,
        revision_seq=record.revision_seq or 1,
        status="pending",
    ).model_dump()


@router.post("/documents/{doc_id}/deprecate", status_code=202)
async def deprecate_document_version(
    doc_id: str,
    doc_repo: DocumentRepository = Depends(get_document_repo),
    task_repo: IngestionTaskRepository = Depends(get_task_repo),
    mq_producer: RocketMQEventProducer = Depends(get_mq_producer),
):
    """向 RocketMQ 投递废止事件，保留历史记录并从在线检索下架"""
    record = await doc_repo.get_by_id(doc_id)
    if not record:
        raise HTTPException(status_code=404, detail=f"未找到文档版本: {doc_id}")
    if record.status == "deprecated":
        return AsyncPublishResponse(
            message="该版本已处于废止状态",
            task_id="",
            event_id="",
            doc_group_id=record.doc_group_id or record.doc_id,
            doc_id=record.doc_id,
            revision_seq=record.revision_seq or 1,
            status="completed",
            deduplicated=True,
        ).model_dump()

    group_id = record.doc_group_id or record.doc_id
    event_id = f"evt_{uuid.uuid4().hex[:16]}"
    task_id = f"task_{uuid.uuid4().hex[:16]}"
    event = DocumentLifecycleEvent(
        event_id=event_id,
        task_id=task_id,
        event_type=DocumentEventType.DOC_DEPRECATED,
        doc_group_id=group_id,
        doc_id=record.doc_id,
        revision_seq=record.revision_seq or 1,
        filename=record.filename,
        storage_path=record.storage_path or record.filename,
        org_id=record.org_id,
        version=record.version,
    )

    await task_repo.create_task(
        task_id=task_id,
        event_id=event_id,
        event_type=event.event_type.value,
        doc_group_id=group_id,
        doc_id=record.doc_id,
        filename=record.filename,
        version=record.version,
        status="pending",
    )

    try:
        message_id = await mq_producer.publish_event(event)
        await task_repo.update_status(event_id, "pending", message_id=message_id)
    except Exception as e:
        await task_repo.update_status(event_id, "failed", error_message=f"RocketMQ 投递失败: {e}")
        raise HTTPException(status_code=503, detail=f"废止事件投递 RocketMQ 失败: {e}")

    return AsyncPublishResponse(
        message=f"已提交废止「{record.filename}」任务",
        task_id=task_id,
        event_id=event_id,
        message_id=message_id,
        doc_group_id=group_id,
        doc_id=record.doc_id,
        revision_seq=record.revision_seq or 1,
        status="pending",
    ).model_dump()


@router.delete("/documents/{doc_key}")
async def delete_document(
    doc_key: str,
    doc_repo: DocumentRepository = Depends(get_document_repo),
    pipeline: IngestionPipeline = Depends(get_ingestion_pipeline),
):
    """根据 doc_id 或文件名同步物理删除 PG（文档+父块）、ES 子块与本地文件"""
    try:
        record = await doc_repo.get_by_id(doc_key)
        if not record:
            record = await doc_repo.get_by_filename(doc_key)
        if not record:
            raise HTTPException(status_code=404, detail=f"未找到文档: {doc_key}")

        await pipeline.delete_document(record.doc_id)
        return {"message": f"文档 {record.filename} 已彻底删除", "doc_id": record.doc_id}
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("删除文档失败: %s", doc_key)
        raise HTTPException(status_code=500, detail=str(e))
