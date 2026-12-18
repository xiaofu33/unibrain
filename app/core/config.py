from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """系统全局配置（基于 Pydantic Settings，支持 .env 与环境变量覆盖）"""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # ── PostgreSQL 配置（会话历史 + 文档元数据 + 父块存储）──
    POSTGRES_USER: str = "postgres"
    POSTGRES_PASSWORD: str = "postgres"
    POSTGRES_HOST: str = "localhost"
    POSTGRES_PORT: str = "5432"
    POSTGRES_DB: str = "unibrain_db"
    DB_ECHO: bool = False

    # ── Elasticsearch 8.x 配置（子块 HNSW 向量 + BM25 + Metadata）──
    ES_URL: str = "http://localhost:9200"
    ES_INDEX_NAME: str = "institution_child_chunks"
    ES_USERNAME: str = ""
    ES_PASSWORD: str = ""
    # 若 ES 镜像预装 IK 分词插件，可在 .env 中改为 ik_max_word / ik_smart
    ES_INDEX_ANALYZER: str = "standard"
    ES_SEARCH_ANALYZER: str = "standard"

    # ── 生成大模型配置（主模型：Qwen2.5-72B）──
    LLM_API_BASE: str = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    LLM_API_KEY: str = ""
    LLM_MODEL_NAME: str = "qwen2.5-72b-instruct"
    LLM_MAX_TOKENS: int = 4096
    LLM_TEMPERATURE: float = 0.1

    # ── 多轮查询改写模型（轻量模型：Qwen2.5-7B-Instruct）──
    REWRITE_API_BASE: str = ""
    REWRITE_API_KEY: str = ""
    REWRITE_MODEL_NAME: str = "qwen2.5-7b-instruct"
    ENABLE_QUERY_REWRITE: bool = True
    QUERY_REWRITE_HISTORY_COUNT: int = 5

    # ── VLM 多模态图表增强模型（Qwen2.5-VL）──
    ENABLE_VLM_ENHANCE: bool = True
    VLM_API_BASE: str = ""
    VLM_API_KEY: str = ""
    VLM_MODEL_NAME: str = "qwen2.5-vl-72b-instruct"

    # ── Embedding 向量化模型（Qwen3-Embedding-8B，1024 维）──
    EMBEDDING_API_BASE: str = ""
    EMBEDDING_API_KEY: str = ""
    EMBEDDING_MODEL_NAME: str = "qwen3-embedding-8b"
    EMBEDDING_DIM: int = 1024
    EMBEDDING_BATCH_SIZE: int = 16

    # ── Reranker 精排模型（bge-reranker-v2-m3）──
    ENABLE_RERANK: bool = True
    RERANK_API_URL: str = ""
    RERANK_API_KEY: str = ""
    RERANK_MODEL_NAME: str = "BAAI/bge-reranker-v2-m3"

    # ── MinerU PDF 版面解析服务 ──
    MINERU_API_URL: str = ""
    MINERU_API_TOKEN: str = ""
    MINERU_TIMEOUT_SECONDS: int = 120

    # ── 父子切片超参 ──
    CHILD_CHUNK_SIZE: int = 400
    CHILD_CHUNK_OVERLAP: int = 60
    SHORT_SECTION_MERGE_THRESHOLD: int = 300

    # ── 混合检索、RRF 与重排超参 ──
    DENSE_TOP_K: int = 30
    BM25_TOP_K: int = 30
    RRF_K: int = 60
    RRF_TOP_K: int = 20
    RERANK_TOP_N: int = 5
    RERANK_SCORE_THRESHOLD: float = 0.15

    # ── 父块回溯与上下文压缩阈值 ──
    ENABLE_ADJACENT_PARENT: bool = True
    CONTEXT_COMPRESS_CHAR_LIMIT: int = 35000

    # ── RocketMQ 5.x 异步文档热更新事件总线配置（gRPC Proxy 模式）──
    ROCKETMQ_ENDPOINTS: str = "localhost:8081"
    ROCKETMQ_TOPIC: str = "unibrain_doc_events"
    ROCKETMQ_CONSUMER_GROUP: str = "unibrain_ingestion_group"
    ROCKETMQ_ACCESS_KEY: str = ""
    ROCKETMQ_SECRET_KEY: str = ""
    ROCKETMQ_NAMESPACE: str = ""
    ROCKETMQ_FIFO_ENABLED: bool = True
    # POP 消费单次不可见时间（秒），覆盖大文档 MinerU + VLM + Embedding 耗时
    ROCKETMQ_INVISIBLE_DURATION: int = 300
    ROCKETMQ_AWAIT_DURATION: int = 20
    ROCKETMQ_MAX_RETRIES: int = 3

    # ── 业务默认值 ──
    UPLOAD_DIR: str = "static/uploads"
    DEFAULT_ORG_ID: str = "default"
    LOG_LEVEL: str = "INFO"

    @property
    def database_url(self) -> str:
        """构建 SQLAlchemy 异步 PostgreSQL 连接串"""
        return (
            f"postgresql+psycopg_async://{self.POSTGRES_USER}:{self.POSTGRES_PASSWORD}"
            f"@{self.POSTGRES_HOST}:{self.POSTGRES_PORT}/{self.POSTGRES_DB}"
        )

    @property
    def effective_rewrite_base(self) -> str:
        return (self.REWRITE_API_BASE or self.LLM_API_BASE).rstrip("/")

    @property
    def effective_rewrite_key(self) -> str:
        return self.REWRITE_API_KEY or self.LLM_API_KEY

    @property
    def effective_vlm_base(self) -> str:
        return (self.VLM_API_BASE or self.LLM_API_BASE).rstrip("/")

    @property
    def effective_vlm_key(self) -> str:
        return self.VLM_API_KEY or self.LLM_API_KEY

    @property
    def effective_embedding_base(self) -> str:
        return (self.EMBEDDING_API_BASE or self.LLM_API_BASE).rstrip("/")

    @property
    def effective_embedding_key(self) -> str:
        return self.EMBEDDING_API_KEY or self.LLM_API_KEY

    @property
    def effective_rerank_url(self) -> str:
        if self.RERANK_API_URL:
            return self.RERANK_API_URL
        return f"{self.LLM_API_BASE.rstrip('/')}/rerank"

    @property
    def effective_rerank_key(self) -> str:
        return self.RERANK_API_KEY or self.LLM_API_KEY


settings = Settings()
