from functools import lru_cache
from app.infra.db.repositories.document_repo import DocumentRepository
from app.infra.db.repositories.eval_repo import EvalRepository
from app.infra.db.repositories.history_repo import HistoryRepository
from app.infra.db.repositories.task_repo import IngestionTaskRepository
from app.infra.mq.rocketmq_client import RocketMQEventProducer, get_rocketmq_producer
from app.ingestion.pipeline import IngestionPipeline
from app.rag.pipeline import RAGPipeline


@lru_cache(maxsize=1)
def get_ingestion_pipeline() -> IngestionPipeline:
    """获取离线入库管道单例"""
    return IngestionPipeline()


@lru_cache(maxsize=1)
def get_rag_pipeline() -> RAGPipeline:
    """获取在线问答引擎单例"""
    return RAGPipeline()


@lru_cache(maxsize=1)
def get_document_repo() -> DocumentRepository:
    return DocumentRepository()


@lru_cache(maxsize=1)
def get_task_repo() -> IngestionTaskRepository:
    return IngestionTaskRepository()


@lru_cache(maxsize=1)
def get_history_repo() -> HistoryRepository:
    return HistoryRepository()


@lru_cache(maxsize=1)
def get_eval_repo() -> EvalRepository:
    return EvalRepository()


def get_mq_producer() -> RocketMQEventProducer:
    """获取 RocketMQ 5.x 事件生产者单例"""
    return get_rocketmq_producer()
