import os
import unicodedata
from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from app.api.v1 import eval as eval_api
from app.api.v1.router import api_router
from app.core.config import settings
from app.core.logging import get_logger, setup_logging
from app.infra.db.session import close_db_engine, init_db_tables
from app.infra.mq.rocketmq_client import close_rocketmq_producer
from app.infra.search.es_client import close_es_client
from app.infra.search.es_store import ElasticsearchChildStore

setup_logging()
logger = get_logger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # 启动：初始化 PostgreSQL 业务表（conversations / messages / documents / parent_chunks）
    await init_db_tables()
    logger.info("PostgreSQL 数据表初始化完成")

    # 启动：初始化 Elasticsearch 显式 Mapping（容忍 ES 尚未就绪时的告警）
    try:
        await ElasticsearchChildStore().ensure_index()
    except Exception as e:
        logger.warning("启动阶段 ES 索引初始化跳过（将在首次写入/检索时重试）: %s", e)

    yield

    # 关闭：优雅释放连接池与 MQ Producer
    await close_rocketmq_producer()
    await close_es_client()
    await close_db_engine()


app = FastAPI(
    title="Unibrain 制度智能问答微服务",
    description="基于 MinerU + VLM + 父子切片 + ES 混合检索(Dense+BM25+RRF) + Rerank 的企业制度 RAG 系统",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(api_router, prefix="/api/v1")
app.include_router(eval_api.router, prefix="/api")

def _resolve_upload_file(file_path: str) -> Path:
    """解析上传文件路径：优先精确匹配，未命中时自动在子目录中查找同名文件（兼容历史链接）"""
    upload_root = Path(settings.UPLOAD_DIR).resolve()
    clean_rel = file_path.lstrip("/")
    if not clean_rel:
        raise HTTPException(status_code=404, detail="Not Found")

    candidate = (upload_root / clean_rel).resolve()
    try:
        candidate.relative_to(upload_root)
    except ValueError:
        raise HTTPException(status_code=403, detail="Forbidden")

    if candidate.is_file():
        return candidate

    # 兼容历史消息或仅传文件名的场景：在 uploads 子目录中按同名文件兜底查找
    target_name = unicodedata.normalize("NFC", Path(clean_rel).name)
    matched: list[Path] = []
    if upload_root.is_dir():
        for p in upload_root.rglob("*"):
            if p.is_file() and unicodedata.normalize("NFC", p.name) == target_name:
                matched.append(p)
    if matched:
        # 同名文件存在多个版本时，优先返回最近更新的文件
        matched.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        return matched[0]

    raise HTTPException(status_code=404, detail="Not Found")


@app.api_route("/static/uploads/{file_path:path}", methods=["GET", "HEAD"])
def serve_uploaded_file(file_path: str):
    """提供制度原文文件访问，兼容 doc_id 子目录路径与历史纯文件名链接"""
    target = _resolve_upload_file(file_path)
    return FileResponse(target)


os.makedirs("static", exist_ok=True)
app.mount("/static", StaticFiles(directory="static"), name="static")

FRONTEND_DIST_DIR = os.path.join("frontend", "dist")
FRONTEND_ASSETS_DIR = os.path.join(FRONTEND_DIST_DIR, "assets")
if os.path.isdir(FRONTEND_ASSETS_DIR):
    app.mount("/assets", StaticFiles(directory=FRONTEND_ASSETS_DIR), name="assets")


@app.get("/")
def serve_index():
    """托管构建后的 React + shadcn 前端"""
    built_index = os.path.join(FRONTEND_DIST_DIR, "index.html")
    if os.path.isfile(built_index):
        return FileResponse(built_index, headers={"Cache-Control": "no-cache"})
    raise HTTPException(
        status_code=503,
        detail="前端静态资源尚未构建，请先执行: pnpm --dir frontend run build",
    )


@app.get("/health")
def health_check():
    return {"status": "ok", "version": "2.0.0"}
