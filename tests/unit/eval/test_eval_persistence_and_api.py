import json
import uuid
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy import delete, func, select

from app.api.deps import get_eval_repo
from app.infra.db.models import EvalBadCase, EvalCaseResult, EvalRun
from app.infra.db.repositories.eval_repo import EvalRepository
from app.infra.db.session import AsyncSessionLocal, init_db_tables
from app.main import app
from eval.run_eval import execute_eval, import_reports
from eval.schemas import (
    CaseCategory,
    CaseEvalResult,
    EvalCase,
    EvalRunReport,
    JudgeResult,
    RedlineGates,
    RuleCheckResult,
)


def _make_case_result(
    case_id: str,
    passed: bool,
    *,
    category: CaseCategory = CaseCategory.FACTUAL,
    tags: list[str] | None = None,
    root_cause: str = "none",
    latency_ms: float = 120.0,
) -> CaseEvalResult:
    return CaseEvalResult(
        case_id=case_id,
        category=category,
        tags=tags or ["smoke"],
        passed=passed,
        first_hit_rank=1 if passed else None,
        all_expected_covered=passed,
        rule_result=RuleCheckResult(),
        judge_result=JudgeResult(
            judge_model="test-judge",
            redline_gates=RedlineGates(
                core_fact_pass=passed,
                exception_pass=passed,
                faithfulness_pass=passed,
            ),
            unsupported_claims=[] if passed else ["编造条款"],
            reason="ok" if passed else "核心结论错误",
        ),
        root_cause="none" if passed else root_cause,
        total_ms=latency_ms,
        trace_payload={
            "query": f"测试问题 {case_id}",
            "answer_text": f"测试回答 {case_id}",
            "reranked_children": [{"doc_id": "d1", "title": "考勤管理办法", "rerank_score": 0.91}],
        },
    )


def _make_report(
    run_id: str,
    cases: list[CaseEvalResult],
    *,
    dataset_name: str = "golden_v1",
    dataset_hash: str = "a" * 64,
    profile: str = "e2e",
    gate_passed: bool = True,
    summary_metrics: dict[str, float] | None = None,
) -> EvalRunReport:
    passed_count = sum(1 for c in cases if c.passed)
    total = len(cases)
    return EvalRunReport(
        run_id=run_id,
        timestamp="2026-12-20T10:00:00+00:00",
        mode="e2e",
        profile=profile,
        git_commit="abc1234",
        dataset_path=f"eval/datasets/{dataset_name}.jsonl",
        dataset_name=dataset_name,
        dataset_hash=dataset_hash,
        config_snapshot={"mode": "e2e", "top_k": 5},
        duration_ms=1500.0,
        summary_metrics=summary_metrics
        or {
            "total_cases": float(total),
            "passed_cases": float(passed_count),
            "redline_pass_rate": round(passed_count / total, 4) if total else 0.0,
            "recall@5": 0.95,
        },
        gate_passed=gate_passed,
        gate_violations=[],
        cases=cases,
    )


@pytest.fixture
async def db_cleanup():
    """初始化表并在测试结束后清理本次测试写入的 run 与 bad_case"""
    await init_db_tables()
    created_run_ids: list[str] = []
    created_bad_case_ids: list[int] = []
    yield created_run_ids, created_bad_case_ids

    async with AsyncSessionLocal() as session:
        async with session.begin():
            if created_run_ids:
                await session.execute(
                    delete(EvalRun).where(EvalRun.run_id.in_(created_run_ids))
                )
            if created_bad_case_ids:
                await session.execute(
                    delete(EvalBadCase).where(EvalBadCase.id.in_(created_bad_case_ids))
                )


async def test_idempotent_upsert_eval_run(db_cleanup):
    """验证单事务幂等入库：重复导入同一 run_id 不产生重复记录并能更新字段"""
    created_run_ids, _ = db_cleanup
    repo = EvalRepository()
    run_id = f"test_idem_{uuid.uuid4().hex[:8]}"
    created_run_ids.append(run_id)

    report_v1 = _make_report(
        run_id,
        [
            _make_case_result("c1", True),
            _make_case_result("c2", False, tags=["high_risk"], root_cause="generation_error"),
        ],
        gate_passed=False,
    )
    await repo.upsert_eval_run(report_v1)

    # 第二次更新同一 run_id（c2 变为通过且移除旧数据检查幂等）
    report_v2 = _make_report(
        run_id,
        [
            _make_case_result("c1", True),
            _make_case_result("c2", True, tags=["high_risk"]),
        ],
        gate_passed=True,
    )
    await repo.upsert_eval_run(report_v2)

    async with AsyncSessionLocal() as session:
        run_cnt = (
            await session.execute(select(func.count(EvalRun.id)).where(EvalRun.run_id == run_id))
        ).scalar()
        case_cnt = (
            await session.execute(
                select(func.count(EvalCaseResult.id)).where(EvalCaseResult.run_id == run_id)
            )
        ).scalar()

    assert run_cnt == 1
    assert case_cnt == 2

    run_row = await repo.get_run_by_id(run_id)
    assert run_row is not None
    assert run_row.gate_passed is True
    assert run_row.passed_cases == 2
    assert run_row.high_risk_failed_count == 0


async def test_cli_db_failure_graceful_degradation(tmp_path: Path):
    """验证数据库写入异常时仅降级告警，不丢失本地 JSON 报告，也不覆盖退出码"""
    dataset = tmp_path / "mini.jsonl"
    case_obj = EvalCase(
        id="case_01",
        category=CaseCategory.FACTUAL,
        query="测试年假天数",
        expected_docs=[],
        reference_answer="5天",
        tags=["smoke"],
    )
    dataset.write_text(case_obj.model_dump_json() + "\n", encoding="utf-8")

    fake_runner = AsyncMock()
    fake_runner.run = AsyncMock(return_value=[_make_case_result("case_01", True)])

    failing_repo = AsyncMock(spec=EvalRepository)
    failing_repo.upsert_eval_run = AsyncMock(side_effect=RuntimeError("PostgreSQL connection refused"))

    out_dir = tmp_path / "reports"
    exit_code = await execute_eval(
        mode="e2e",
        dataset_path=dataset,
        output_dir=out_dir,
        persist=True,
        eval_repo=failing_repo,
        runner=fake_runner,
    )

    # 原有 PASS 退出码必须保持为 0，且本地报告文件完整生成
    assert exit_code == 0
    json_files = list(out_dir.glob("*.json"))
    md_files = list(out_dir.glob("*_diff.md"))
    assert len(json_files) == 1
    assert len(md_files) == 1

    saved = json.loads(json_files[0].read_text(encoding="utf-8"))
    assert saved["dataset_name"] == "mini"
    assert len(saved["dataset_hash"]) == 64


async def test_eval_runs_diff_and_case_detail_api(db_cleanup):
    """覆盖 runs 列表筛选、diff 5 种状态归类/排序/hash 提示及单题详情懒加载 API"""
    created_run_ids, _ = db_cleanup
    repo = EvalRepository()
    suffix = uuid.uuid4().hex[:6]
    base_id = f"test_base_{suffix}"
    target_id = f"test_target_{suffix}"
    created_run_ids.extend([base_id, target_id])

    base_report = _make_report(
        base_id,
        [
            _make_case_result("c_regressed", True, tags=["high_risk"]),
            _make_case_result("c_fixed", False, root_cause="retrieval_miss"),
            _make_case_result("c_unchanged_pass", True),
            _make_case_result("c_unchanged_fail", False, root_cause="generation_error"),
            _make_case_result("c_removed", True),
        ],
        dataset_name=f"ds_{suffix}",
        dataset_hash="1" * 64,
        summary_metrics={"redline_pass_rate": 0.6, "recall@5": 0.8},
    )
    target_report = _make_report(
        target_id,
        [
            _make_case_result("c_regressed", False, tags=["high_risk"], root_cause="generation_error"),
            _make_case_result("c_fixed", True),
            _make_case_result("c_unchanged_pass", True),
            _make_case_result("c_unchanged_fail", False, root_cause="generation_error"),
            _make_case_result("c_added", True),
        ],
        dataset_name=f"ds_{suffix}",
        dataset_hash="2" * 64,  # 故意制造 dataset_hash 不一致
        summary_metrics={"redline_pass_rate": 0.6, "recall@5": 0.9},
    )
    await repo.upsert_eval_run(base_report)
    await repo.upsert_eval_run(target_report)

    app.dependency_overrides[get_eval_repo] = lambda: repo
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. GET /api/eval/runs
            r_runs = await client.get("/api/eval/runs", params={"dataset_name": f"ds_{suffix}"})
            assert r_runs.status_code == 200
            runs_body = r_runs.json()
            assert runs_body["total"] == 2
            assert {item["run_id"] for item in runs_body["items"]} == {base_id, target_id}

            # 2. GET /api/eval/diff
            r_diff = await client.get(
                "/api/eval/diff",
                params={"base_run_id": base_id, "target_run_id": target_id},
            )
            assert r_diff.status_code == 200
            diff_body = r_diff.json()
            assert diff_body["dataset_hash_matched"] is False
            assert diff_body["dataset_hash_warning"]
            assert diff_body["metrics_delta"]["recall@5"]["delta"] == pytest.approx(0.1)
            assert diff_body["summary"] == {
                "regressed": 1,
                "fixed": 1,
                "unchanged": 2,
                "added": 1,
                "removed": 1,
            }
            # 验证默认优先级：regressed 第一个，其次 unchanged_fail（仍失败），最后 unchanged_pass
            ordered_ids = [c["case_id"] for c in diff_body["cases"]]
            assert ordered_ids[0] == "c_regressed"
            assert ordered_ids[1] == "c_unchanged_fail"
            assert ordered_ids[-1] == "c_unchanged_pass"

            # 3. GET /api/eval/runs/{run_id}/cases/{case_id}
            r_detail = await client.get(f"/api/eval/runs/{target_id}/cases/c_regressed")
            assert r_detail.status_code == 200
            detail_body = r_detail.json()
            assert detail_body["case_id"] == "c_regressed"
            assert detail_body["passed"] is False
            assert detail_body["trace_payload"]["query"] == "测试问题 c_regressed"
            assert detail_body["scores"]["core_fact_pass"] is False
    finally:
        app.dependency_overrides.clear()


async def test_bad_case_lifecycle_and_export_jsonl_api(db_cleanup):
    """覆盖 Bad Case 创建、列表筛选、状态机流转校验与标准 golden_v1.jsonl 单行导出"""
    _, created_bad_case_ids = db_cleanup
    repo = EvalRepository()

    app.dependency_overrides[get_eval_repo] = lambda: repo
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. POST /api/eval/bad-cases
            create_payload = {
                "query": "试用期满转正需要提交哪些材料？",
                "answer": "只需要口头申请即可。",
                "expected_notes": "需在OA提交转正申请表及导师评价表。",
                "reason_category": "回答幻觉",
                "source": "chat_feedback",
                "session_id": "sess-001",
                "message_id": "msg-001",
                "trace_snapshot": {
                    "org_ids": ["default"],
                    "citations": [{"title": "新员工试用期管理办法", "version": "v2.0"}],
                },
            }
            r_create = await client.post("/api/eval/bad-cases", json=create_payload)
            assert r_create.status_code == 201
            created = r_create.json()
            bc_id = created["id"]
            created_bad_case_ids.append(bc_id)
            assert created["status"] == "pending"
            assert created["has_trace"] is True

            # 2. GET /api/eval/bad-cases（列表不返回 trace_snapshot）
            r_list = await client.get(
                "/api/eval/bad-cases",
                params={"status": "pending", "reason_category": "回答幻觉"},
            )
            assert r_list.status_code == 200
            list_body = r_list.json()
            matched = [i for i in list_body["items"] if i["id"] == bc_id]
            assert len(matched) == 1
            assert "trace_snapshot" not in matched[0]
            assert matched[0]["has_trace"] is True

            # 3. PATCH /api/eval/bad-cases/{id} 合法状态机流转 pending -> triaged -> promoted
            r_triage = await client.patch(
                f"/api/eval/bad-cases/{bc_id}",
                json={"status": "triaged", "expected_notes": "需在OA提交转正申请表及主管评语。"},
            )
            assert r_triage.status_code == 200
            assert r_triage.json()["status"] == "triaged"

            r_promote = await client.patch(
                f"/api/eval/bad-cases/{bc_id}",
                json={"status": "promoted", "promoted_case_id": "golden_bc_001"},
            )
            assert r_promote.status_code == 200
            assert r_promote.json()["status"] == "promoted"
            assert r_promote.json()["promoted_case_id"] == "golden_bc_001"

            # 非法状态流转：promoted -> pending 应返回 400
            r_invalid = await client.patch(
                f"/api/eval/bad-cases/{bc_id}",
                json={"status": "pending"},
            )
            assert r_invalid.status_code == 400

            # 4. GET /api/eval/bad-cases/{id}/export-jsonl 严格符合 EvalCase 12 字段规范
            r_export = await client.get(f"/api/eval/bad-cases/{bc_id}/export-jsonl")
            assert r_export.status_code == 200
            export_body = r_export.json()
            jsonl_line = export_body["jsonl"]
            assert "\n" not in jsonl_line

            parsed = json.loads(jsonl_line)
            validated = EvalCase.model_validate(parsed)
            assert validated.id == "golden_bc_001"
            assert validated.category == CaseCategory.FALSE_PREMISE
            assert validated.query == "试用期满转正需要提交哪些材料？"
            assert validated.reference_answer == "需在OA提交转正申请表及主管评语。"
            assert len(validated.expected_docs) == 1
            assert validated.expected_docs[0].title == "新员工试用期管理办法"
            assert set(parsed.keys()) == set(EvalCase.model_fields.keys())
    finally:
        app.dependency_overrides.clear()


async def test_import_reports_idempotent(tmp_path: Path, db_cleanup):
    """验证历史报告补导命令幂等导入本地 JSON 文件"""
    created_run_ids, _ = db_cleanup
    run_id = f"test_import_{uuid.uuid4().hex[:8]}"
    created_run_ids.append(run_id)

    report = _make_report(run_id, [_make_case_result("c1", True)], dataset_hash="")
    report_file = tmp_path / f"{run_id}.json"
    report_file.write_text(report.model_dump_json(indent=2), encoding="utf-8")

    summary1 = await import_reports([report_file], ensure_tables=False)
    summary2 = await import_reports([report_file], ensure_tables=False)

    assert summary1["imported"] == 1
    assert summary2["imported"] == 1
    assert summary2["failed"] == 0
