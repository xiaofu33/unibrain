import os
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from app.api.v1.router import api_router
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

os.makedirs("static", exist_ok=True)
app.mount("/static", StaticFiles(directory="static"), name="static")

FRONTEND_DIST_DIR = os.path.join("frontend", "dist")
FRONTEND_ASSETS_DIR = os.path.join(FRONTEND_DIST_DIR, "assets")
if os.path.isdir(FRONTEND_ASSETS_DIR):
    app.mount("/assets", StaticFiles(directory=FRONTEND_ASSETS_DIR), name="assets")


@app.get("/")
def serve_index():
    """优先托管构建后的 React + shadcn 前端，未构建时回退旧版静态页"""
    built_index = os.path.join(FRONTEND_DIST_DIR, "index.html")
    if os.path.isfile(built_index):
        return FileResponse(built_index)
    return FileResponse("static/index.html")


@app.get("/health")
def health_check():
    return {"status": "ok", "version": "2.0.0"}
