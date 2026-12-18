from types import SimpleNamespace
from unittest.mock import AsyncMock
import pytest
from app.infra.search.es_store import ElasticsearchChildStore
from app.ingestion.pipeline import IngestionPipeline
from app.schemas.events import DocumentEventType, DocumentLifecycleEvent
from app.workers.ingestion_worker import DocumentEventProcessor


@pytest.mark.asyncio
async def test_blue_green_activation_order():
    """验证蓝绿切换顺序：先激活 ES 新版 -> 切换 PG -> 再废止 ES 旧版，彻底消除检索盲区"""
    call_order = []

    doc_repo = SimpleNamespace(
        get_active_by_group=AsyncMock(
            return_value=SimpleNamespace(doc_id="doc_v1", revision_seq=1)
        ),
        switch_active_version=AsyncMock(
            side_effect=lambda gid, tid: call_order.append(("pg_switch", gid, tid)) or ["doc_v1"]
        ),
        update_status=AsyncMock(),
    )
    es_store = SimpleNamespace(
        update_status_by_doc_id=AsyncMock(
            side_effect=lambda did, st: call_order.append(("es_status", did, st)) or 5
        )
    )

    pipeline = IngestionPipeline(doc_repo=doc_repo, es_store=es_store)
    res = await pipeline.activate_version_blue_green(
        doc_group_id="grp_policy_1",
        target_doc_id="doc_v2",
        revision_seq=2,
    )

    assert res["activated"] is True
    assert res["deprecated_doc_ids"] == ["doc_v1"]
    assert call_order == [
        ("es_status", "doc_v2", "active"),
        ("pg_switch", "grp_policy_1", "doc_v2"),
        ("es_status", "doc_v1", "deprecated"),
    ]


@pytest.mark.asyncio
async def test_out_of_order_event_does_not_overwrite_newer_active():
    """验证乱序保护：线上已有更高 revision_seq 版本时，晚到旧版本仅归档为 deprecated"""
    doc_repo = SimpleNamespace(
        get_active_by_group=AsyncMock(
            return_value=SimpleNamespace(doc_id="doc_v3", revision_seq=3)
        ),
        switch_active_version=AsyncMock(),
        update_status=AsyncMock(),
    )
    es_store = SimpleNamespace(update_status_by_doc_id=AsyncMock())

    pipeline = IngestionPipeline(doc_repo=doc_repo, es_store=es_store)
    res = await pipeline.activate_version_blue_green(
        doc_group_id="grp_policy_1",
        target_doc_id="doc_v2",
        revision_seq=2,
    )

    assert res["activated"] is False
    assert res["final_status"] == "deprecated"
    doc_repo.switch_active_version.assert_not_awaited()
    es_store.update_status_by_doc_id.assert_awaited_once_with("doc_v2", "deprecated")
    doc_repo.update_status.assert_awaited_once_with("doc_v2", "deprecated")


@pytest.mark.asyncio
async def test_worker_idempotency_skips_completed_event():
    """验证消费幂等：已完成事件重复投递时直接跳过，不重复触发入库或切换"""
    pipeline = SimpleNamespace(
        ingest_version_shadow=AsyncMock(),
        activate_version_blue_green=AsyncMock(),
        rollback_to_version=AsyncMock(),
        deprecate_version=AsyncMock(),
    )
    task_repo = SimpleNamespace(
        get_by_event_id=AsyncMock(
            return_value=SimpleNamespace(event_id="evt_done", status="completed")
        ),
        create_task=AsyncMock(),
        update_status=AsyncMock(),
    )

    processor = DocumentEventProcessor(pipeline=pipeline, task_repo=task_repo)
    event = DocumentLifecycleEvent(
        event_id="evt_done",
        task_id="task_done",
        event_type=DocumentEventType.DOC_PUBLISHED,
        doc_group_id="grp_1",
        doc_id="doc_1",
        revision_seq=1,
        filename="test.pdf",
    )

    await processor.process_event(event)
    pipeline.ingest_version_shadow.assert_not_awaited()
    task_repo.update_status.assert_not_awaited()


@pytest.mark.asyncio
async def test_worker_handles_rollback_and_deprecate_events():
    """验证秒级回滚与废止事件分发及任务状态流转"""
    pipeline = SimpleNamespace(
        rollback_to_version=AsyncMock(return_value={"active_doc_id": "doc_v1"}),
        deprecate_version=AsyncMock(return_value=True),
    )
    task_repo = SimpleNamespace(
        get_by_event_id=AsyncMock(return_value=SimpleNamespace(status="pending")),
        create_task=AsyncMock(),
        update_status=AsyncMock(),
    )

    processor = DocumentEventProcessor(pipeline=pipeline, task_repo=task_repo)
    rb_event = DocumentLifecycleEvent(
        event_id="evt_rb",
        task_id="task_rb",
        event_type=DocumentEventType.DOC_ROLLBACK,
        doc_group_id="grp_1",
        doc_id="doc_v1",
        revision_seq=1,
    )
    await processor.process_event(rb_event)
    pipeline.rollback_to_version.assert_awaited_once_with(
        doc_group_id="grp_1",
        target_doc_id="doc_v1",
    )

    dep_event = DocumentLifecycleEvent(
        event_id="evt_dep",
        task_id="task_dep",
        event_type=DocumentEventType.DOC_DEPRECATED,
        doc_group_id="grp_1",
        doc_id="doc_v2",
        revision_seq=2,
    )
    await processor.process_event(dep_event)
    pipeline.deprecate_version.assert_awaited_once_with("doc_v2")


def test_es_filter_defaults_to_active_status():
    """验证未传过滤条件时 ES 仍强制只召回 status=active，屏蔽 indexing/deprecated"""
    clauses = ElasticsearchChildStore.build_filter_clauses(None)
    assert clauses == [{"term": {"status": "active"}}]
