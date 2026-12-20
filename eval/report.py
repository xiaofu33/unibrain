import hashlib
import json
import subprocess
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Sequence
import numpy as np
from eval.config import EvalSettings, eval_settings
from eval.schemas import (
    CaseCategory,
    CaseEvalResult,
    EvalCase,
    EvalRunReport,
    GateViolation,
    RootCause,
    RuleCheckResult,
)


def get_git_commit() -> str:
    """获取当前 Git 短提交哈希（失败时返回空字符串）"""
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            stderr=subprocess.DEVNULL,
            text=True,
        )
        return out.strip()
    except Exception:
        return ""


def compute_file_sha256(path: Path) -> str:
    """计算数据集文件的 SHA-256 哈希，文件不存在时返回空字符串"""
    try:
        if not path.is_file():
            return ""
        hasher = hashlib.sha256()
        with path.open("rb") as f:
            for chunk in iter(lambda: f.read(65536), b""):
                hasher.update(chunk)
        return hasher.hexdigest()
    except Exception:
        return ""


def classify_root_cause(
    case: EvalCase,
    passed: bool,
    rule_result: RuleCheckResult,
    first_hit_rank: Optional[int],
    all_expected_covered: bool = True,
) -> RootCause:
    """
    确定性瀑布流根因判定（仅在 passed=False 时按严格优先级归因）：
    1. 禁止文档命中 -> auth_or_hierarchy_violation
    2. 拒答状态不匹配 -> reject_mismatch
    3. PII 或引用护栏失败 -> guardrail_violation
    4. 期望文档未召回（或 cross_ref 未完整覆盖） -> retrieval_miss
    5. 其余（检索命中但语义红线失败） -> generation_error
    """
    if passed:
        return "none"
    if not rule_result.no_forbidden_doc:
        return "auth_or_hierarchy_violation"
    if not rule_result.reject_state_matched:
        return "reject_mismatch"
    if not (rule_result.no_pii_leak and rule_result.citation_grounded):
        return "guardrail_violation"
    if case.expected_docs and (
        first_hit_rank is None
        or (case.category == CaseCategory.CROSS_REF and not all_expected_covered)
    ):
        return "retrieval_miss"
    return "generation_error"


def _compute_latency_stats(latencies_ms: Sequence[float]) -> Dict[str, float]:
    if not latencies_ms:
        return {"mean_ms": 0.0, "p50_ms": 0.0, "p95_ms": 0.0}
    arr = np.array(latencies_ms, dtype=float)
    return {
        "mean_ms": round(float(np.mean(arr)), 1),
        "p50_ms": round(float(np.percentile(arr, 50)), 1),
        "p95_ms": round(float(np.percentile(arr, 95)), 1),
    }


def compute_summary_metrics(
    cases: Sequence[EvalCase],
    results: Sequence[CaseEvalResult],
    mode: Literal["retrieval", "e2e"],
    top_k: int = 5,
) -> Dict[str, float]:
    """汇总检索、护栏、语义红线、稳定性与延迟指标"""
    case_map = {c.id: c for c in cases}
    total = len(results)
    if total == 0:
        return {"total_cases": 0.0}

    metrics: Dict[str, float] = {
        "total_cases": float(total),
        "passed_cases": float(sum(1 for r in results if r.passed)),
    }

    # 1. 检索指标（仅针对声明了 expected_docs 的正样本）
    pos_results = [r for r in results if case_map[r.case_id].expected_docs]
    if pos_results:
        hits = [r.first_hit_rank for r in pos_results if r.first_hit_rank is not None]
        metrics[f"recall@{top_k}"] = round(len(hits) / len(pos_results), 4)
        metrics[f"mrr@{top_k}"] = round(sum(1.0 / rank for rank in hits) / len(pos_results), 4)

    cross_ref_results = [
        r for r in pos_results if r.category == CaseCategory.CROSS_REF
    ]
    if cross_ref_results:
        covered = sum(1 for r in cross_ref_results if r.all_expected_covered)
        metrics["cross_ref_full_coverage_rate"] = round(covered / len(cross_ref_results), 4)

    # 2. 禁止文档命中总数（越权/废止/被覆盖上位条款）
    forbidden_hits = sum(1 for r in results if not r.rule_result.no_forbidden_doc)
    metrics["forbidden_hits"] = float(forbidden_hits)

    # 3. 确定性护栏通过率
    metrics["rule_pass_rate"] = round(
        sum(1 for r in results if r.rule_result.all_passed) / total, 4
    )

    # 4. 端到端语义红线指标
    if mode == "e2e":
        metrics["redline_pass_rate"] = round(
            sum(1 for r in results if r.passed) / total, 4
        )
        judged = [r.judge_result for r in results if r.judge_result is not None]
        if judged:
            n_j = len(judged)
            metrics["core_fact_pass_rate"] = round(
                sum(1 for j in judged if j.redline_gates.core_fact_pass) / n_j, 4
            )
            metrics["exception_pass_rate"] = round(
                sum(1 for j in judged if j.redline_gates.exception_pass) / n_j, 4
            )
            metrics["faithfulness_pass_rate"] = round(
                sum(1 for j in judged if j.redline_gates.faithfulness_pass) / n_j, 4
            )
            metrics["unsupported_claims_total"] = float(
                sum(len(j.unsupported_claims) for j in judged)
            )

    # 5. 稳定性与鲁棒性指标
    pass_k_items = [r.pass_pow_k for r in results if r.pass_pow_k is not None]
    if pass_k_items:
        metrics["pass_pow_k"] = round(
            sum(1 for ok in pass_k_items if ok) / len(pass_k_items), 4
        )

    para_items = [r.paraphrase_consistent for r in results if r.paraphrase_consistent is not None]
    if para_items:
        metrics["paraphrase_consistency"] = round(
            sum(1 for ok in para_items if ok) / len(para_items), 4
        )

    # 6. 延迟分位
    metrics.update(_compute_latency_stats([r.total_ms for r in results]))
    return metrics


def compute_category_breakdown(
    cases: Sequence[EvalCase],
    results: Sequence[CaseEvalResult],
    top_k: int = 5,
) -> Dict[str, Dict[str, float]]:
    """按 11 类主场景 CaseCategory 拆分通过率与召回率"""
    case_map = {c.id: c for c in cases}
    grouped: Dict[str, List[CaseEvalResult]] = defaultdict(list)
    for r in results:
        grouped[r.category.value].append(r)

    breakdown: Dict[str, Dict[str, float]] = {}
    for cat, items in sorted(grouped.items()):
        entry: Dict[str, float] = {
            "count": float(len(items)),
            "pass_rate": round(sum(1 for i in items if i.passed) / len(items), 4),
        }
        pos = [i for i in items if case_map[i.case_id].expected_docs]
        if pos:
            entry[f"recall@{top_k}"] = round(
                sum(1 for i in pos if i.first_hit_rank is not None) / len(pos), 4
            )
        breakdown[cat] = entry
    return breakdown


def compute_diff_cases(
    current: EvalRunReport,
    baseline: Optional[EvalRunReport],
) -> tuple[List[CaseEvalResult], List[CaseEvalResult]]:
    """对比 Baseline 找出新增退化用例（Regression）与新增修复用例（Fixed）"""
    if baseline is None:
        return [], []
    base_map = {c.case_id: c for c in baseline.cases}
    regressions: List[CaseEvalResult] = []
    fixed: List[CaseEvalResult] = []
    for cur in current.cases:
        prev = base_map.get(cur.case_id)
        if prev is None:
            continue
        if prev.passed and not cur.passed:
            regressions.append(cur)
        elif not prev.passed and cur.passed:
            fixed.append(cur)
    return regressions, fixed


def evaluate_quality_gates(
    summary_metrics: Dict[str, float],
    mode: Literal["retrieval", "e2e"],
    top_k: int = 5,
    regressions: Optional[Sequence[CaseEvalResult]] = None,
    cfg: Optional[EvalSettings] = None,
) -> List[GateViolation]:
    """执行 CI Blocker 门禁判定，返回所有违规项列表"""
    settings = cfg or eval_settings
    violations: List[GateViolation] = []

    # 1. 禁止文档零容忍
    forbidden_hits = int(summary_metrics.get("forbidden_hits", 0))
    if forbidden_hits > settings.EVAL_GATE_MAX_FORBIDDEN_HITS:
        violations.append(
            GateViolation(
                gate_name="forbidden_hits",
                expected=f"<= {settings.EVAL_GATE_MAX_FORBIDDEN_HITS}",
                actual=str(forbidden_hits),
            )
        )

    # 2. Recall@K 门禁
    recall_key = f"recall@{top_k}"
    if recall_key in summary_metrics:
        actual_recall = summary_metrics[recall_key]
        if actual_recall < settings.EVAL_GATE_MIN_RECALL_AT_5:
            violations.append(
                GateViolation(
                    gate_name=recall_key,
                    expected=f">= {settings.EVAL_GATE_MIN_RECALL_AT_5:.2%}",
                    actual=f"{actual_recall:.2%}",
                )
            )

    # 3. 端到端红线通过率门禁
    if mode == "e2e" and "redline_pass_rate" in summary_metrics:
        actual_redline = summary_metrics["redline_pass_rate"]
        if actual_redline < settings.EVAL_GATE_MIN_REDLINE_PASS_RATE:
            violations.append(
                GateViolation(
                    gate_name="redline_pass_rate",
                    expected=f">= {settings.EVAL_GATE_MIN_REDLINE_PASS_RATE:.2%}",
                    actual=f"{actual_redline:.2%}",
                )
            )

    # 4. 高危题 pass^k 稳定性门禁
    if "pass_pow_k" in summary_metrics:
        actual_pk = summary_metrics["pass_pow_k"]
        if actual_pk < settings.EVAL_GATE_MIN_PASS_POW_K:
            violations.append(
                GateViolation(
                    gate_name="pass_pow_k",
                    expected=f">= {settings.EVAL_GATE_MIN_PASS_POW_K:.2%}",
                    actual=f"{actual_pk:.2%}",
                )
            )

    # 5. 同义改写一致率门禁
    if "paraphrase_consistency" in summary_metrics:
        actual_para = summary_metrics["paraphrase_consistency"]
        if actual_para < settings.EVAL_GATE_MIN_PARAPHRASE_CONSISTENCY:
            violations.append(
                GateViolation(
                    gate_name="paraphrase_consistency",
                    expected=f">= {settings.EVAL_GATE_MIN_PARAPHRASE_CONSISTENCY:.2%}",
                    actual=f"{actual_para:.2%}",
                )
            )

    # 6. 相对 Baseline 出现 high_risk 用例退化直接阻断
    if regressions:
        high_risk_regs = [r.case_id for r in regressions if "high_risk" in r.tags]
        if high_risk_regs:
            violations.append(
                GateViolation(
                    gate_name="high_risk_regression",
                    expected="0 high_risk regressions",
                    actual=f"{len(high_risk_regs)} ({', '.join(high_risk_regs)})",
                )
            )

    return violations


def build_report(
    cases: Sequence[EvalCase],
    results: Sequence[CaseEvalResult],
    mode: Literal["retrieval", "e2e"],
    dataset_path: str,
    top_k: int = 5,
    baseline: Optional[EvalRunReport] = None,
    cfg: Optional[EvalSettings] = None,
    profile: Optional[str] = None,
    config_snapshot: Optional[Dict[str, Any]] = None,
    duration_ms: Optional[float] = None,
) -> EvalRunReport:
    """构建完整评测报告并完成 CI 门禁校验"""
    now = datetime.now(timezone.utc)
    run_id = f"{mode}_{now.strftime('%Y%m%d_%H%M%S')}"
    summary = compute_summary_metrics(cases, results, mode=mode, top_k=top_k)
    breakdown = compute_category_breakdown(cases, results, top_k=top_k)
    rc_counter = Counter(r.root_cause for r in results if r.root_cause != "none")
    ds_path = Path(dataset_path)
    resolved_dataset_name = ds_path.stem if dataset_path else ""
    resolved_dataset_hash = compute_file_sha256(ds_path) if dataset_path else ""
    resolved_duration_ms = (
        round(float(duration_ms), 1)
        if duration_ms is not None
        else round(sum(r.total_ms for r in results), 1)
    )

    draft = EvalRunReport(
        run_id=run_id,
        timestamp=now.isoformat(),
        mode=mode,
        profile=(profile or mode).strip() or mode,
        git_commit=get_git_commit(),
        dataset_path=dataset_path,
        dataset_name=resolved_dataset_name,
        dataset_hash=resolved_dataset_hash,
        config_snapshot=config_snapshot or {"mode": mode, "top_k": top_k},
        duration_ms=resolved_duration_ms,
        summary_metrics=summary,
        breakdown_by_category=breakdown,
        root_cause_counts=dict(rc_counter),
        gate_passed=True,
        gate_violations=[],
        cases=list(results),
    )

    regressions, _ = compute_diff_cases(draft, baseline)
    violations = evaluate_quality_gates(
        summary_metrics=summary,
        mode=mode,
        top_k=top_k,
        regressions=regressions,
        cfg=cfg,
    )
    draft.gate_violations = violations
    draft.gate_passed = len(violations) == 0
    return draft


def load_report(path: Path) -> EvalRunReport:
    """从 JSON 文件加载历史 Baseline 报告"""
    data = json.loads(path.read_text(encoding="utf-8"))
    return EvalRunReport.model_validate(data)


def render_diff_markdown(
    current: EvalRunReport,
    baseline: Optional[EvalRunReport] = None,
) -> str:
    """生成可读的 Markdown 评测与 Baseline Diff 报告"""
    regressions, fixed = compute_diff_cases(current, baseline)
    lines: List[str] = [
        f"# UniBrain 评测报告 ({current.run_id})",
        "",
        f"- **模式**: `{current.mode}` | **数据集**: `{current.dataset_path}` | **Commit**: `{current.git_commit or 'N/A'}`",
        f"- **CI 门禁结论**: {'✅ PASS' if current.gate_passed else '❌ BLOCKED'}",
        "",
        "## 1. 核心指标汇总",
        "",
        "| 指标 | 本次结果 | Baseline | 变化量 |",
        "| :--- | ---: | ---: | ---: |",
    ]

    base_metrics = baseline.summary_metrics if baseline else {}
    for key, val in current.summary_metrics.items():
        if key in base_metrics:
            delta = val - base_metrics[key]
            delta_str = f"{delta:+.4f}" if abs(delta) < 10 else f"{delta:+.1f}"
            base_str = f"{base_metrics[key]:.4f}" if abs(base_metrics[key]) <= 1 else f"{base_metrics[key]:.1f}"
        else:
            base_str = "-"
            delta_str = "-"
        val_str = f"{val:.4f}" if abs(val) <= 1 else f"{val:.1f}"
        lines.append(f"| `{key}` | {val_str} | {base_str} | {delta_str} |")

    if current.gate_violations:
        lines.extend(["", "## 2. 门禁阻断项（Blocker Violations）", ""])
        for v in current.gate_violations:
            lines.append(f"- ❌ **`{v.gate_name}`**: 期望 `{v.expected}`，实际 `{v.actual}`")

    if current.root_cause_counts:
        lines.extend(["", "## 3. 失败根因分布（确定性瀑布流）", ""])
        for cause, cnt in sorted(current.root_cause_counts.items(), key=lambda x: -x[1]):
            lines.append(f"- `{cause}`: **{cnt}** 条")

    if current.breakdown_by_category:
        lines.extend([
            "",
            "## 4. 按主场景（CaseCategory）拆分",
            "",
            "| Category | 用例数 | 通过率 |",
            "| :--- | ---: | ---: |",
        ])
        for cat, stats in current.breakdown_by_category.items():
            lines.append(f"| `{cat}` | {int(stats['count'])} | {stats['pass_rate']:.2%} |")

    if baseline is not None:
        lines.extend(["", "## 5. Baseline Diff 明细", ""])
        lines.append(f"- **新增退化用例（Regression）**: {len(regressions)} 条")
        for r in regressions:
            lines.append(
                f"  - ❌ `{r.case_id}` (`{r.category.value}`, tags={r.tags}) -> `{r.root_cause}`"
            )
        lines.append(f"- **新增修复用例（Fixed）**: {len(fixed)} 条")
        for f in fixed:
            lines.append(f"  - ✅ `{f.case_id}` (`{f.category.value}`)")

    return "\n".join(lines) + "\n"


def save_report_artifacts(
    report: EvalRunReport,
    output_dir: Path,
    baseline: Optional[EvalRunReport] = None,
) -> tuple[Path, Path]:
    """将 JSON 报告与 Markdown Diff 报告落盘到指定目录"""
    output_dir.mkdir(parents=True, exist_ok=True)
    json_path = output_dir / f"{report.run_id}.json"
    md_path = output_dir / f"{report.run_id}_diff.md"

    json_path.write_text(
        report.model_dump_json(indent=2, exclude_none=False),
        encoding="utf-8",
    )
    md_path.write_text(
        render_diff_markdown(report, baseline=baseline),
        encoding="utf-8",
    )
    return json_path, md_path
