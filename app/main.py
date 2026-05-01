from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.api import api
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
import os
from contextlib import asynccontextmanager
from app.services.cache_service import cache_service

@asynccontextmanager
async def lifespan(app: FastAPI):
    # 启动：自动创建数据库表（如果不存在）
    from app.db.session import engine, Base
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    print("✅ 数据库表初始化完成")

    # 启动：初始化 Redis 向量索引
    await cache_service.init_indices()
    yield
    # 关闭：清理连接
    await cache_service.close()
# Setup Huggingface Mirror to prevent download failures in China
os.environ["HF_ENDPOINT"] = "https://hf-mirror.com"


app = FastAPI(
    title="Intelligent Q&A Microservice",
    description="RAG-based intelligent Q&A module for Institution Management System",
    version="1.0.0",
    lifespan=lifespan
)

# 为前端调用和主 Java 系统配置跨域资源共享 (CORS)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 挂载核心 API 路由
app.include_router(api.router, prefix="/api/v1")

# 确保静态文件目录存在
os.makedirs("static", exist_ok=True)
app.mount("/static", StaticFiles(directory="static"), name="static")

@app.get("/")
def serve_index():
    return FileResponse("static/index.html")

@app.get("/health")
def health_check():
    return {"status": "ok", "message": "Service is running"}
