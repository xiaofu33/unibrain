import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Literal, Optional, Sequence

# 允许以 `python eval/run_eval.py` 或 `python -m eval.run_eval` 两种方式运行
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.core.logging import setup_logging
from app.infra.db.session import close_db_engine
from app.infra.search.es_client import close_es_client
from app.schemas.retrieval import RetrievalMode
from eval.config import eval_settings
from eval.report import build_report, load_report, save_report_artifacts
from eval.runner import EvalRunner, load_cases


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
) -> int:
    """执行评测并落盘报告，返回 CI 退出码：0=通过 / 1=门禁阻断 / 2=环境或输入异常"""
    setup_logging()
    try:
        cases = load_cases(dataset_path, tags=tags)
        if not cases:
            print(f"[ERROR] 数据集 {dataset_path} 在过滤条件 tags={tags} 下无有效样本", file=sys.stderr)
            return 2

        baseline = load_report(baseline_path) if baseline_path and baseline_path.exists() else None
        runner = EvalRunner()
        results = await runner.run(
            cases=cases,
            mode=mode,
            top_k=top_k,
            retrieval_mode=retrieval_mode,
            high_risk_k=high_risk_k,
            check_paraphrases=check_paraphrases,
            enable_judge=enable_judge,
            max_concurrency=max_concurrency,
        )

        report = build_report(
            cases=cases,
            results=results,
            mode=mode,
            dataset_path=str(dataset_path),
            top_k=top_k,
            baseline=baseline,
        )
        out_dir = output_dir or Path(eval_settings.EVAL_REPORTS_DIR)
        json_path, md_path = save_report_artifacts(report, output_dir=out_dir, baseline=baseline)

        print(json.dumps(report.summary_metrics, ensure_ascii=False, indent=2))
        print(f"\n报告已生成:\n- JSON: {json_path}\n- Diff: {md_path}")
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


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="UniBrain 企业级制度智能问答离线评测入口")
    parser.add_argument(
        "--mode",
        choices=["retrieval", "e2e"],
        default="retrieval",
        help="评测模式：retrieval（零 LLM 成本检索验证）或 e2e（端到端护栏+语义裁判）",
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
    return parser.parse_args(argv)


def main() -> None:
    args = parse_args()
    tags = [t.strip() for t in args.tags.split(",") if t.strip()]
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
        )
    )
    sys.exit(exit_code)


if __name__ == "__main__":
    main()
