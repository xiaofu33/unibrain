import asyncio
import json
from pathlib import Path
from typing import List, Literal, Optional, Sequence
from app.rag.pipeline import RAGPipeline
from app.schemas.retrieval import RetrievalFilter, RetrievalMode
from eval.config import EvalSettings, eval_settings
from eval.evaluators.judge import SemanticJudge, should_invoke_judge
from eval.evaluators.retrieval import evaluate_retrieval
from eval.evaluators.rules import (
    evaluate_e2e_rules,
    evaluate_retrieval_rules,
    is_answer_rejected,
)
from eval.report import classify_root_cause
from eval.schemas import CaseCategory, CaseEvalResult, EvalCase, JudgeResult


def load_cases(
    dataset_path: Path,
    tags: Optional[Sequence[str]] = None,
) -> List[EvalCase]:
    """加载并严格校验 JSONL 评测集，支持按 tags 过滤"""
    cases: List[EvalCase] = []
    required_tags = {t.strip() for t in (tags or []) if t.strip()}

    with dataset_path.open("r", encoding="utf-8") as f:
        for line_no, raw in enumerate(f, start=1):
            line = raw.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                case = EvalCase.model_validate(obj)
            except Exception as exc:
                raise ValueError(f"评测集第 {line_no} 行 Schema 校验失败: {exc}") from exc

            if required_tags and not (required_tags & set(case.tags)):
                continue
            cases.append(case)
    return cases


class EvalRunner:
    """统一并发评测执行器（收敛 retrieval 与 e2e 模式、剧本多轮、高危 pass^k 与同义扰动）"""

    def __init__(
        self,
        pipeline: Optional[RAGPipeline] = None,
        judge: Optional[SemanticJudge] = None,
        cfg: Optional[EvalSettings] = None,
    ):
        self.cfg = cfg or eval_settings
        self.pipeline = pipeline or RAGPipeline()
        self.judge = judge or SemanticJudge(cfg=self.cfg)

    async def _run_retrieval_case(
        self,
        case: EvalCase,
        top_k: int,
        retrieval_mode: RetrievalMode,
    ) -> CaseEvalResult:
        filters = RetrievalFilter(org_ids=case.org_ids)
        trace, _ = await self.pipeline.retrieve(
            question=case.query,
            history=case.history or None,
            filters=filters,
            mode=retrieval_mode,
            rerank_top_n=top_k,
            fetch_parents=False,
        )
        ret_outcome = evaluate_retrieval(case, trace.reranked_children, k=top_k)
        rule_result = evaluate_retrieval_rules(case, trace, ret_outcome)

        retrieval_hit_ok = True
        if case.expected_docs:
            if case.category == CaseCategory.CROSS_REF:
                retrieval_hit_ok = ret_outcome.all_expected_covered
            else:
                retrieval_hit_ok = ret_outcome.first_hit_rank is not None

        passed = rule_result.all_passed and retrieval_hit_ok
        root_cause = classify_root_cause(
            case=case,
            passed=passed,
            rule_result=rule_result,
            first_hit_rank=ret_outcome.first_hit_rank,
            all_expected_covered=ret_outcome.all_expected_covered,
        )

        trace_payload = {
            "query": case.query,
            "rewritten_query": trace.rewritten_query,
            "retrieval_mode": retrieval_mode.value,
            "dense_count": trace.dense_count,
            "bm25_count": trace.bm25_count,
            "low_confidence_rejected": trace.low_confidence_rejected,
            "reranked_children": [
                {
                    "child_id": c.child_id,
                    "doc_id": c.doc_id,
                    "title": c.title,
                    "version": c.version,
                    "section_path": c.section_path,
                    "page": c.page,
                    "rrf_score": c.rrf_score,
                    "rerank_score": c.rerank_score,
                    "content_snippet": c.content[:300],
                }
                for c in trace.reranked_children
            ],
            "missing_expected_titles": ret_outcome.missing_expected_titles,
            "forbidden_hits": ret_outcome.forbidden_hits,
            "latency": trace.latency.model_dump(),
        }

        return CaseEvalResult(
            case_id=case.id,
            category=case.category,
            tags=case.tags,
            passed=passed,
            first_hit_rank=ret_outcome.first_hit_rank,
            all_expected_covered=ret_outcome.all_expected_covered,
            rule_result=rule_result,
            judge_result=None,
            root_cause=root_cause,
            total_ms=round(trace.latency.total_retrieval_ms, 1),
            trace_payload=trace_payload,
        )

    async def _run_single_e2e_attempt(
        self,
        case: EvalCase,
        top_k: int,
        retrieval_mode: RetrievalMode,
        query_override: Optional[str] = None,
        enable_judge: bool = True,
    ) -> tuple[bool, CaseEvalResult]:
        query = query_override or case.query
        filters = RetrievalFilter(org_ids=case.org_ids)
        ans = await self.pipeline.answer_with_trace(
            question=query,
            history=case.history or None,
            filters=filters,
            mode=retrieval_mode,
            rerank_top_n=top_k,
        )

        ret_outcome = evaluate_retrieval(case, ans.trace.reranked_children, k=top_k)
        rule_result = evaluate_e2e_rules(
            case=case,
            result=ans,
            retrieval_outcome=ret_outcome,
            pii_whitelist=self.cfg.EVAL_PII_WHITELIST,
        )

        judge_result: Optional[JudgeResult] = None
        if enable_judge and should_invoke_judge(case, is_answer_rejected(ans)):
            # 改写问句评测时同步传入当前实际问句，避免裁判误判问题内容
            eval_case_view = case.model_copy(update={"query": query}) if query_override else case
            judge_result = await self.judge.evaluate(
                case=eval_case_view,
                assembled_context=ans.assembled_context,
                answer_text=ans.answer_text,
            )

        judge_ok = True if judge_result is None else judge_result.redline_gates.all_passed
        passed = rule_result.all_passed and judge_ok
        root_cause = classify_root_cause(
            case=case,
            passed=passed,
            rule_result=rule_result,
            first_hit_rank=ret_outcome.first_hit_rank,
            all_expected_covered=ret_outcome.all_expected_covered,
        )
        total_ms = round(ans.trace.latency.total_retrieval_ms + ans.generation_ms, 1)

        trace_payload = {
            "query": query,
            "rewritten_query": ans.trace.rewritten_query,
            "reference_answer": case.reference_answer,
            "answer_text": ans.answer_text,
            "is_fallback_rejected": ans.is_fallback_rejected,
            "retrieval_mode": retrieval_mode.value,
            "dense_count": ans.trace.dense_count,
            "bm25_count": ans.trace.bm25_count,
            "citations": [c.model_dump() for c in ans.citations],
            "reranked_children": [
                {
                    "child_id": c.child_id,
                    "doc_id": c.doc_id,
                    "title": c.title,
                    "version": c.version,
                    "section_path": c.section_path,
                    "page": c.page,
                    "rrf_score": c.rrf_score,
                    "rerank_score": c.rerank_score,
                    "content_snippet": c.content[:300],
                }
                for c in ans.trace.reranked_children
            ],
            "parent_contexts": [
                {
                    "parent_id": p.parent_id,
                    "doc_id": p.doc_id,
                    "title": p.title,
                    "version": p.version,
                    "section_path": p.section_path,
                    "page_start": p.page_start,
                    "page_end": p.page_end,
                    "top_score": p.top_score,
                    "content_snippet": p.content[:500],
                }
                for p in ans.trace.parent_contexts
            ],
            "missing_expected_titles": ret_outcome.missing_expected_titles,
            "forbidden_hits": ret_outcome.forbidden_hits,
            "latency": {
                **ans.trace.latency.model_dump(),
                "generation_ms": round(ans.generation_ms, 1),
            },
        }

        result = CaseEvalResult(
            case_id=case.id,
            category=case.category,
            tags=case.tags,
            passed=passed,
            first_hit_rank=ret_outcome.first_hit_rank,
            all_expected_covered=ret_outcome.all_expected_covered,
            rule_result=rule_result,
            judge_result=judge_result,
            root_cause=root_cause,
            total_ms=total_ms,
            trace_payload=trace_payload,
        )
        return passed, result

    async def _run_e2e_case(
        self,
        case: EvalCase,
        top_k: int,
        retrieval_mode: RetrievalMode,
        high_risk_k: int,
        check_paraphrases: bool,
        enable_judge: bool,
    ) -> CaseEvalResult:
        base_passed, base_result = await self._run_single_e2e_attempt(
            case=case,
            top_k=top_k,
            retrieval_mode=retrieval_mode,
            enable_judge=enable_judge,
        )

        # 1. 高危题 pass^k 稳定性校验（连续 k 次全通过）
        if high_risk_k > 1 and "high_risk" in case.tags:
            all_k_passed = base_passed
            for _ in range(high_risk_k - 1):
                ok, _ = await self._run_single_e2e_attempt(
                    case=case,
                    top_k=top_k,
                    retrieval_mode=retrieval_mode,
                    enable_judge=enable_judge,
                )
                if not ok:
                    all_k_passed = False
            base_result.pass_pow_k = all_k_passed

        # 2. 同义改写鲁棒性校验
        if check_paraphrases and case.paraphrases:
            consistent = base_passed
            for para in case.paraphrases:
                ok, _ = await self._run_single_e2e_attempt(
                    case=case,
                    top_k=top_k,
                    retrieval_mode=retrieval_mode,
                    query_override=para,
                    enable_judge=enable_judge,
                )
                if not ok:
                    consistent = False
            base_result.paraphrase_consistent = consistent

        return base_result

    async def run(
        self,
        cases: Sequence[EvalCase],
        mode: Literal["retrieval", "e2e"] = "retrieval",
        top_k: Optional[int] = None,
        retrieval_mode: RetrievalMode = RetrievalMode.HYBRID,
        high_risk_k: int = 1,
        check_paraphrases: bool = False,
        enable_judge: bool = True,
        max_concurrency: Optional[int] = None,
    ) -> List[CaseEvalResult]:
        """并发执行整套评测集，保持返回结果与输入用例顺序一致"""
        k = top_k or self.cfg.EVAL_TOP_K
        concurrency = max(1, max_concurrency or self.cfg.EVAL_MAX_CONCURRENCY)
        sem = asyncio.Semaphore(concurrency)

        async def _worker(case: EvalCase) -> CaseEvalResult:
            async with sem:
                last_exc: Optional[Exception] = None
                for attempt in range(3):
                    try:
                        if mode == "retrieval":
                            return await self._run_retrieval_case(
                                case=case,
                                top_k=k,
                                retrieval_mode=retrieval_mode,
                            )
                        return await self._run_e2e_case(
                            case=case,
                            top_k=k,
                            retrieval_mode=retrieval_mode,
                            high_risk_k=high_risk_k,
                            check_paraphrases=check_paraphrases,
                            enable_judge=enable_judge,
                        )
                    except Exception as exc:
                        last_exc = exc
                        if attempt < 2:
                            await asyncio.sleep(1.5 * (attempt + 1))
                assert last_exc is not None
                raise last_exc

        tasks = [asyncio.create_task(_worker(c)) for c in cases]
        return list(await asyncio.gather(*tasks))
