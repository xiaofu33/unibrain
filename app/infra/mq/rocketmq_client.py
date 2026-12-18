import asyncio
from typing import Optional
from rocketmq import (
    ClientConfiguration,
    Credentials,
    FilterExpression,
    Message,
    Producer,
    SimpleConsumer,
)
from app.core.config import settings
from app.core.logging import get_logger
from app.schemas.events import DocumentLifecycleEvent

logger = get_logger(__name__)


def build_rocketmq_client_config() -> ClientConfiguration:
    """构建 RocketMQ 5.x gRPC Proxy 客户端配置"""
    credentials = Credentials(
        ak=settings.ROCKETMQ_ACCESS_KEY,
        sk=settings.ROCKETMQ_SECRET_KEY,
    )
    return ClientConfiguration(
        endpoints=settings.ROCKETMQ_ENDPOINTS,
        credentials=credentials,
        namespace=settings.ROCKETMQ_NAMESPACE,
    )


class RocketMQEventProducer:
    """
    RocketMQ 5.x 文档事件生产者封装：
    - 复用单例 gRPC Producer 连接；
    - 通过 Tag 区分事件类型（DOC_PUBLISHED / DOC_ROLLBACK / DOC_DEPRECATED）；
    - 开启 FIFO 时以 doc_group_id 作为 message_group，保证同制度严格顺序投递。
    """

    def __init__(self, topic: Optional[str] = None) -> None:
        self.topic = topic or settings.ROCKETMQ_TOPIC
        self._producer: Optional[Producer] = None
        self._lock = asyncio.Lock()

    async def _ensure_started(self) -> Producer:
        if self._producer is not None:
            return self._producer
        async with self._lock:
            if self._producer is None:
                config = build_rocketmq_client_config()
                producer = Producer(config, topics=(self.topic,))
                await asyncio.to_thread(producer.startup)
                self._producer = producer
                logger.info(
                    "RocketMQ 5.x Producer 启动成功: endpoints=%s, topic=%s",
                    settings.ROCKETMQ_ENDPOINTS,
                    self.topic,
                )
        return self._producer

    async def publish_event(self, event: DocumentLifecycleEvent) -> str:
        """发送文档生命周期事件至 RocketMQ，返回服务端生成的 message_id（支持连接断开自动重建一次）"""
        msg = Message()
        msg.topic = self.topic
        msg.tag = event.event_type.value
        msg.keys = event.event_id
        msg.body = event.model_dump_json().encode("utf-8")
        if settings.ROCKETMQ_FIFO_ENABLED:
            # 按逻辑制度 ID 分组，确保同制度的发布/换版/回滚严格有序
            msg.message_group = event.doc_group_id

        last_err: Optional[Exception] = None
        for attempt in range(2):
            producer = await self._ensure_started()
            try:
                receipt = await asyncio.to_thread(producer.send, msg)
                message_id = str(getattr(receipt, "message_id", "") or "")
                logger.info(
                    "RocketMQ 事件发送成功: event_id=%s, type=%s, group=%s, doc_id=%s, msg_id=%s",
                    event.event_id,
                    event.event_type.value,
                    event.doc_group_id,
                    event.doc_id,
                    message_id,
                )
                return message_id
            except Exception as err:
                last_err = err
                if attempt == 0:
                    logger.warning("RocketMQ Producer 发送异常，尝试重建连接后重试: %s", err)
                    await self.close()
                    continue
                raise
        raise last_err  # pragma: no cover

    async def close(self) -> None:
        """关闭 RocketMQ Producer 连接"""
        async with self._lock:
            if self._producer is not None:
                try:
                    await asyncio.to_thread(self._producer.shutdown)
                    logger.info("RocketMQ Producer 已优雅关闭")
                except Exception as e:
                    logger.warning("关闭 RocketMQ Producer 异常: %s", e)
                finally:
                    self._producer = None


def create_rocketmq_consumer(
    topic: Optional[str] = None,
    consumer_group: Optional[str] = None,
) -> SimpleConsumer:
    """创建 RocketMQ 5.x SimpleConsumer（支持 POP 消费与长耗时不可见时间）"""
    config = build_rocketmq_client_config()
    target_topic = topic or settings.ROCKETMQ_TOPIC
    target_group = consumer_group or settings.ROCKETMQ_CONSUMER_GROUP
    return SimpleConsumer(
        client_configuration=config,
        consumer_group=target_group,
        subscription={target_topic: FilterExpression("*")},
        await_duration=settings.ROCKETMQ_AWAIT_DURATION,
    )


_producer_singleton: Optional[RocketMQEventProducer] = None


def get_rocketmq_producer() -> RocketMQEventProducer:
    """获取全局 RocketMQ Producer 单例"""
    global _producer_singleton
    if _producer_singleton is None:
        _producer_singleton = RocketMQEventProducer()
    return _producer_singleton


async def close_rocketmq_producer() -> None:
    """应用关闭时释放全局 Producer"""
    global _producer_singleton
    if _producer_singleton is not None:
        await _producer_singleton.close()
        _producer_singleton = None
