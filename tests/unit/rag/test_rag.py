from types import SimpleNamespace
import pytest
from app.infra.search.es_store import ElasticsearchChildStore
from app.rag.context_builder import ParentContextBuilder
from app.rag.retriever import rrf_fuse_and_deduplicate
from app.schemas.retrieval import RetrievalFilter, RetrievedChild
from eval.metrics import compute_recall_and_mrr, first_hit_rank


def _make_child(cid: str, pid: str, title: str = "休假管理办法", content: str = "年假5天") -> RetrievedChild:
    return RetrievedChild(
        child_id=cid,
        parent_id=pid,
        doc_id="doc_1",
        org_id="org_1",
        parent_index=1,
        title=title,
        filename=f"{title}.pdf",
        version="2024版",
        section_path="第二章 年假",
        page=2,
        content=content,
    )


def test_rrf_fuse_deduplicates_by_child_id_and_truncates_top_k():
    """验证 child_id 去重、标准 RRF(k=60) 融合排序以及 Top-K 截断"""
    dense = [
        _make_child("c1", "p1"),
        _make_child("c2", "p1"),
        _make_child("c3", "p2"),
    ]
    bm25 = [
        _make_child("c2", "p1"),  # 双路均命中，RRF 分数应最高
        _make_child("c4", "p3"),
    ]
    fused = rrf_fuse_and_deduplicate(dense, bm25, rrf_k=60, top_k=3)

    assert len(fused) == 3
    assert fused[0].child_id == "c2"
    assert fused[0].dense_rank == 2
    assert fused[0].bm25_rank == 1
    assert len({c.child_id for c in fused}) == 3


def test_es_prefilter_builds_org_id_in_clause():
    """验证 org_id IN [...] 与版本前置过滤子句构建"""
    clauses = ElasticsearchChildStore.build_filter_clauses(
        RetrievalFilter(org_ids=["org_a", "org_b"], version="2024版", status="active")
    )
    assert {"terms": {"org_id": ["org_a", "org_b"]}} in clauses
    assert {"term": {"version": "2024版"}} in clauses
    assert {"term": {"status": "active"}} in clauses


@pytest.mark.asyncio
async def test_parent_context_builder_fetches_and_deduplicates_parents():
    """验证命中多个同父块子块时按 parent_id 去重并补充相邻父块"""

    class FakeChunkRepo:
        async def get_by_ids(self, parent_ids):
            return {
                "p1": SimpleNamespace(
                    parent_id="p1",
                    doc_id="doc_1",
                    parent_index=1,
                    section_path="第二章 年假",
                    page_start=2,
                    page_end=2,
                    content="第二章 年假完整规定正文",
                    metadata_json={"title": "休假管理办法", "filename": "休假管理办法.pdf", "version": "2024版"},
                )
            }

        async def get_adjacent_chunks(self, doc_index_pairs):
            return {
                ("doc_1", 0): SimpleNamespace(
                    section_path="第一章 总则",
                    content="第一章总则适用全体员工",
                )
            }

    builder = ParentContextBuilder(chunk_repo=FakeChunkRepo())
    children = [
        _make_child("c1", "p1"),
        _make_child("c2", "p1"),  # 同一个父块应合并去重
    ]
    contexts, text, compressed, _, _ = await builder.build("年假有几天", children, include_adjacent=True)

    assert len(contexts) == 1
    assert not compressed
    assert "第二章 年假完整规定正文" in text
    assert "上文参考 - 第一章 总则" in text


def test_eval_metrics_recall_and_mrr():
    """验证文档/条款级 Recall@K 与 MRR@K 指标计算"""
    cands = [
        _make_child("c1", "p1", title="培训管理办法", content="讲师课酬标准"),
        _make_child("c2", "p2", title="休假管理办法", content="工作满1年享年假5天"),
    ]
    rank = first_hit_rank(cands, expected_titles=["休假管理办法"], expected_keywords=["年假"], k=5)
    assert rank == 2

    recall, mrr = compute_recall_and_mrr([1, 2, None])
    assert round(recall, 4) == round(2 / 3, 4)
    assert round(mrr, 4) == round((1.0 + 0.5) / 3, 4)


def test_fastapi_app_imports_and_routes_registered():
    """验证 FastAPI 主应用及 v1 路由可正常加载注册"""
    from app.main import app

    paths = {route.path for route in app.routes}
    assert "/health" in paths
    assert "/api/v1/chat" in paths
    assert "/api/v1/documents" in paths
    assert "/api/v1/documents/upload" in paths
    assert "/api/v1/conversations" in paths


def test_build_citations_uses_storage_path_and_preserves_slashes():
    """验证溯源链接优先使用带子目录的 storage_path，并正确保留斜杠且编码中文"""
    from app.rag.pipeline import RAGPipeline
    from app.schemas.retrieval import ParentContext

    contexts = [
        ParentContext(
            parent_id="p1",
            doc_id="doc_59295f8fd7a7408f",
            title="招商金科薪酬管理办法",
            filename="15.招商金科薪酬管理办法.pdf",
            version="招商金科字〔2022〕23号",
            section_path="第三章 薪资构成",
            page_start=4,
            page_end=4,
            content="正文",
        ),
        ParentContext(
            parent_id="p2",
            doc_id="legacy_doc",
            title="内部推荐管理办法",
            filename="1.内部推荐管理办法.pdf",
            version="2018版",
            section_path="第五条",
            page_start=2,
            page_end=2,
            content="正文",
        ),
    ]
    citations = RAGPipeline.build_citations(
        contexts,
        storage_path_map={
            "doc_59295f8fd7a7408f": "doc_59295f8fd7a7408f/15.招商金科薪酬管理办法.pdf",
        },
    )
    assert len(citations) == 2
    assert citations[0].url.startswith("/static/uploads/doc_59295f8fd7a7408f/15.")
    assert citations[0].url.endswith("#page=4")
    assert citations[1].url.startswith("/static/uploads/1.")
    assert citations[1].url.endswith("#page=2")
