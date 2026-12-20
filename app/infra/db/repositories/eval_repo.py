import datetime
import json
from pathlib import Path
from typing import Any, Callable, Dict, List, Literal, Optional, Sequence, Tuple
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from app.infra.db.models import EvalBadCase, EvalCaseResult, EvalRun
from app.infra.db.session import AsyncSessionLocal
from eval.report import compute_file_sha256
from eval.schemas import CaseCategory, CaseEvalResult, DocSpec, EvalCase, EvalRunReport

# Bad Case 合法状态机定义
VALID_BAD_CASE_STATUSES = ("pending", "triaged", "promoted", "ignored")
ALLOWED_STATUS_TRANSITIONS: Dict[str, set[str]] = {
    "pending": {"pending", "triaged", "promoted", "ignored"},
    "triaged": {"triaged", "pending", "promoted", "ignored"},
    "promoted": {"promoted", "triaged"},
    "ignored": {"ignored", "triaged", "pending"},
}

# Diff 状态归类及默认排序权重（数值越小越靠前：优先暴露 regressed 与 failed）
DiffStatus = Literal["regressed", "fixed", "unchanged", "added", "removed"]

# 常见中文/英文 Bad Case 归因到 CaseCategory 的启发式映射
_REASON_TO_CATEGORY: Dict[str, CaseCategory] = {
    "检索遗漏": CaseCategory.FACTUAL,
    "retrieval_miss": CaseCategory.FACTUAL,
    "引用不准": CaseCategory.CROSS_REF,
    "citation_error": CaseCategory.CROSS_REF,
    "回答幻觉": CaseCategory.FALSE_PREMISE,
    "hallucination": CaseCategory.FALSE_PREMISE,
    "制度已过时": CaseCategory.VERSION_CONFLICT,
    "version_conflict": CaseCategory.VERSION_CONFLICT,
    "表述不清": CaseCategory.AMBIGUOUS,
    "ambiguous": CaseCategory.AMBIGUOUS,
    "越权": CaseCategory.SECURITY_AUTH,
    "security_auth": CaseCategory.SECURITY_AUTH,
    "超纲": CaseCategory.OUT_OF_SCOPE,
    "out_of_scope": CaseCategory.OUT_OF_SCOPE,
}


def _parse_iso_datetime(ts: str) -> datetime.datetime:
    """将 ISO8601 时间字符串解析为 naive UTC datetime"""
    if not ts:
        return datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    try:
        dt = datetime.datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            dt = dt.astimezone(datetime.timezone.utc).replace(tzinfo=None)
        return dt
    except Exception:
        return datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)


def _extract_case_scores(case: CaseEvalResult) -> Dict[str, Any]:
    """提取轻量级评分摘要，避免列表与 Diff 接口加载重型 Trace"""
    scores: Dict[str, Any] = {
        "first_hit_rank": case.first_hit_rank,
        "all_expected_covered": case.all_expected_covered,
        "tags": list(case.tags),
        "rule_all_passed": case.rule_result.all_passed,
        "no_forbidden_doc": case.rule_result.no_forbidden_doc,
        "no_pii_leak": case.rule_result.no_pii_leak,
        "citation_grounded": case.rule_result.citation_grounded,
        "reject_state_matched": case.rule_result.reject_state_matched,
        "pass_pow_k": case.pass_pow_k,
        "paraphrase_consistent": case.paraphrase_consistent,
    }
    if case.judge_result is not None:
        gates = case.judge_result.redline_gates
        scores.update(
            {
                "judge_model": case.judge_result.judge_model,
                "judge_all_passed": gates.all_passed,
                "core_fact_pass": gates.core_fact_pass,
                "exception_pass": gates.exception_pass,
                "faithfulness_pass": gates.faithfulness_pass,
                "unsupported_claims_count": len(case.judge_result.unsupported_claims),
            }
        )
    return scores


def _extract_case_trace(case: CaseEvalResult) -> Dict[str, Any]:
    """组装完整 Trace 负载（包含检索/重排/生成及规则、Judge 判定明细）"""
    trace: Dict[str, Any] = dict(case.trace_payload or {})
    trace["rule_result"] = case.rule_result.model_dump()
    trace["judge_result"] = case.judge_result.model_dump() if case.judge_result else None
    trace["tags"] = list(case.tags)
    trace["first_hit_rank"] = case.first_hit_rank
    trace["all_expected_covered"] = case.all_expected_covered
    trace["root_cause"] = case.root_cause
    return trace


def _resolve_dataset_hash(
    report: EvalRunReport,
    dataset_search_dirs: Optional[Sequence[Path]] = None,
) -> str:
    """优先使用报告内 dataset_hash，缺失时尝试从本地路径回算 SHA-256"""
    if report.dataset_hash:
        return report.dataset_hash
    if not report.dataset_path:
        return ""

    candidates: List[Path] = [Path(report.dataset_path)]
    ds_filename = Path(report.dataset_path).name
    for d in dataset_search_dirs or []:
        candidates.append(d / ds_filename)
        candidates.append(d / report.dataset_path)

    for candidate in candidates:
        h = compute_file_sha256(candidate)
        if h:
            return h
    return ""


def _diff_sort_key(item: Dict[str, Any]) -> Tuple[int, int, str]:
    """默认排序：regressed > 仍失败(unchanged/added failed) > fixed > added passed > removed > unchanged passed"""
    status = item["diff_status"]
    target_passed = item.get("target_passed")
    is_high_risk = bool(item.get("is_high_risk"))

    if status == "regressed":
        group = 0
    elif status in ("unchanged", "added") and target_passed is False:
        group = 1
    elif status == "fixed":
        group = 2
    elif status == "added":
        group = 3
    elif status == "removed":
        group = 4
    else:
        group = 5

    risk_rank = 0 if is_high_risk else 1
    return (group, risk_rank, item["case_id"])


def build_jsonl_from_bad_case(bad_case: EvalBadCase) -> Tuple[str, Dict[str, Any]]:
    """
    将 EvalBadCase 转换为严格符合 golden_v1.jsonl（EvalCase 12 字段）的标准单行 JSONL。
    返回 (jsonl_line, case_dict)。
    """
    trace = bad_case.trace_snapshot or {}
    raw_reason = (bad_case.reason_category or "").strip()
    category = _REASON_TO_CATEGORY.get(raw_reason, CaseCategory.FACTUAL)

    # 尝试从 trace_snapshot 提取期望文档线索
    expected_docs: List[DocSpec] = []
    seen_titles: set[str] = set()
    for cite in trace.get("citations") or []:
        if isinstance(cite, dict) and cite.get("title"):
            title = str(cite["title"]).strip()
            if title and title not in seen_titles:
                seen_titles.add(title)
                expected_docs.append(
                    DocSpec(
                        title=title,
                        version=str(cite["version"]) if cite.get("version") else None,
                        keywords=[],
                    )
                )

    case_id = (bad_case.promoted_case_id or "").strip() or f"badcase_{bad_case.id:04d}"
    tags: List[str] = ["badcase_promoted"]
    if bad_case.source:
        tags.append(bad_case.source)
    if raw_reason and raw_reason not in ("other", ""):
        tags.append(raw_reason)

    org_ids = trace.get("org_ids")
    if not isinstance(org_ids, list) or not org_ids:
        org_ids = ["default"]

    eval_case = EvalCase(
        id=case_id,
        category=category,
        query=bad_case.query.strip(),
        history=trace.get("history") if isinstance(trace.get("history"), list) else [],
        paraphrases=[],
        org_ids=[str(o) for o in org_ids],
        expected_docs=expected_docs,
        forbidden_docs=[],
        reference_answer=(bad_case.expected_notes or "").strip(),
        required_exceptions=[],
        expect_reject=(category == CaseCategory.OUT_OF_SCOPE),
        tags=tags,
    )
    case_dict = eval_case.model_dump(mode="json")
    jsonl_line = json.dumps(case_dict, ensure_ascii=False, separators=(", ", ": "))
    return jsonl_line, case_dict


class EvalRepository:
    """评测跑批、逐题 Diff 与 Bad Case 闭环仓储"""

    def __init__(self, session_factory: Callable[[], AsyncSession] = AsyncSessionLocal):
        self._session_factory = session_factory

    # ------------------------------------------------------------------
    # 1. EvalRun & EvalCaseResult 单事务幂等入库
    # ------------------------------------------------------------------
    async def upsert_eval_run(
        self,
        report: EvalRunReport,
        *,
        profile: Optional[str] = None,
        dataset_name: Optional[str] = None,
        dataset_hash: Optional[str] = None,
        config_snapshot: Optional[Dict[str, Any]] = None,
        duration_ms: Optional[float] = None,
        dataset_search_dirs: Optional[Sequence[Path]] = None,
    ) -> EvalRun:
        """在单个事务内幂等写入 EvalRun 及其全部 EvalCaseResult"""
        resolved_profile = (profile or report.profile or report.mode or "e2e").strip()
        resolved_dataset_name = (
            dataset_name
            or report.dataset_name
            or (Path(report.dataset_path).stem if report.dataset_path else "unknown")
        ).strip()
        resolved_dataset_hash = (
            dataset_hash
            if dataset_hash is not None
            else _resolve_dataset_hash(report, dataset_search_dirs=dataset_search_dirs)
        )
        resolved_config = dict(report.config_snapshot or {})
        if config_snapshot:
            resolved_config.update(config_snapshot)
        if "mode" not in resolved_config:
            resolved_config["mode"] = report.mode

        total_cases = len(report.cases) or int(report.summary_metrics.get("total_cases", 0))
        passed_cases = (
            sum(1 for c in report.cases if c.passed)
            if report.cases
            else int(report.summary_metrics.get("passed_cases", 0))
        )
        high_risk_failed_count = sum(
            1 for c in report.cases if ("high_risk" in c.tags and not c.passed)
        )
        resolved_duration_ms = (
            round(float(duration_ms), 1)
            if duration_ms is not None
            else (
                round(float(report.duration_ms), 1)
                if report.duration_ms
                else round(sum(c.total_ms for c in report.cases), 1)
            )
        )
        created_at = _parse_iso_datetime(report.timestamp)

        async with self._session_factory() as session:
            async with session.begin():
                existing_run = (
                    await session.execute(
                        select(EvalRun).where(EvalRun.run_id == report.run_id)
                    )
                ).scalar_one_or_none()

                if existing_run is None:
                    run_row = EvalRun(
                        run_id=report.run_id,
                        profile=resolved_profile,
                        dataset_name=resolved_dataset_name,
                        dataset_path=report.dataset_path,
                        dataset_hash=resolved_dataset_hash,
                        git_commit=report.git_commit or "",
                        config_snapshot=resolved_config,
                        metrics_summary=dict(report.summary_metrics),
                        breakdown_by_category=dict(report.breakdown_by_category),
                        root_cause_counts=dict(report.root_cause_counts),
                        gate_violations=[v.model_dump() for v in report.gate_violations],
                        gate_passed=bool(report.gate_passed),
                        total_cases=total_cases,
                        passed_cases=passed_cases,
                        high_risk_failed_count=high_risk_failed_count,
                        duration_ms=resolved_duration_ms,
                        created_at=created_at,
                    )
                    session.add(run_row)
                    await session.flush()
                else:
                    run_row = existing_run
                    run_row.profile = resolved_profile
                    run_row.dataset_name = resolved_dataset_name
                    run_row.dataset_path = report.dataset_path
                    run_row.dataset_hash = resolved_dataset_hash
                    run_row.git_commit = report.git_commit or ""
                    run_row.config_snapshot = resolved_config
                    run_row.metrics_summary = dict(report.summary_metrics)
                    run_row.breakdown_by_category = dict(report.breakdown_by_category)
                    run_row.root_cause_counts = dict(report.root_cause_counts)
                    run_row.gate_violations = [v.model_dump() for v in report.gate_violations]
                    run_row.gate_passed = bool(report.gate_passed)
                    run_row.total_cases = total_cases
                    run_row.passed_cases = passed_cases
                    run_row.high_risk_failed_count = high_risk_failed_count
                    run_row.duration_ms = resolved_duration_ms
                    run_row.created_at = created_at

                # 查出已有 case，按 (run_id, case_id) 幂等更新，并清理多余旧记录
                existing_cases_result = await session.execute(
                    select(EvalCaseResult).where(EvalCaseResult.run_id == report.run_id)
                )
                existing_case_map = {
                    row.case_id: row for row in existing_cases_result.scalars().all()
                }
                incoming_ids = {c.case_id for c in report.cases}
                stale_ids = [cid for cid in existing_case_map if cid not in incoming_ids]
                if stale_ids:
                    await session.execute(
                        delete(EvalCaseResult).where(
                            EvalCaseResult.run_id == report.run_id,
                            EvalCaseResult.case_id.in_(stale_ids),
                        )
                    )

                for c in report.cases:
                    is_high_risk = "high_risk" in c.tags
                    scores = _extract_case_scores(c)
                    trace_payload = _extract_case_trace(c)
                    existing_case = existing_case_map.get(c.case_id)

                    if existing_case is None:
                        session.add(
                            EvalCaseResult(
                                run_id=report.run_id,
                                case_id=c.case_id,
                                category=c.category.value,
                                is_high_risk=is_high_risk,
                                passed=bool(c.passed),
                                failure_stage=c.root_cause,
                                latency_ms=round(float(c.total_ms), 1),
                                scores=scores,
                                trace_payload=trace_payload,
                                created_at=created_at,
                            )
                        )
                    else:
                        existing_case.category = c.category.value
                        existing_case.is_high_risk = is_high_risk
                        existing_case.passed = bool(c.passed)
                        existing_case.failure_stage = c.root_cause
                        existing_case.latency_ms = round(float(c.total_ms), 1)
                        existing_case.scores = scores
                        existing_case.trace_payload = trace_payload

            return run_row

    # ------------------------------------------------------------------
    # 2. 实验大盘与 Diff 对比查询
    # ------------------------------------------------------------------
    async def list_runs(
        self,
        *,
        dataset_name: Optional[str] = None,
        profile: Optional[str] = None,
        gate_passed: Optional[bool] = None,
        limit: int = 20,
        offset: int = 0,
    ) -> Tuple[List[EvalRun], int]:
        """按条件筛选并分页返回历史评测跑批列表"""
        async with self._session_factory() as session:
            conditions = []
            if dataset_name:
                conditions.append(EvalRun.dataset_name == dataset_name)
            if profile:
                conditions.append(EvalRun.profile == profile)
            if gate_passed is not None:
                conditions.append(EvalRun.gate_passed == gate_passed)

            count_stmt = select(func.count(EvalRun.id))
            list_stmt = select(EvalRun).order_by(EvalRun.created_at.desc(), EvalRun.id.desc())
            if conditions:
                count_stmt = count_stmt.where(*conditions)
                list_stmt = list_stmt.where(*conditions)

            total = int((await session.execute(count_stmt)).scalar() or 0)
            rows = list(
                (await session.execute(list_stmt.limit(limit).offset(offset))).scalars().all()
            )
            return rows, total

    async def get_run_by_id(self, run_id: str) -> Optional[EvalRun]:
        async with self._session_factory() as session:
            return (
                await session.execute(select(EvalRun).where(EvalRun.run_id == run_id))
            ).scalar_one_or_none()

    async def get_case_detail(self, run_id: str, case_id: str) -> Optional[EvalCaseResult]:
        """按需返回指定用例的完整 scores 与 trace_payload"""
        async with self._session_factory() as session:
            return (
                await session.execute(
                    select(EvalCaseResult).where(
                        EvalCaseResult.run_id == run_id,
                        EvalCaseResult.case_id == case_id,
                    )
                )
            ).scalar_one_or_none()

    async def diff_runs(
        self,
        base_run_id: str,
        target_run_id: str,
        *,
        only_changed: bool = False,
        diff_status: Optional[str] = None,
    ) -> Dict[str, Any]:
        """对比两次跑批的元信息、核心指标 Delta 与逐题 5 态 Diff 明细"""
        async with self._session_factory() as session:
            base_run = (
                await session.execute(select(EvalRun).where(EvalRun.run_id == base_run_id))
            ).scalar_one_or_none()
            if base_run is None:
                raise LookupError(f"基准跑批不存在: {base_run_id}")

            target_run = (
                await session.execute(select(EvalRun).where(EvalRun.run_id == target_run_id))
            ).scalar_one_or_none()
            if target_run is None:
                raise LookupError(f"目标跑批不存在: {target_run_id}")

            # 仅拉取列表与 Diff 所需轻量列，避免加载重型 trace_payload
            case_cols = (
                EvalCaseResult.case_id,
                EvalCaseResult.category,
                EvalCaseResult.is_high_risk,
                EvalCaseResult.passed,
                EvalCaseResult.failure_stage,
                EvalCaseResult.latency_ms,
                EvalCaseResult.scores,
            )
            base_rows = (
                await session.execute(
                    select(*case_cols).where(EvalCaseResult.run_id == base_run_id)
                )
            ).mappings().all()
            target_rows = (
                await session.execute(
                    select(*case_cols).where(EvalCaseResult.run_id == target_run_id)
                )
            ).mappings().all()

        base_map = {r["case_id"]: r for r in base_rows}
        target_map = {r["case_id"]: r for r in target_rows}
        all_case_ids = sorted(set(base_map.keys()) | set(target_map.keys()))

        # 1. 数据集哈希一致性提示
        base_hash = base_run.dataset_hash or ""
        target_hash = target_run.dataset_hash or ""
        if base_hash and target_hash:
            dataset_hash_matched = base_hash == target_hash
            dataset_hash_warning = (
                None
                if dataset_hash_matched
                else "两次跑批的 dataset_hash 不一致，数据集版本可能已变更，请谨慎解读指标变化。"
            )
        else:
            dataset_hash_matched = (
                bool(base_run.dataset_name)
                and base_run.dataset_name == target_run.dataset_name
            )
            dataset_hash_warning = (
                "至少一次跑批缺少 dataset_hash（历史导入报告），无法严格校验数据集文件内容一致性。"
            )

        # 2. 核心指标 Delta
        base_metrics = dict(base_run.metrics_summary or {})
        target_metrics = dict(target_run.metrics_summary or {})
        metrics_delta: Dict[str, Dict[str, Optional[float]]] = {}
        for key in sorted(set(base_metrics.keys()) | set(target_metrics.keys())):
            b_val = base_metrics.get(key)
            t_val = target_metrics.get(key)
            if isinstance(b_val, (int, float)) and isinstance(t_val, (int, float)):
                delta = round(float(t_val) - float(b_val), 4)
            else:
                delta = None
            metrics_delta[key] = {
                "base": float(b_val) if isinstance(b_val, (int, float)) else None,
                "target": float(t_val) if isinstance(t_val, (int, float)) else None,
                "delta": delta,
            }

        # 3. 逐题对齐与 5 态归类
        counts: Dict[str, int] = {
            "regressed": 0,
            "fixed": 0,
            "unchanged": 0,
            "added": 0,
            "removed": 0,
        }
        diff_cases: List[Dict[str, Any]] = []

        for cid in all_case_ids:
            b = base_map.get(cid)
            t = target_map.get(cid)

            if b is None and t is not None:
                status: DiffStatus = "added"
            elif b is not None and t is None:
                status = "removed"
            else:
                assert b is not None and t is not None
                if b["passed"] and not t["passed"]:
                    status = "regressed"
                elif not b["passed"] and t["passed"]:
                    status = "fixed"
                else:
                    status = "unchanged"

            counts[status] += 1

            if only_changed and status == "unchanged":
                continue
            if diff_status and status != diff_status:
                continue

            ref = t or b
            assert ref is not None
            b_lat = float(b["latency_ms"]) if b is not None else None
            t_lat = float(t["latency_ms"]) if t is not None else None
            lat_delta = (
                round(t_lat - b_lat, 1) if (b_lat is not None and t_lat is not None) else None
            )

            diff_cases.append(
                {
                    "case_id": cid,
                    "category": ref["category"],
                    "is_high_risk": bool(
                        (t["is_high_risk"] if t is not None else False)
                        or (b["is_high_risk"] if b is not None else False)
                    ),
                    "diff_status": status,
                    "base_passed": bool(b["passed"]) if b is not None else None,
                    "target_passed": bool(t["passed"]) if t is not None else None,
                    "base_failure_stage": b["failure_stage"] if b is not None else None,
                    "target_failure_stage": t["failure_stage"] if t is not None else None,
                    "base_latency_ms": b_lat,
                    "target_latency_ms": t_lat,
                    "latency_delta_ms": lat_delta,
                    "base_scores": dict(b["scores"] or {}) if b is not None else None,
                    "target_scores": dict(t["scores"] or {}) if t is not None else None,
                }
            )

        diff_cases.sort(key=_diff_sort_key)

        return {
            "base_run": base_run,
            "target_run": target_run,
            "dataset_hash_matched": dataset_hash_matched,
            "dataset_hash_warning": dataset_hash_warning,
            "metrics_delta": metrics_delta,
            "summary": counts,
            "cases": diff_cases,
        }

    # ------------------------------------------------------------------
    # 3. 线上 Bad Case 闭环仓储
    # ------------------------------------------------------------------
    async def create_bad_case(
        self,
        *,
        query: str,
        answer: str = "",
        expected_notes: str = "",
        reason_category: str = "other",
        source: str = "chat_feedback",
        session_id: Optional[str] = None,
        message_id: Optional[str] = None,
        trace_snapshot: Optional[Dict[str, Any]] = None,
    ) -> EvalBadCase:
        async with self._session_factory() as session:
            async with session.begin():
                row = EvalBadCase(
                    query=query.strip(),
                    answer=answer,
                    expected_notes=expected_notes,
                    reason_category=reason_category.strip() or "other",
                    source=source.strip() or "chat_feedback",
                    status="pending",
                    session_id=session_id,
                    message_id=message_id,
                    trace_snapshot=dict(trace_snapshot or {}),
                )
                session.add(row)
                await session.flush()
                await session.refresh(row)
                return row

    async def list_bad_cases(
        self,
        *,
        status: Optional[str] = None,
        reason_category: Optional[str] = None,
        source: Optional[str] = None,
        limit: int = 20,
        offset: int = 0,
    ) -> Tuple[List[Dict[str, Any]], int]:
        """分页列出 Bad Case（列表接口省略重型 trace_snapshot，仅返回 has_trace 标记）"""
        async with self._session_factory() as session:
            conditions = []
            if status:
                conditions.append(EvalBadCase.status == status)
            if reason_category:
                conditions.append(EvalBadCase.reason_category == reason_category)
            if source:
                conditions.append(EvalBadCase.source == source)

            count_stmt = select(func.count(EvalBadCase.id))
            list_stmt = select(EvalBadCase).order_by(
                EvalBadCase.created_at.desc(), EvalBadCase.id.desc()
            )
            if conditions:
                count_stmt = count_stmt.where(*conditions)
                list_stmt = list_stmt.where(*conditions)

            total = int((await session.execute(count_stmt)).scalar() or 0)
            rows = list(
                (await session.execute(list_stmt.limit(limit).offset(offset))).scalars().all()
            )

        items: List[Dict[str, Any]] = []
        for r in rows:
            items.append(
                {
                    "id": r.id,
                    "query": r.query,
                    "answer": r.answer,
                    "expected_notes": r.expected_notes,
                    "reason_category": r.reason_category,
                    "source": r.source,
                    "status": r.status,
                    "session_id": r.session_id,
                    "message_id": r.message_id,
                    "promoted_case_id": r.promoted_case_id,
                    "has_trace": bool(r.trace_snapshot),
                    "created_at": r.created_at.isoformat() if r.created_at else "",
                    "updated_at": r.updated_at.isoformat() if r.updated_at else "",
                }
            )
        return items, total

    async def get_bad_case(self, bad_case_id: int) -> Optional[EvalBadCase]:
        async with self._session_factory() as session:
            return await session.get(EvalBadCase, bad_case_id)

    async def update_bad_case(
        self,
        bad_case_id: int,
        *,
        status: Optional[str] = None,
        expected_notes: Optional[str] = None,
        reason_category: Optional[str] = None,
        promoted_case_id: Optional[str] = None,
    ) -> Optional[EvalBadCase]:
        """更新 Bad Case 状态机、归因备注及 promoted_case_id"""
        async with self._session_factory() as session:
            async with session.begin():
                row = await session.get(EvalBadCase, bad_case_id)
                if row is None:
                    return None

                if status is not None:
                    if status not in VALID_BAD_CASE_STATUSES:
                        raise ValueError(f"非法状态值: {status}")
                    allowed = ALLOWED_STATUS_TRANSITIONS.get(row.status, set())
                    if status not in allowed:
                        raise ValueError(
                            f"不允许的状态流转: {row.status} -> {status}"
                        )
                    row.status = status

                if expected_notes is not None:
                    row.expected_notes = expected_notes
                if reason_category is not None:
                    row.reason_category = reason_category.strip() or "other"
                if promoted_case_id is not None:
                    row.promoted_case_id = promoted_case_id.strip() or None

                row.updated_at = datetime.datetime.now(datetime.timezone.utc).replace(
                    tzinfo=None
                )
                await session.flush()
                await session.refresh(row)
                return row
