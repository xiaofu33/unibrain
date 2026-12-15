from typing import Optional
from elasticsearch import AsyncElasticsearch
from app.core.config import settings
from app.core.logging import get_logger

logger = get_logger(__name__)

_es_client: Optional[AsyncElasticsearch] = None


def get_es_client() -> AsyncElasticsearch:
    """获取全局复用的异步 Elasticsearch 客户端单例，避免请求级连接泄漏"""
    global _es_client
    if _es_client is None:
        kwargs = {
            "hosts": [settings.ES_URL],
            "verify_certs": False,
            "request_timeout": 30,
        }
        if settings.ES_USERNAME and settings.ES_PASSWORD:
            kwargs["basic_auth"] = (settings.ES_USERNAME, settings.ES_PASSWORD)
        _es_client = AsyncElasticsearch(**kwargs)
        logger.info("已初始化 Elasticsearch 异步客户端: %s", settings.ES_URL)
    return _es_client


async def close_es_client() -> None:
    """应用退出时关闭 ES 连接池"""
    global _es_client
    if _es_client is not None:
        await _es_client.close()
        _es_client = None
        logger.info("已关闭 Elasticsearch 异步客户端")
