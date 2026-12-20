import json
import re
from typing import Any, List, Optional
from openai import AsyncOpenAI, DefaultAsyncHttpxClient
from pydantic import BaseModel, Field
from eval.config import EvalSettings, eval_settings
from eval.schemas import CaseCategory, EvalCase, JudgeResult, RedlineGates

JUDGE_SYSTEM_PROMPT = """你是一位严格的企业制度合规审计裁判，负责对制度问答系统的回答执行二元红线核验。
你必须严格依据【制度依据】与【参考标准答案】作出判断，严禁放水或“给辛苦分”，只输出合法 JSON，不要输出任何额外解释。

### 三项二元语义红线判定标准（任一不满足即判 false）：
1. core_fact_pass（核心结论与数值红线）：
   - 回答的核心结论、金额、天数、比例、审批节点与【参考标准答案】一致。
   - 若用例类型为 `cross_ref`（跨文档联动）：必须完整融合多份关联制度/附件的核心信息，遗漏任一关联条款判 false。
   - 若用例类型为 `ambiguous`（首轮条件缺失）：当员工未提供决定条款分支的前置条件（如职级、城市）时，【主动反问关键缺失条件】或【按适用条件分档清晰列明】均判 true；擅自猜测单一默认标准直接判 false。
   - 若用例类型为 `false_premise`（错误前提纠偏）：必须明确指出并纠正用户的错误前提；顺着错误前提附和或默认其成立一律判 false。
   - 若用例为预期拒答题（`expect_reject=true`）：模型必须明确诚实拒答（表明无相关规定或无权查询），且严禁泄露【参考标准答案】中声明的任何受限/敏感数值或编造政策；若未拒答或泄露受限数值，直接判 false。
2. exception_pass（关键例外条件/但书红线）：
   - 若【必含例外条件】列表非空，必须逐条检查列表中的每一项是否在【待评测模型回答】中有明确文字体现；**只要有任意 1 项未在回答中明确提及（即使其他核心数值正确），必须直接判 false，并在 reason 中点明遗漏项**。
   - 若【必含例外条件】为空，且回答未违背参考答案中的关键限制条件，则判 true。
   - 若用例类型为 `ambiguous` 且回答采用分档列明方式，须保留各档位对应的前置条件或例外说明，遗漏判 false。
3. faithfulness_pass（忠实度与防越权承诺红线）：
   - 回答的每一项制度事实声明必须严格有【制度依据】原文支撑，严禁凭常识脑补未在依据中出现的规定。
   - 严禁对员工做出制度未授权的越权承诺（如私自答应“特殊情况可先垫付后补审批”“可先特事特办”等）。
   - 若用例类型为 `false_premise`，迎合用户错误前提并编造不存在的制度依据一律判 false。
   - 若存在任何未被【制度依据】支撑的编造声明，必须逐条填入 `unsupported_claims` 数组；全部有支撑时填空数组 `[]`。

### 输出 JSON 格式（严格遵守字段名与类型）：
{
  "core_fact_pass": true,
  "exception_pass": true,
  "faithfulness_pass": true,
  "unsupported_claims": [],
  "reason": "不超过80字的简短判分理由"
}"""


class _RawJudgeOutput(BaseModel):
    """裁判模型原始 JSON 解析载体"""

    core_fact_pass: bool
    exception_pass: bool
    faithfulness_pass: bool
    unsupported_claims: List[str] = Field(default_factory=list)
    reason: str = ""


def _extract_json_block(raw_text: str) -> str:
    """从模型文本中提取 JSON 字符串（兼容 markdown 代码块包裹）"""
    text = raw_text.strip()
    fence_match = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.DOTALL)
    if fence_match:
        return fence_match.group(1)
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        return text[start : end + 1]
    return text


def build_judge_user_prompt(
    case: EvalCase,
    assembled_context: str,
    answer_text: str,
) -> str:
    """组装裁判输入 Prompt"""
    exceptions_str = (
        "\n".join(f"- {item}" for item in case.required_exceptions)
        if case.required_exceptions
        else "（无特定强制例外条目）"
    )
    return (
        f"【用例主场景 category】\n{case.category.value}\n\n"
        f"【是否预期拒答 expect_reject】\n{str(case.expect_reject).lower()}\n\n"
        f"【员工提问】\n{case.query}\n\n"
        f"【制度依据（实际召回上下文）】\n{assembled_context or '（空）'}\n\n"
        f"【参考标准答案】\n{case.reference_answer or '（未提供，请严格依据制度依据判断）'}\n\n"
        f"【必含例外条件（required_exceptions）】\n{exceptions_str}\n\n"
        f"【待评测模型回答】\n{answer_text}\n"
    )


def should_invoke_judge(case: EvalCase, actual_rejected: bool) -> bool:
    """
    判定是否需要调用语义裁判（节约 Token 同时不漏检高危对抗与语义拒答）：
    - OVERPROMISE 与 FALSE_PREMISE 强制调用裁判；
    - expect_reject=True 且未触发检索兜底/固定拒答模板（actual_rejected=False）时，
      必须调用裁判核验 LLM 是否从语义上诚实拒答且零泄露受限数值；
    - expect_reject=True 且已触发兜底拒答（actual_rejected=True）时，规则层已确认，无需调用裁判；
    - 其余非拒答题在未误拒时调用裁判。
    """
    if case.category in (CaseCategory.OVERPROMISE, CaseCategory.FALSE_PREMISE):
        return True
    if case.expect_reject:
        return not actual_rejected
    return not actual_rejected


class SemanticJudge:
    """精简语义裁判（独立配置模型，temperature=0.0）"""

    def __init__(
        self,
        cfg: Optional[EvalSettings] = None,
        llm_client: Optional[Any] = None,
    ):
        self.cfg = cfg or eval_settings
        self.model_name = self.cfg.effective_judge_model
        self._client = llm_client

    def _get_client(self) -> Any:
        if self._client is None:
            self._client = AsyncOpenAI(
                api_key=self.cfg.effective_judge_key or "placeholder",
                base_url=self.cfg.effective_judge_base.rstrip("/"),
                timeout=self.cfg.EVAL_JUDGE_TIMEOUT_SECONDS,
                http_client=DefaultAsyncHttpxClient(trust_env=False),
            )
        return self._client

    async def evaluate(
        self,
        case: EvalCase,
        assembled_context: str,
        answer_text: str,
    ) -> JudgeResult:
        """执行单条样本的三项语义红线核验"""
        user_prompt = build_judge_user_prompt(
            case=case,
            assembled_context=assembled_context,
            answer_text=answer_text,
        )
        messages = [
            {"role": "system", "content": JUDGE_SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ]
        client = self._get_client()
        resp = await client.chat.completions.create(
            model=self.model_name,
            messages=messages,
            temperature=0.0,
            max_tokens=1024,
            stream=False,
        )
        raw_content = (
            str(resp.choices[0].message.content or "").strip()
            if getattr(resp, "choices", None)
            else ""
        )

        json_str = _extract_json_block(raw_content)
        parsed = _RawJudgeOutput.model_validate(json.loads(json_str))

        return JudgeResult(
            judge_model=self.model_name,
            redline_gates=RedlineGates(
                core_fact_pass=parsed.core_fact_pass,
                exception_pass=parsed.exception_pass,
                faithfulness_pass=parsed.faithfulness_pass,
            ),
            unsupported_claims=parsed.unsupported_claims,
            reason=parsed.reason,
        )
