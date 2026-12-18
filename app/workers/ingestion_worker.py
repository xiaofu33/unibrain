import asyncio
import json
import signal
from pathlib import Path
from typing import Optional
from app.core.config import settings
from app.core.logging import get_logger, setup_logging
from app.infra.db.repositories.task_repo import IngestionTaskRepository
from app.infra.db.session import close_db_engine, init_db_tables
from app.infra.mq.rocketmq_client import create_rocketmq_consumer
from app.infra.search.es_client import close_es_client
from app.infra.search.es_store import ElasticsearchChildStore
from app.ingestion.pipeline import IngestionPipeline
from app.schemas.events import DocumentEventType, DocumentLifecycleEvent

logger = get_logger(__name__)


class DocumentEventProcessor:
    """
    文档生命周期事件处理器：
    - 负责 event_id 幂等去重；
    - 分发 DOC_PUBLISHED（影子入库 + 蓝绿切换）、DOC_ROLLBACK（秒级回滚）、DOC_DEPRECATED（制度废止）；
    - 全程同步更新 PG ingestion_tasks 状态机供前端轮询展示。
    """

    def __init__(
        self,
        pipeline: Optional[IngestionPipeline] = None,
        task_repo: Optional[IngestionTaskRepository] = None,
    ) -> None:
        self.pipeline = pipeline or IngestionPipeline()
        self.task_repo = task_repo or IngestionTaskRepository()

    async def process_event(
        self,
        event: DocumentLifecycleEvent,
        delivery_attempt: int = 1,
    ) -> None:
        """幂等处理单条 RocketMQ 文档生命周期事件"""
        existing_task = await self.task_repo.get_by_event_id(event.event_id)
        if existing_task and existing_task.status == "completed":
            logger.info("事件已幂等完成，跳过重复消费: event_id=%s", event.event_id)
            return

        if not existing_task:
            # 容错：若消息由外部系统（如 SpringBoot）直接投递而未预建任务表，自动补建
            await self.task_repo.create_task(
                task_id=event.task_id,
                event_id=event.event_id,
                event_type=event.event_type.value,
                doc_group_id=event.doc_group_id,
                doc_id=event.doc_id,
                filename=event.filename,
                version=event.version or "v1",
                status="pending",
            )

        retry_count = max(0, delivery_attempt - 1)
        try:
            if event.event_type == DocumentEventType.DOC_PUBLISHED:
                await self._handle_publish(event, retry_count=retry_count)
            elif event.event_type == DocumentEventType.DOC_ROLLBACK:
                await self._handle_rollback(event, retry_count=retry_count)
            elif event.event_type == DocumentEventType.DOC_DEPRECATED:
                await self._handle_deprecate(event, retry_count=retry_count)
            else:
                raise ValueError(f"不支持的事件类型: {event.event_type}")
        except Exception as exc:
            logger.exception(
                "处理文档事件失败: event_id=%s, type=%s, attempt=%d",
                event.event_id,
                event.event_type.value,
                delivery_attempt,
            )
            await self.task_repo.update_status(
                event.event_id,
                "failed",
                retry_count=retry_count,
                error_message=str(exc)[:1000],
            )
            raise

    async def _handle_publish(
        self,
        event: DocumentLifecycleEvent,
        retry_count: int = 0,
    ) -> None:
        rel_path = event.storage_path or event.filename
        file_path = Path(settings.UPLOAD_DIR) / rel_path
        if not file_path.exists():
            raise FileNotFoundError(f"待解析文档文件不存在: {file_path}")

        async def _on_stage(stage: str) -> None:
            await self.task_repo.update_status(
                event.event_id,
                stage,
                retry_count=retry_count,
                error_message="",
            )

        # 1. 影子入库（status='indexing'，线上检索完全无感知）
        result = await self.pipeline.ingest_version_shadow(
            file_path=str(file_path),
            filename=event.filename,
            doc_id=event.doc_id,
            doc_group_id=event.doc_group_id,
            revision_seq=event.revision_seq,
            org_id=event.org_id,
            version=event.version,
            effective_date=event.effective_date,
            content_hash=event.content_hash,
            supersedes_doc_id=event.supersedes_doc_id,
            storage_path=rel_path,
            on_stage=_on_stage,
        )

        # 2. 蓝绿原子切换（先切新 active，再切旧 deprecated）
        await self.task_repo.update_status(
            event.event_id,
            "switching",
            parent_count=int(result["parent_chunks"]),
            child_count=int(result["child_chunks"]),
        )
        await self.pipeline.activate_version_blue_green(
            doc_group_id=event.doc_group_id,
            target_doc_id=event.doc_id,
            revision_seq=event.revision_seq,
        )

        # 3. 标记任务完成
        await self.task_repo.update_status(
            event.event_id,
            "completed",
            parent_count=int(result["parent_chunks"]),
            child_count=int(result["child_chunks"]),
            error_message="",
        )

    async def _handle_rollback(
        self,
        event: DocumentLifecycleEvent,
        retry_count: int = 0,
    ) -> None:
        await self.task_repo.update_status(
            event.event_id,
            "switching",
            retry_count=retry_count,
            error_message="",
        )
        await self.pipeline.rollback_to_version(
            doc_group_id=event.doc_group_id,
            target_doc_id=event.doc_id,
        )
        await self.task_repo.update_status(
            event.event_id,
            "completed",
            error_message="",
        )

    async def _handle_deprecate(
        self,
        event: DocumentLifecycleEvent,
        retry_count: int = 0,
    ) -> None:
        await self.task_repo.update_status(
            event.event_id,
            "switching",
            retry_count=retry_count,
            error_message="",
        )
        ok = await self.pipeline.deprecate_version(event.doc_id)
        if not ok:
            raise ValueError(f"待废止文档版本不存在: {event.doc_id}")
        await self.task_repo.update_status(
            event.event_id,
            "completed",
            error_message="",
        )


async def run_worker() -> None:
    """RocketMQ 5.x SimpleConsumer 独立常驻消费进程"""
    setup_logging()
    await init_db_tables()
    try:
        await ElasticsearchChildStore().ensure_index()
    except Exception as e:
        logger.warning("Worker 启动阶段 ES 索引初始化跳过: %s", e)

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    processor = DocumentEventProcessor()
    consumer = create_rocketmq_consumer()
    await asyncio.to_thread(consumer.startup)
    logger.info(
        "RocketMQ Ingestion Worker 启动成功: endpoints=%s, topic=%s, group=%s, invisible=%ds",
        settings.ROCKETMQ_ENDPOINTS,
        settings.ROCKETMQ_TOPIC,
        settings.ROCKETMQ_CONSUMER_GROUP,
        settings.ROCKETMQ_INVISIBLE_DURATION,
    )

    try:
        while not stop_event.is_set():
            try:
                # 每次拉取 1 条消息，避免并发跑多个 MinerU/VLM 撑爆内存与 API 配额
                messages = await asyncio.to_thread(
                    consumer.receive,
                    1,
                    settings.ROCKETMQ_INVISIBLE_DURATION,
                )
            except Exception as e:
                logger.warning("RocketMQ 拉取消息异常，2 秒后重试: %s", e)
                await asyncio.sleep(2)
                continue

            if not messages:
                continue

            for msg in messages:
                attempt = int(getattr(msg, "delivery_attempt", 1) or 1)
                try:
                    raw_body = msg.body.decode("utf-8") if isinstance(msg.body, (bytes, bytearray)) else str(msg.body)
                    event = DocumentLifecycleEvent.model_validate(json.loads(raw_body))
                except Exception as parse_err:
                    logger.error("消息反序列化失败，直接 ACK 避免毒丸阻塞队列: %s", parse_err)
                    await asyncio.to_thread(consumer.ack, msg)
                    continue

                try:
                    await processor.process_event(event, delivery_attempt=attempt)
                    await asyncio.to_thread(consumer.ack, msg)
                except Exception:
                    if attempt >= settings.ROCKETMQ_MAX_RETRIES:
                        # 超过最大重试次数：ACK 避免 FIFO 队列头阻塞（生产环境可转投 DLQ 主题）
                        logger.error(
                            "事件 %s 已达最大重试次数 (%d)，标记失败并释放队列位点",
                            event.event_id,
                            settings.ROCKETMQ_MAX_RETRIES,
                        )
                        await asyncio.to_thread(consumer.ack, msg)
                    else:
                        # 不 ACK：等待 RocketMQ 不可见时间到期后自动重投（生产可缩短重试间隔）
                        try:
                            await asyncio.to_thread(consumer.change_invisible_duration, msg, 10)
                        except Exception:
                            pass
                        logger.warning(
                            "事件 %s 第 %d 次处理失败，10 秒后由 RocketMQ 自动重投",
                            event.event_id,
                            attempt,
                        )
    finally:
        logger.info("正在关闭 RocketMQ Ingestion Worker...")
        await asyncio.to_thread(consumer.shutdown)
        await close_es_client()
        await close_db_engine()
        logger.info("RocketMQ Ingestion Worker 已安全退出")


if __name__ == "__main__":
    asyncio.run(run_worker())
