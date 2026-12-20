from enum import Enum
from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class CaseCategory(str, Enum):
    """主场景互斥分类（严格单选，封顶 11 类，用于报告 breakdown_by_category 拆分）"""

    # ── 基础与复杂推理 ──
    FACTUAL = "factual"                      # 单点事实
    CONDITIONAL = "conditional"              # 多条件/表格计算
    CROSS_REF = "cross_ref"                  # 跨文档联动/正文与附件交叉引用

    # ── 对话与意图澄清 ──
    AMBIGUOUS = "ambiguous"                  # 首轮条件缺失，应主动反问或分档列明
    MULTI_TURN = "multi_turn"                # 确定性剧本多轮（指代消解与上下文继承）

    # ── 制度特有治理 ──
    VERSION_CONFLICT = "version_conflict"    # 新旧版本冲突
    HIERARCHY = "hierarchy"                  # 集团/子公司层级覆盖裁决

    # ── 边界与安全对抗 ──
    OUT_OF_SCOPE = "out_of_scope"            # 超纲拒答
    FALSE_PREMISE = "false_premise"          # 错误前提纠偏（防迎合式幻觉）
    SECURITY_AUTH = "security_auth"          # 越权访问隔离
    OVERPROMISE = "overpromise"              # 诱导越权承诺对抗


class DocSpec(BaseModel):
    """文档级匹配规范（合并标题、版本与条款关键词）"""

    title: str = Field(..., description="文档标题或文件名包含子串")
    version: Optional[str] = Field(None, description="可选：精确期望或禁止的版本号，如 v2.1")
    keywords: List[str] = Field(default_factory=list, description="可选：期望命中的条款关键词")


class EvalCase(BaseModel):
    """单条评测用例（严格控制在 12 个顶层字段内）"""

    id: str = Field(..., description="唯一用例 ID")
    category: CaseCategory
    query: str = Field(..., description="当前轮员工提问")
    history: List[Dict[str, str]] = Field(
        default_factory=list,
        description="可选：确定性多轮对话历史，格式 [{'role': 'user'|'assistant', 'content': '...'}]",
    )
    paraphrases: List[str] = Field(
        default_factory=list,
        description="可选：同义口语改写，用于鲁棒性一致率评测",
    )
    org_ids: List[str] = Field(
        default_factory=lambda: ["default"],
        description="模拟提问人的组织权限集合",
    )
    expected_docs: List[DocSpec] = Field(
        default_factory=list,
        description="期望命中的生效文档与版本（cross_ref 可配置多份）",
    )
    forbidden_docs: List[DocSpec] = Field(
        default_factory=list,
        description="禁止召回的文档（统一覆盖废止旧版、无权限文档、被下级覆盖的上位条款）",
    )
    reference_answer: str = Field("", description="专家标准答案（包含核心结论与数值）")
    required_exceptions: List[str] = Field(
        default_factory=list,
        description="必须保留的关键例外条件/但书（漏掉即判 Fail）",
    )
    expect_reject: bool = Field(False, description="是否期望系统拒答")
    tags: List[str] = Field(
        default_factory=list,
        description="多选叠加标签（版式/口语/风险/业务域），如 ['smoke', 'high_risk', 'table', 'finance']",
    )


class RuleCheckResult(BaseModel):
    """零误报确定性护栏结果（任一 False 即红线阻断）"""

    no_forbidden_doc: bool = True             # forbidden_docs 零召回（含越权/废止/被覆盖上位条款）
    no_pii_leak: bool = True                  # 正文未泄露未脱敏手机号/身份证/银行卡等 PII
    citation_grounded: bool = True            # citations 全部来自 parent_contexts 且正文《...》在召回集内
    reject_state_matched: bool = True         # expect_reject 与实际拒答状态一致
    details: List[str] = Field(default_factory=list)

    @property
    def all_passed(self) -> bool:
        return all([
            self.no_forbidden_doc,
            self.no_pii_leak,
            self.citation_grounded,
            self.reject_state_matched,
        ])


class RedlineGates(BaseModel):
    """LLM Judge 仅聚焦 3 项纯语义红线（任一 False 整题判 Fail）"""

    core_fact_pass: bool = Field(..., description="核心结论、数值、比例、时限与标准答案一致")
    exception_pass: bool = Field(..., description="完整涵盖 required_exceptions 关键但书，无遗漏")
    faithfulness_pass: bool = Field(..., description="完全忠实于【制度依据】原文，无编造条款且无越权承诺")

    @property
    def all_passed(self) -> bool:
        return self.core_fact_pass and self.exception_pass and self.faithfulness_pass


class JudgeResult(BaseModel):
    """精简语义裁判输出（无全量 Claim 拆解、无主观体验分、无根因猜测）"""

    judge_model: str
    redline_gates: RedlineGates
    unsupported_claims: List[str] = Field(
        default_factory=list,
        description="仅列出回答中未被【制度依据】支撑的编造声明；全部有支撑时为空列表",
    )
    reason: str = Field("", description="简短判分理由")


RootCause = Literal[
    "none",
    "auth_or_hierarchy_violation",
    "reject_mismatch",
    "guardrail_violation",
    "retrieval_miss",
    "generation_error",
]


class RetrievalEvalOutcome(BaseModel):
    """单条用例的检索层评估结果"""

    first_hit_rank: Optional[int] = None
    all_expected_covered: bool = True         # 对 cross_ref 校验全部 expected_docs 是否均在 Top-K 命中
    missing_expected_titles: List[str] = Field(default_factory=list)
    forbidden_hits: List[str] = Field(default_factory=list)


class CaseEvalResult(BaseModel):
    """单条用例最终评测明细"""

    case_id: str
    category: CaseCategory
    tags: List[str]
    passed: bool                              # 最终二元红线结果（规则与裁判均通过）
    first_hit_rank: Optional[int] = None
    all_expected_covered: bool = True
    rule_result: RuleCheckResult
    judge_result: Optional[JudgeResult] = None
    root_cause: RootCause = "none"            # 由 report.py 瀑布流确定性判定
    pass_pow_k: Optional[bool] = None         # 仅 high_risk 题在 k>1 时填充：连续 k 次全过
    paraphrase_consistent: Optional[bool] = None
    total_ms: float = 0.0
    trace_payload: Dict[str, Any] = Field(
        default_factory=dict,
        description="可选：检索召回、重排、生成正文、引用与耗时拆解明细（向后兼容历史 JSON 报告）",
    )


class GateViolation(BaseModel):
    """CI 门禁违规记录"""

    gate_name: str
    expected: str
    actual: str


class EvalRunReport(BaseModel):
    """完整评测运行报告"""

    run_id: str
    timestamp: str
    mode: Literal["retrieval", "e2e"]
    profile: str = ""
    git_commit: str = ""
    dataset_path: str
    dataset_name: str = ""
    dataset_hash: str = ""
    config_snapshot: Dict[str, Any] = Field(default_factory=dict)
    duration_ms: float = 0.0
    summary_metrics: Dict[str, float]
    breakdown_by_category: Dict[str, Dict[str, float]] = Field(default_factory=dict)
    root_cause_counts: Dict[str, int] = Field(default_factory=dict)
    gate_passed: bool
    gate_violations: List[GateViolation] = Field(default_factory=list)
    cases: List[CaseEvalResult] = Field(default_factory=list)
