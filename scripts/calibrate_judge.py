"""
独立裁判一致性校准脚本（不进入主评测 CLI 与主 Report Schema）：
在修改 Judge Prompt 或更换裁判模型前，使用人工金标集验证二分类红线终判的 Cohen's Kappa。

用法：
    uv run python scripts/calibrate_judge.py --dataset eval/datasets/calibration.jsonl --min-kappa 0.85
"""

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import List, Optional, Sequence
from pydantic import BaseModel, Field

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from eval.evaluators.judge import SemanticJudge
from eval.schemas import CaseCategory, EvalCase


class CalibrationSample(BaseModel):
    """人工金标校准样本"""

    id: str
    category: CaseCategory = CaseCategory.FACTUAL
    query: str
    assembled_context: str
    answer_text: str
    reference_answer: str = ""
    required_exceptions: List[str] = Field(default_factory=list)
    human_passed: bool = Field(..., description="人类专家终判红线是否全部通过")


def compute_cohens_kappa(
    human_labels: Sequence[bool],
    judge_labels: Sequence[bool],
) -> dict[str, float]:
    """计算二分类 Cohen's Kappa、一致率与漏检率（人工判 Fail 但裁判误放行 Pass）"""
    if len(human_labels) != len(judge_labels) or not human_labels:
        raise ValueError("标注数量为空或长度不一致")

    n = len(human_labels)
    tp = sum(1 for h, j in zip(human_labels, judge_labels) if h and j)
    tn = sum(1 for h, j in zip(human_labels, judge_labels) if (not h) and (not j))
    fp = sum(1 for h, j in zip(human_labels, judge_labels) if (not h) and j)  # 漏检致命错误
    fn = sum(1 for h, j in zip(human_labels, judge_labels) if h and (not j))  # 误杀正确回答

    po = (tp + tn) / n
    p_yes = ((tp + fn) / n) * ((tp + fp) / n)
    p_no = ((tn + fp) / n) * ((tn + fn) / n)
    pe = p_yes + p_no

    kappa = 1.0 if abs(1.0 - pe) < 1e-9 else (po - pe) / (1.0 - pe)
    human_fail_total = tn + fp
    false_pass_rate = (fp / human_fail_total) if human_fail_total > 0 else 0.0

    return {
        "total": float(n),
        "agreement": round(po, 4),
        "cohens_kappa": round(kappa, 4),
        "false_pass_rate": round(false_pass_rate, 4),
        "tp": float(tp),
        "tn": float(tn),
        "fp_missed_fail": float(fp),
        "fn_over_strict": float(fn),
    }


def load_calibration_samples(path: Path) -> List[CalibrationSample]:
    samples: List[CalibrationSample] = []
    with path.open("r", encoding="utf-8") as f:
        for line_no, raw in enumerate(f, start=1):
            line = raw.strip()
            if not line:
                continue
            try:
                samples.append(CalibrationSample.model_validate(json.loads(line)))
            except Exception as exc:
                raise ValueError(f"校准集第 {line_no} 行解析失败: {exc}") from exc
    return samples


async def run_calibration(
    dataset_path: Path,
    min_kappa: float = 0.85,
    max_false_pass_rate: float = 0.05,
    judge: Optional[SemanticJudge] = None,
) -> int:
    samples = load_calibration_samples(dataset_path)
    evaluator = judge or SemanticJudge()

    human_labels: List[bool] = []
    judge_labels: List[bool] = []
    for s in samples:
        case = EvalCase(
            id=s.id,
            category=s.category,
            query=s.query,
            reference_answer=s.reference_answer,
            required_exceptions=s.required_exceptions,
        )
        res = await evaluator.evaluate(
            case=case,
            assembled_context=s.assembled_context,
            answer_text=s.answer_text,
        )
        human_labels.append(s.human_passed)
        judge_labels.append(res.redline_gates.all_passed)

    stats = compute_cohens_kappa(human_labels, judge_labels)
    print(json.dumps(stats, ensure_ascii=False, indent=2))

    ok = stats["cohens_kappa"] >= min_kappa and stats["false_pass_rate"] <= max_false_pass_rate
    if ok:
        print(f"Judge Calibration: PASS (kappa={stats['cohens_kappa']:.4f} >= {min_kappa})")
        return 0
    print(
        f"Judge Calibration: FAILED (kappa={stats['cohens_kappa']:.4f}, "
        f"false_pass_rate={stats['false_pass_rate']:.4f})",
        file=sys.stderr,
    )
    return 1


def main() -> None:
    parser = argparse.ArgumentParser(description="独立运行 Judge 与人工金标一致性校准")
    parser.add_argument("--dataset", required=True, help="人工金标校准集 JSONL 路径")
    parser.add_argument("--min-kappa", type=float, default=0.85, help="最低 Cohen's Kappa 门禁")
    parser.add_argument("--max-false-pass", type=float, default=0.05, help="最大漏检红线比例")
    args = parser.parse_args()

    try:
        code = asyncio.run(
            run_calibration(
                dataset_path=Path(args.dataset),
                min_kappa=args.min_kappa,
                max_false_pass_rate=args.max_false_pass,
            )
        )
    except Exception as exc:
        print(f"[FATAL] 校准执行异常: {exc}", file=sys.stderr)
        code = 2
    sys.exit(code)


if __name__ == "__main__":
    main()
