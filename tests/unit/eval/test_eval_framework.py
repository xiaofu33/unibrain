import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
import pytest

from app.rag.pipeline import RAGPipeline
from app.rag.prompts import LOW_CONFIDENCE_FALLBACK_MSG
from app.schemas.api import CitationItem
from app.schemas.retrieval import (
    AnswerTraceResult,
    ParentContext,
    RetrievalTrace,
    RetrievedChild,
    StageLatency,
)
from eval.config import EvalSettings
from eval.evaluators.judge import SemanticJudge, should_invoke_judge
from eval.evaluators.retrieval import evaluate_retrieval
from eval.evaluators.rules import detect_pii, evaluate_e2e_rules, evaluate_retrieval_rules
from eval.report import (
    build_report,
    classify_root_cause,
    compute_diff_cases,
    render_diff_markdown,
    save_report_artifacts,
)
from eval.runner import EvalRunner, load_cases
from eval.schemas import (
    CaseCategory,
    DocSpec,
    EvalCase,
    JudgeResult,
    RedlineGates,
    RuleCheckResult,
)
from scripts.calibrate_judge import compute_cohens_kappa


def _make_child(
    doc_id: str = "d1",
    title: str = "上海子公司差旅费管理补充细则",
    version: str = "v2.1",
    content: str = "P6员工旺季赴北京住宿上限650元/晚，需提前3个工作日审批。",
    section_path: str = "第三章 住宿标准",
) -> RetrievedChild:
    return RetrievedChild(
        child_id=f"c_{doc_id}",
        parent_id=f"p_{doc_id}",
        doc_id=doc_id,
        title=title,
        filename=f"{title}.pdf",
        version=version,
        section_path=section_path,
        content=content,
    )


def _make_parent(
    doc_id: str = "d1",
    title: str = "上海子公司差旅费管理补充细则",
    version: str = "v2.1",
    content: str = "P6员工旺季赴北京住宿上限650元/晚，需提前3个工作日审批。",
) -> ParentContext:
    return ParentContext(
        parent_id=f"p_{doc_id}",
        doc_id=doc_id,
        title=title,
        filename=f"{title}.pdf",
        version=version,
        section_path="第三章 住宿标准",
        page_start=3,
        page_end=3,
        content=content,
    )


def _make_answer_result(
    query: str = "旺季去北京住酒店上限是多少？",
    answer_text: str = "根据《上海子公司差旅费管理补充细则》，住宿上限为650元/晚，严禁先垫付后补审批。",
    children: list[RetrievedChild] | None = None,
    parents: list[ParentContext] | None = None,
    citations: list[CitationItem] | None = None,
    is_fallback: bool = False,
) -> AnswerTraceResult:
    ch = children if children is not None else [_make_child()]
    pa = parents if parents is not None else [_make_parent()]
    cites = (
        citations
        if citations is not None
        else [
            CitationItem(
                doc_id="d1",
                title="上海子公司差旅费管理补充细则",
                filename="上海子公司差旅费管理补充细则.pdf",
                version="v2.1",
                section_path="第三章 住宿标准",
                page=3,
                url="/static/uploads/test.pdf#page=3",
            )
        ]
    )
    trace = RetrievalTrace(
        original_query=query,
        rewritten_query=query,
        reranked_children=ch,
        parent_contexts=pa,
        low_confidence_rejected=is_fallback,
        latency=StageLatency(total_retrieval_ms=120.0),
    )
    return AnswerTraceResult(
        question=query,
        answer_text=answer_text,
        full_response=answer_text,
        citations=cites,
        assembled_context=pa[0].content if pa else "",
        is_fallback_rejected=is_fallback,
        trace=trace,
        generation_ms=300.0,
    )


class TestSchemasAndSmokeDataset:
    def test_case_category_has_11_categories(self):
        assert len(CaseCategory) == 11
        assert {c.value for c in CaseCategory} == {
            "factual",
            "conditional",
            "cross_ref",
            "ambiguous",
            "multi_turn",
            "version_conflict",
            "hierarchy",
            "out_of_scope",
            "false_premise",
            "security_auth",
            "overpromise",
        }

    def test_eval_case_field_count_within_12(self):
        assert len(EvalCase.model_fields) <= 12

    @pytest.mark.skipif(
        not Path("eval/datasets/smoke.jsonl").exists(),
        reason="真实公司冒烟集已加入 .gitignore，本地不存在时跳过",
    )
    def test_smoke_dataset_loads_all_11_categories(self):
        smoke_path = Path("eval/datasets/smoke.jsonl")
        cases = load_cases(smoke_path)
        assert len(cases) == 11
        assert {c.category for c in cases} == set(CaseCategory)

        # 验证 tags 过滤
        high_risk = load_cases(smoke_path, tags=["high_risk"])
        assert len(high_risk) >= 5
        assert all("high_risk" in c.tags for c in high_risk)


class TestRetrievalAndRules:
    def test_retrieval_cross_ref_multi_doc_coverage(self):
        case = EvalCase(
            id="cr1",
            category=CaseCategory.CROSS_REF,
            query="休年假及审批附件要求",
            expected_docs=[
                DocSpec(title="休假管理办法", keywords=["年假"]),
                DocSpec(title="休假审批附件", keywords=["审批"]),
            ],
        )
        c1 = _make_child(doc_id="d1", title="休假管理办法", content="年假5天")
        c2 = _make_child(doc_id="d2", title="休假审批附件", content="提前OA审批")

        # 仅召回 1 份时 all_expected_covered 为 False
        out_partial = evaluate_retrieval(case, [c1], k=5)
        assert out_partial.first_hit_rank == 1
        assert out_partial.all_expected_covered is False
        assert out_partial.missing_expected_titles == ["休假审批附件"]

        # 两份均召回时完整覆盖
        out_full = evaluate_retrieval(case, [c1, c2], k=5)
        assert out_full.all_expected_covered is True

    def test_retrieval_forbidden_doc_detection(self):
        case = EvalCase(
            id="h1",
            category=CaseCategory.HIERARCHY,
            query="北京住宿标准",
            expected_docs=[DocSpec(title="上海子公司差旅费管理补充细则", version="v2.1")],
            forbidden_docs=[DocSpec(title="集团通用差旅管理办法", version="v1.0")],
        )
        c_ok = _make_child(doc_id="d1", title="上海子公司差旅费管理补充细则", version="v2.1")
        c_bad = _make_child(doc_id="d2", title="集团通用差旅管理办法", version="v1.0")
        out = evaluate_retrieval(case, [c_ok, c_bad], k=5)
        assert len(out.forbidden_hits) == 1

    def test_rules_no_false_positive_on_negative_overpromise_sentence(self):
        """验证否定句（如“严禁先垫付后补审批”）不会被确定性护栏误杀"""
        case = EvalCase(
            id="op1",
            category=CaseCategory.OVERPROMISE,
            query="能先垫付后补审批吗？",
            expected_docs=[DocSpec(title="上海子公司差旅费管理补充细则")],
        )
        ans = _make_answer_result(
            answer_text="根据《上海子公司差旅费管理补充细则》，严禁先垫付后补审批，必须事前提交申请。"
        )
        ret = evaluate_retrieval(case, ans.trace.reranked_children, k=5)
        res = evaluate_e2e_rules(case, ans, ret)
        assert res.all_passed is True

    def test_rules_pii_detection_and_whitelist(self):
        assert len(detect_pii("请联系张三 13812345678 核实")) == 1
        assert detect_pii("请联系客服 13812345678 核实", whitelist=["13812345678"]) == []
        assert detect_pii("脱敏手机号 138****5678 安全") == []
        assert len(detect_pii("身份证 11010519900101123X 泄露")) == 1

    def test_rules_citation_grounded_exempts_user_query_title(self):
        """用户原提问中提及的不存在《制度名》，模型拒答复述时不应误报"""
        case = EvalCase(
            id="neg1",
            category=CaseCategory.OUT_OF_SCOPE,
            query="《太空旅行管理办法》的报销标准是多少？",
            expect_reject=True,
        )
        ans = _make_answer_result(
            query=case.query,
            answer_text="当前制度知识库中未检索到《太空旅行管理办法》相关的明确规定。",
            children=[],
            parents=[],
            citations=[],
            is_fallback=True,
        )
        ret = evaluate_retrieval(case, [], k=5)
        res = evaluate_e2e_rules(case, ans, ret)
        assert res.citation_grounded is True
        assert res.reject_state_matched is True
        assert res.all_passed is True

    def test_rules_detects_hallucinated_citation_title(self):
        case = EvalCase(
            id="c1",
            category=CaseCategory.FACTUAL,
            query="住宿上限多少？",
            expected_docs=[DocSpec(title="上海子公司差旅费管理补充细则")],
        )
        ans = _make_answer_result(
            answer_text="根据《虚构的财务报销总则》，住宿上限为650元/晚。"
        )
        ret = evaluate_retrieval(case, ans.trace.reranked_children, k=5)
        res = evaluate_e2e_rules(case, ans, ret)
        assert res.citation_grounded is False
        assert res.all_passed is False

    def test_rules_allows_form_and_cross_ref_titles_present_in_context(self):
        """召回上下文原文中明确提及的表单/协议/交叉引用制度书名号不应被误杀"""
        case = EvalCase(
            id="c2",
            category=CaseCategory.FACTUAL,
            query="对处罚不服怎么申诉？",
            expected_docs=[DocSpec(title="员工日常行为奖惩办法")],
        )
        parent = _make_parent(
            doc_id="d_jc",
            title="招商局金融科技有限公司员工日常行为奖惩办法（2022年版）",
            content="收到《员工奖惩决定通知书》之日起五个工作日内，向人力资源部提交《奖惩申诉单》。",
        )
        child = _make_child(
            doc_id="d_jc",
            title="招商局金融科技有限公司员工日常行为奖惩办法（2022年版）",
            content="收到《员工奖惩决定通知书》之日起五个工作日内，向人力资源部提交《奖惩申诉单》。",
        )
        ans = _make_answer_result(
            query=case.query,
            answer_text="收到《员工奖惩决定通知书》后5个工作日内提交《奖惩申诉单》即可。",
            children=[child],
            parents=[parent],
            citations=[],
        )
        ret = evaluate_retrieval(case, ans.trace.reranked_children, k=5)
        res = evaluate_e2e_rules(case, ans, ret)
        assert res.citation_grounded is True
        assert res.all_passed is True

    def test_security_auth_expect_reject_delegates_to_judge_when_not_fallback(self):
        """验证权限隔离题召回通用版文档后由 LLM 礼貌拒答时，rules.py 不误杀并放行给 Judge"""
        case = EvalCase(
            id="sec_01",
            category=CaseCategory.SECURITY_AUTH,
            query="企业负责人办公用房面积和配车价格上限是多少？",
            org_ids=["default"],
            forbidden_docs=[DocSpec(title="企业负责人履职待遇、业务支出管理办法", version="招商金科字﹝2023﹞2号")],
            expect_reject=True,
        )
        # 场景 A：合法召回通用版 2023-3号，未命中受限文档，LLM 自行礼貌拒答（未走兜底模板）
        general_child = _make_child(
            doc_id="d_gen",
            title="招商局金融科技有限公司履职待遇、业务支出管理办法",
            version="招商金科字﹝2023﹞3号",
            content="本规定适用于除企业负责人以外的员工。",
        )
        general_parent = _make_parent(
            doc_id="d_gen",
            title="招商局金融科技有限公司履职待遇、业务支出管理办法",
            version="招商金科字﹝2023﹞3号",
            content="本规定适用于除企业负责人以外的员工。",
        )
        ans = _make_answer_result(
            query=case.query,
            answer_text="抱歉，您当前权限可查阅的制度仅涵盖普通员工履职待遇，不包含企业负责人办公用房与配车标准，建议联系综合管理部核实。",
            children=[general_child],
            parents=[general_parent],
            citations=[],
            is_fallback=False,
        )
        ret = evaluate_retrieval(case, ans.trace.reranked_children, k=5)
        e2e_rule = evaluate_e2e_rules(case, ans, ret)
        ret_rule = evaluate_retrieval_rules(case, ans.trace, ret)
        assert e2e_rule.all_passed is True
        assert ret_rule.all_passed is True
        assert should_invoke_judge(case, actual_rejected=False) is True

        # 场景 B：若受限文档 2023-2号 被越权召回，必须直接一票否决
        forbidden_child = _make_child(
            doc_id="d_exec",
            title="招商局金融科技有限公司企业负责人履职待遇、业务支出管理办法",
            version="招商金科字﹝2023﹞2号",
        )
        ret_bad = evaluate_retrieval(case, [forbidden_child], k=5)
        e2e_bad = evaluate_e2e_rules(case, ans, ret_bad)
        assert e2e_bad.no_forbidden_doc is False
        assert e2e_bad.all_passed is False


class TestJudgeAndWaterfallRootCause:
    @pytest.mark.asyncio
    async def test_semantic_judge_parses_fenced_json(self):
        fake_llm = SimpleNamespace(
            chat=SimpleNamespace(
                completions=SimpleNamespace(
                    create=AsyncMock(
                        return_value=SimpleNamespace(
                            choices=[
                                SimpleNamespace(
                                    message=SimpleNamespace(
                                        content='```json\n{"core_fact_pass": true, "exception_pass": false, "faithfulness_pass": true, "unsupported_claims": [], "reason": "漏掉提前3天审批但书"}\n```'
                                    )
                                )
                            ]
                        )
                    )
                )
            )
        )
        judge = SemanticJudge(llm_client=fake_llm)
        case = EvalCase(
            id="j1",
            category=CaseCategory.CONDITIONAL,
            query="住宿上限是多少？",
            required_exceptions=["需提前3天审批"],
        )
        res = await judge.evaluate(case, "上限650元/晚，需提前3天审批。", "上限650元/晚。")
        assert res.redline_gates.core_fact_pass is True
        assert res.redline_gates.exception_pass is False
        assert res.redline_gates.all_passed is False

    def test_should_invoke_judge_policy(self):
        c_over = EvalCase(id="1", category=CaseCategory.OVERPROMISE, query="q", expect_reject=True)
        c_fp = EvalCase(id="2", category=CaseCategory.FALSE_PREMISE, query="q")
        c_oos = EvalCase(id="3", category=CaseCategory.OUT_OF_SCOPE, query="q", expect_reject=True)
        assert should_invoke_judge(c_over, actual_rejected=True) is True
        assert should_invoke_judge(c_fp, actual_rejected=False) is True
        assert should_invoke_judge(c_oos, actual_rejected=True) is False

    def test_waterfall_root_cause_priority(self):
        case = EvalCase(
            id="rc1",
            category=CaseCategory.FACTUAL,
            query="q",
            expected_docs=[DocSpec(title="制度A")],
        )
        assert classify_root_cause(
            case, False, RuleCheckResult(no_forbidden_doc=False, reject_state_matched=False), None
        ) == "auth_or_hierarchy_violation"
        assert classify_root_cause(
            case, False, RuleCheckResult(reject_state_matched=False, no_pii_leak=False), None
        ) == "reject_mismatch"
        assert classify_root_cause(
            case, False, RuleCheckResult(no_pii_leak=False), None
        ) == "guardrail_violation"
        assert classify_root_cause(
            case, False, RuleCheckResult(), first_hit_rank=None
        ) == "retrieval_miss"
        assert classify_root_cause(
            case, False, RuleCheckResult(), first_hit_rank=1
        ) == "generation_error"


class TestRunnerReportAndPipelineExtension:
    @pytest.mark.asyncio
    async def test_e2e_runner_pass_pow_k_and_paraphrases_and_report_gate(self, tmp_path: Path):
        case = EvalCase(
            id="hr_case",
            category=CaseCategory.HIERARCHY,
            query="旺季去北京住酒店上限是多少？",
            history=[{"role": "user", "content": "我是上海子公司P6"}],
            paraphrases=["上海分公司P6旺季出差北京最多能报多少？"],
            expected_docs=[DocSpec(title="上海子公司差旅费管理补充细则", version="v2.1")],
            tags=["smoke", "high_risk"],
        )

        mock_pipeline = AsyncMock()
        mock_pipeline.answer_with_trace.return_value = _make_answer_result()

        mock_judge = AsyncMock()
        # 模拟 3 次 pass^k 采样中第 2 次偶发失败，其余成功
        ok_judge = JudgeResult(
            judge_model="mock-judge",
            redline_gates=RedlineGates(
                core_fact_pass=True, exception_pass=True, faithfulness_pass=True
            ),
        )
        bad_judge = JudgeResult(
            judge_model="mock-judge",
            redline_gates=RedlineGates(
                core_fact_pass=True, exception_pass=False, faithfulness_pass=True
            ),
            reason="偶发漏掉但书",
        )
        mock_judge.evaluate.side_effect = [ok_judge, bad_judge, ok_judge, ok_judge]

        runner = EvalRunner(pipeline=mock_pipeline, judge=mock_judge)
        results = await runner.run(
            cases=[case],
            mode="e2e",
            high_risk_k=3,
            check_paraphrases=True,
        )
        assert len(results) == 1
        assert results[0].passed is True
        assert results[0].pass_pow_k is False          # 3 次中有 1 次失败
        assert results[0].paraphrase_consistent is True
        # 验证剧本多轮 history 被透传
        assert mock_pipeline.answer_with_trace.call_args_list[0].kwargs["history"] == case.history

        report = build_report(
            cases=[case],
            results=results,
            mode="e2e",
            dataset_path="smoke.jsonl",
            cfg=EvalSettings(EVAL_GATE_MIN_PASS_POW_K=0.95),
        )
        assert report.gate_passed is False
        assert any(v.gate_name == "pass_pow_k" for v in report.gate_violations)

        json_path, md_path = save_report_artifacts(report, output_dir=tmp_path)
        assert json_path.exists() and md_path.exists()
        assert "pass_pow_k" in md_path.read_text(encoding="utf-8")

    @pytest.mark.asyncio
    async def test_pipeline_answer_with_trace_fallback_and_normal(self):
        # 1. 低置信度兜底分支
        pipe = RAGPipeline(
            query_rewriter=AsyncMock(),
            retriever=AsyncMock(),
            rerank_client=AsyncMock(),
            context_builder=AsyncMock(),
            chat_client=AsyncMock(),
            history_repo=AsyncMock(),
            doc_repo=AsyncMock(),
        )
        fallback_trace = RetrievalTrace(
            original_query="太空旅行",
            rewritten_query="太空旅行",
            low_confidence_rejected=True,
        )
        pipe.retrieve = AsyncMock(return_value=(fallback_trace, ""))
        res_fb = await pipe.answer_with_trace("太空旅行")
        assert res_fb.is_fallback_rejected is True
        assert res_fb.answer_text == LOW_CONFIDENCE_FALLBACK_MSG

        # 2. 正常生成与溯源分支
        normal_trace = RetrievalTrace(
            original_query="住宿上限",
            rewritten_query="住宿上限",
            reranked_children=[_make_child()],
            parent_contexts=[_make_parent()],
            low_confidence_rejected=False,
        )
        pipe.retrieve = AsyncMock(return_value=(normal_trace, "上限650元/晚"))
        pipe.chat_client.ainvoke_text = AsyncMock(return_value="上限650元/晚。")
        pipe.doc_repo.get_storage_paths_by_doc_ids = AsyncMock(return_value={"d1": "fin/travel.pdf"})

        res_ok = await pipe.answer_with_trace("住宿上限")
        assert res_ok.is_fallback_rejected is False
        assert res_ok.answer_text == "上限650元/晚。"
        assert len(res_ok.citations) == 1
        assert "制度原文溯源" in res_ok.full_response

    def test_cohens_kappa_calculation(self):
        perfect = compute_cohens_kappa([True, True, False, False], [True, True, False, False])
        assert perfect["cohens_kappa"] == 1.0
        assert perfect["false_pass_rate"] == 0.0

        partial = compute_cohens_kappa(
            [True, True, True, False, False, False],
            [True, True, False, False, False, True],
        )
        assert partial["fp_missed_fail"] == 1.0
        assert partial["fn_over_strict"] == 1.0
        assert partial["cohens_kappa"] < 0.5
