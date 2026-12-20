import argparse
import asyncio
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Sequence

# 允许以 `python eval/run_eval.py` 或 `python -m eval.run_eval` 两种方式运行
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.core.logging import get_logger, setup_logging
from app.infra.db.repositories.eval_repo import EvalRepository
from app.infra.db.session import close_db_engine, init_db_tables
from app.infra.search.es_client import close_es_client
from app.schemas.retrieval import RetrievalMode
from eval.config import eval_settings
from eval.report import build_report, load_report, save_report_artifacts
from eval.runner import EvalRunner, load_cases
from eval.schemas import EvalRunReport

logger = get_logger(__name__)


async def persist_report_safely(
    report: EvalRunReport,
    *,
    repo: Optional[EvalRepository] = None,
    ensure_tables: bool = True,
    dataset_search_dirs: Optional[Sequence[Path]] = None,
) -> bool:
    """
    故障隔离的报告持久化：
    数据库异常时仅打印清晰警告，绝不影响本地 JSON 报告落盘与 CLI 退出码。
    """
    try:
        if ensure_tables:
            await init_db_tables()
        target_repo = repo or EvalRepository()
        await target_repo.upsert_eval_run(
            report,
            dataset_search_dirs=dataset_search_dirs,
        )
        return True
    except Exception as exc:
        logger.warning("评测报告入库失败（已降级保留本地报告）: %s", exc)
        print(
            f"[WARN] 评测报告入库 PostgreSQL 失败（本地 JSON 报告已保留，不影响退出码）: {exc}",
            file=sys.stderr,
        )
        return False


async def execute_eval(
    mode: Literal["retrieval", "e2e"],
    dataset_path: Path,
    tags: Optional[Sequence[str]] = None,
    top_k: int = 5,
    retrieval_mode: RetrievalMode = RetrievalMode.HYBRID,
    high_risk_k: int = 1,
    check_paraphrases: bool = False,
    enable_judge: bool = True,
    baseline_path: Optional[Path] = None,
    output_dir: Optional[Path] = None,
    max_concurrency: Optional[int] = None,
    profile: Optional[str] = None,
    persist: Optional[bool] = None,
    eval_repo: Optional[EvalRepository] = None,
    runner: Optional[EvalRunner] = None,
) -> int:
    """执行评测并落盘报告，返回 CI 退出码：0=通过 / 1=门禁阻断 / 2=环境或输入异常"""
    setup_logging()
    should_persist = eval_settings.EVAL_PERSIST_TO_DB if persist is None else persist
    started_at = time.perf_counter()

    try:
        cases = load_cases(dataset_path, tags=tags)
        if not cases:
            print(f"[ERROR] 数据集 {dataset_path} 在过滤条件 tags={tags} 下无有效样本", file=sys.stderr)
            return 2

        baseline = load_report(baseline_path) if baseline_path and baseline_path.exists() else None
        active_runner = runner or EvalRunner()
        results = await active_runner.run(
            cases=cases,
            mode=mode,
            top_k=top_k,
            retrieval_mode=retrieval_mode,
            high_risk_k=high_risk_k,
            check_paraphrases=check_paraphrases,
            enable_judge=enable_judge,
            max_concurrency=max_concurrency,
        )

        elapsed_ms = round((time.perf_counter() - started_at) * 1000.0, 1)
        config_snapshot: Dict[str, Any] = {
            "mode": mode,
            "profile": (profile or mode).strip() or mode,
            "top_k": top_k,
            "retrieval_mode": retrieval_mode.value,
            "high_risk_k": high_risk_k,
            "check_paraphrases": check_paraphrases,
            "enable_judge": enable_judge,
            "tags": list(tags or []),
            "judge_model": eval_settings.effective_judge_model if (mode == "e2e" and enable_judge) else "",
        }

        report = build_report(
            cases=cases,
            results=results,
            mode=mode,
            dataset_path=str(dataset_path),
            top_k=top_k,
            baseline=baseline,
            profile=profile,
            config_snapshot=config_snapshot,
            duration_ms=elapsed_ms,
        )
        out_dir = output_dir or Path(eval_settings.EVAL_REPORTS_DIR)
        json_path, md_path = save_report_artifacts(report, output_dir=out_dir, baseline=baseline)

        persisted_ok: Optional[bool] = None
        if should_persist:
            persisted_ok = await persist_report_safely(
                report,
                repo=eval_repo,
                ensure_tables=eval_repo is None,
            )

        print(json.dumps(report.summary_metrics, ensure_ascii=False, indent=2))
        print(f"\n报告已生成:\n- JSON: {json_path}\n- Diff: {md_path}")
        if should_persist:
            print(f"- DB 持久化: {'已入库' if persisted_ok else '已跳过（见上方 WARN）'}")

        if report.gate_passed:
            print("CI Quality Gate: PASS")
            return 0

        print("CI Quality Gate: BLOCKED", file=sys.stderr)
        for v in report.gate_violations:
            print(f"  - [{v.gate_name}] expected {v.expected}, actual {v.actual}", file=sys.stderr)
        return 1
    except Exception as exc:
        print(f"[FATAL] 评测运行异常: {exc}", file=sys.stderr)
        return 2
    finally:
        await close_es_client()
        await close_db_engine()


async def import_reports(
    paths: Sequence[Path],
    *,
    dataset_dirs: Optional[Sequence[Path]] = None,
    profile_override: Optional[str] = None,
    repo: Optional[EvalRepository] = None,
    ensure_tables: bool = True,
) -> Dict[str, Any]:
    """将本地历史评测报告 JSON（单个文件或目录）幂等导入 PostgreSQL"""
    setup_logging()
    json_files: List[Path] = []
    for p in paths:
        if p.is_file() and p.suffix == ".json":
            json_files.append(p)
        elif p.is_dir():
            json_files.extend(sorted(p.glob("*.json")))

    if not json_files:
        return {"imported": 0, "failed": 0, "run_ids": [], "errors": ["未找到任何 .json 报告文件"]}

    if ensure_tables:
        await init_db_tables()
    target_repo = repo or EvalRepository()
    search_dirs = list(dataset_dirs or [])
    default_ds_dir = Path("eval/datasets")
    if default_ds_dir.is_dir() and default_ds_dir not in search_dirs:
        search_dirs.append(default_ds_dir)

    imported_run_ids: List[str] = []
    errors: List[str] = []

    for jf in json_files:
        try:
            report = load_report(jf)
            row = await target_repo.upsert_eval_run(
                report,
                profile=profile_override or report.profile or report.mode,
                dataset_search_dirs=search_dirs,
            )
            imported_run_ids.append(row.run_id)
            print(
                f"[IMPORTED] {jf.name} -> run_id={row.run_id} "
                f"(dataset={row.dataset_name}, hash={row.dataset_hash[:8] or 'N/A'}, "
                f"cases={row.total_cases}, gate={'PASS' if row.gate_passed else 'BLOCKED'})"
            )
        except Exception as exc:
            err_msg = f"{jf}: {exc}"
            errors.append(err_msg)
            print(f"[WARN] 跳过无效或导入失败的报告 {err_msg}", file=sys.stderr)

    return {
        "imported": len(imported_run_ids),
        "failed": len(errors),
        "run_ids": imported_run_ids,
        "errors": errors,
    }


async def _run_import_cli(
    paths: Sequence[Path],
    dataset_dirs: Optional[Sequence[Path]] = None,
    profile_override: Optional[str] = None,
) -> int:
    try:
        summary = await import_reports(
            paths,
            dataset_dirs=dataset_dirs,
            profile_override=profile_override,
        )
        print(
            f"\n历史评测报告导入完成：成功 {summary['imported']} 份，失败/跳过 {summary['failed']} 份。"
        )
        return 0 if summary["imported"] > 0 and summary["failed"] == 0 else (0 if summary["imported"] > 0 else 2)
    finally:
        await close_db_engine()


def _build_run_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="UniBrain 企业级制度智能问答离线评测入口")
    parser.add_argument(
        "--mode",
        choices=["retrieval", "e2e"],
        default="retrieval",
        help="评测模式：retrieval（零 LLM 成本检索验证）或 e2e（端到端护栏+语义裁判）",
    )
    parser.add_argument(
        "--profile",
        default="",
        help="实验配置档名称（如 baseline / v2_rerank；留空默认等于 --mode）",
    )
    parser.add_argument(
        "--dataset",
        default="eval/datasets/smoke.jsonl",
        help="JSONL 评测集路径",
    )
    parser.add_argument(
        "--tags",
        default="",
        help="逗号分隔的过滤标签，如 smoke,high_risk（留空运行全集）",
    )
    parser.add_argument("--top-k", type=int, default=eval_settings.EVAL_TOP_K, help="Top-K 截断值")
    parser.add_argument(
        "--retrieval-mode",
        choices=[m.value for m in RetrievalMode],
        default=RetrievalMode.HYBRID.value,
        help="底层检索策略",
    )
    parser.add_argument(
        "--high-risk-k",
        type=int,
        default=1,
        help="对含 high_risk 标签用例连续采样 k 次计算 pass^k（默认 1 不重复采样）",
    )
    parser.add_argument(
        "--check-paraphrases",
        action="store_true",
        help="开启同义改写鲁棒性一致率评测",
    )
    parser.add_argument(
        "--no-judge",
        action="store_true",
        help="e2e 模式下跳过 LLM Judge，仅执行确定性护栏",
    )
    parser.add_argument(
        "--no-persist",
        action="store_true",
        help="跳过 PostgreSQL 持久化，仅生成本地 JSON/Markdown 报告（离线调试用）",
    )
    parser.add_argument("--baseline", default="", help="历史 Baseline 报告 JSON 路径（用于 Diff 对比）")
    parser.add_argument(
        "--output-dir",
        default=eval_settings.EVAL_REPORTS_DIR,
        help="评测报告输出目录",
    )
    parser.add_argument(
        "--concurrency",
        type=int,
        default=eval_settings.EVAL_MAX_CONCURRENCY,
        help="最大并发执行数",
    )
    return parser


def _build_import_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="eval.run_eval import",
        description="将本地历史评测报告 JSON 幂等导入 PostgreSQL",
    )
    parser.add_argument(
        "paths",
        nargs="+",
        help="待导入的报告 JSON 文件路径或目录路径",
    )
    parser.add_argument(
        "--dataset-dir",
        action="append",
        default=[],
        help="可选：数据集查找目录（用于为历史报告回算 dataset_hash，可重复传参）",
    )
    parser.add_argument(
        "--profile",
        default="",
        help="可选：统一覆盖导入报告的 profile 字段",
    )
    return parser


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    args_list = list(sys.argv[1:] if argv is None else argv)
    if args_list and args_list[0] == "import":
        ns = _build_import_parser().parse_args(args_list[1:])
        ns.command = "import"
        return ns
    ns = _build_run_parser().parse_args(args_list)
    ns.command = "run"
    return ns


def main(argv: Optional[Sequence[str]] = None) -> None:
    args = parse_args(argv)
    if args.command == "import":
        exit_code = asyncio.run(
            _run_import_cli(
                paths=[Path(p) for p in args.paths],
                dataset_dirs=[Path(d) for d in args.dataset_dir],
                profile_override=args.profile or None,
            )
        )
        sys.exit(exit_code)

    tags = [t.strip() for t in args.tags.split(",") if t.strip()]
    persist_flag = False if args.no_persist else eval_settings.EVAL_PERSIST_TO_DB
    exit_code = asyncio.run(
        execute_eval(
            mode=args.mode,
            dataset_path=Path(args.dataset),
            tags=tags or None,
            top_k=args.top_k,
            retrieval_mode=RetrievalMode(args.retrieval_mode),
            high_risk_k=max(1, args.high_risk_k),
            check_paraphrases=args.check_paraphrases,
            enable_judge=not args.no_judge,
            baseline_path=Path(args.baseline) if args.baseline else None,
            output_dir=Path(args.output_dir),
            max_concurrency=args.concurrency,
            profile=args.profile or None,
            persist=persist_flag,
        )
    )
    sys.exit(exit_code)


if __name__ == "__main__":
    main()
