import os
import shutil
from typing import List, Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from app.api.deps import get_document_repo, get_ingestion_pipeline
from app.core.config import settings
from app.core.logging import get_logger
from app.infra.db.repositories.document_repo import DocumentRepository
from app.ingestion.pipeline import IngestionPipeline
from app.schemas.api import DocumentInfo

logger = get_logger(__name__)
router = APIRouter()


@router.post("/documents/upload")
async def upload_document(
    file: UploadFile = File(...),
    org_id: Optional[str] = Form(default=None),
    version: Optional[str] = Form(default=None),
    effective_date: Optional[str] = Form(default=None),
    pipeline: IngestionPipeline = Depends(get_ingestion_pipeline),
):
    """上传制度文档并触发离线解析、VLM 增强、父子切片与双库入库"""
    if not file.filename:
        raise HTTPException(status_code=400, detail="未提供有效文件名")

    os.makedirs(settings.UPLOAD_DIR, exist_ok=True)
    file_path = os.path.join(settings.UPLOAD_DIR, file.filename)

    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    try:
        result = await pipeline.ingest_file(
            file_path=file_path,
            filename=file.filename,
            org_id=org_id,
            version=version,
            effective_date=effective_date,
        )
        return {
            "message": "文档解析与入库成功",
            "chunks_processed": result["child_chunks"],
            **result,
        }
    except Exception as e:
        logger.exception("文档入库失败: %s", file.filename)
        if os.path.exists(file_path):
            os.remove(file_path)
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/documents")
async def list_documents(
    org_ids: Optional[List[str]] = Query(default=None),
    doc_repo: DocumentRepository = Depends(get_document_repo),
):
    """获取知识库已入库制度文档列表（同时返回文件名列表与完整元数据列表）"""
    try:
        records = await doc_repo.list_all(org_ids=org_ids)
        items = [
            DocumentInfo(
                doc_id=r.doc_id,
                org_id=r.org_id,
                title=r.title,
                filename=r.filename,
                version=r.version,
                effective_date=r.effective_date or "",
                status=r.status,
                summary=r.summary or "",
                keywords=r.keywords or [],
                parent_count=r.parent_count or 0,
                child_count=r.child_count or 0,
            ).model_dump()
            for r in records
        ]
        return {
            "documents": [r.filename for r in records],
            "items": items,
        }
    except Exception as e:
        logger.exception("获取文档列表失败")
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/documents/{doc_key}")
async def delete_document(
    doc_key: str,
    doc_repo: DocumentRepository = Depends(get_document_repo),
    pipeline: IngestionPipeline = Depends(get_ingestion_pipeline),
):
    """根据 doc_id 或文件名同步删除 PG（文档+父块）、ES 子块与本地文件"""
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
