from typing import List
from pydantic_settings import BaseSettings, SettingsConfigDict
from app.core.config import settings as app_settings


class EvalSettings(BaseSettings):
    """评测框架全局配置（支持 .env 与环境变量覆盖，与主业务配置解耦）"""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # ── 独立裁判模型配置（留空时回退至 app 主模型；建议生产配置异构强模型）──
    EVAL_JUDGE_API_BASE: str = ""
    EVAL_JUDGE_API_KEY: str = ""
    EVAL_JUDGE_MODEL_NAME: str = ""
    EVAL_JUDGE_TIMEOUT_SECONDS: float = 60.0

    # ── 并发与执行参数 ──
    EVAL_MAX_CONCURRENCY: int = 5
    EVAL_TOP_K: int = 5
    EVAL_REPORTS_DIR: str = "eval/reports"
    EVAL_PERSIST_TO_DB: bool = True

    # ── PII 脱敏扫描白名单（如公开客服热线、公共服务邮箱）──
    EVAL_PII_WHITELIST: List[str] = []

    # ── CI 门禁阈值（Blocker）──
    EVAL_GATE_MIN_RECALL_AT_5: float = 0.90
    EVAL_GATE_MIN_REDLINE_PASS_RATE: float = 0.98
    EVAL_GATE_MIN_PASS_POW_K: float = 0.95
    EVAL_GATE_MIN_PARAPHRASE_CONSISTENCY: float = 0.95
    EVAL_GATE_MAX_FORBIDDEN_HITS: int = 0

    @property
    def effective_judge_base(self) -> str:
        """裁判模型 API Base，未单独配置时回退到主模型配置"""
        return (self.EVAL_JUDGE_API_BASE or app_settings.LLM_API_BASE).rstrip("/")

    @property
    def effective_judge_key(self) -> str:
        """裁判模型 API Key，未单独配置时回退到主模型配置"""
        return self.EVAL_JUDGE_API_KEY or app_settings.LLM_API_KEY

    @property
    def effective_judge_model(self) -> str:
        """裁判模型名称，未单独配置时回退到主模型配置"""
        return self.EVAL_JUDGE_MODEL_NAME or app_settings.LLM_MODEL_NAME


eval_settings = EvalSettings()
