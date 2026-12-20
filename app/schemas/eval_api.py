from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class EvalRunSummaryItem(BaseModel):
    """实验跑批列表项（含趋势图所需核心指标摘要）"""

    id: int
    run_id: str
    profile: str
    dataset_name: str
    dataset_path: str = ""
    dataset_hash: str = ""
    git_commit: str = ""
    config_snapshot: Dict[str, Any] = Field(default_factory=dict)
    metrics_summary: Dict[str, float] = Field(default_factory=dict)
    breakdown_by_category: Dict[str, Dict[str, float]] = Field(default_factory=dict)
    root_cause_counts: Dict[str, int] = Field(default_factory=dict)
    gate_violations: List[Dict[str, Any]] = Field(default_factory=list)
    gate_passed: bool
    total_cases: int
    passed_cases: int
    high_risk_failed_count: int
    duration_ms: float
    created_at: str


class EvalRunListResponse(BaseModel):
    """历史跑批分页列表响应"""

    items: List[EvalRunSummaryItem]
    total: int
    limit: int
    offset: int


class MetricDeltaItem(BaseModel):
    """单个核心指标对比变化量"""

    base: Optional[float] = None
    target: Optional[float] = None
    delta: Optional[float] = None


class DiffCaseItem(BaseModel):
    """逐题 Diff 明细项（轻量字段，不含重型 trace_payload）"""

    case_id: str
    category: str
    is_high_risk: bool
    diff_status: Literal["regressed", "fixed", "unchanged", "added", "removed"]
    base_passed: Optional[bool] = None
    target_passed: Optional[bool] = None
    base_failure_stage: Optional[str] = None
    target_failure_stage: Optional[str] = None
    base_latency_ms: Optional[float] = None
    target_latency_ms: Optional[float] = None
    latency_delta_ms: Optional[float] = None
    base_scores: Optional[Dict[str, Any]] = None
    target_scores: Optional[Dict[str, Any]] = None


class EvalDiffSummary(BaseModel):
    """逐题 Diff 五态统计计数"""

    regressed: int = 0
    fixed: int = 0
    unchanged: int = 0
    added: int = 0
    removed: int = 0


class EvalDiffResponse(BaseModel):
    """两次实验跑批的完整对比响应"""

    base_run: EvalRunSummaryItem
    target_run: EvalRunSummaryItem
    dataset_hash_matched: bool
    dataset_hash_warning: Optional[str] = None
    metrics_delta: Dict[str, MetricDeltaItem]
    summary: EvalDiffSummary
    cases: List[DiffCaseItem]


class EvalCaseDetailResponse(BaseModel):
    """单题完整评测详情（供前端右侧抽屉按需懒加载）"""

    run_id: str
    case_id: str
    category: str
    is_high_risk: bool
    passed: bool
    failure_stage: str
    latency_ms: float
    scores: Dict[str, Any] = Field(default_factory=dict)
    trace_payload: Dict[str, Any] = Field(default_factory=dict)
    created_at: str


class BadCaseCreateRequest(BaseModel):
    """线上点踩/人工录入 Bad Case 请求体"""

    query: str = Field(..., min_length=1, description="用户原始提问")
    answer: str = Field(default="", description="模型当前生成的回答")
    expected_notes: str = Field(default="", description="期望答案或人工纠错备注")
    reason_category: str = Field(default="other", max_length=64, description="问题归因分类")
    source: Literal["chat_feedback", "manual"] = Field(
        default="chat_feedback", description="来源渠道"
    )
    session_id: Optional[str] = Field(default=None, max_length=64, description="关联会话 ID")
    message_id: Optional[str] = Field(default=None, max_length=64, description="关联消息 ID")
    trace_snapshot: Dict[str, Any] = Field(
        default_factory=dict, description="当次问答的检索/引用/上下文 Trace 快照"
    )


class BadCaseUpdateRequest(BaseModel):
    """更新 Bad Case 状态机与归因信息请求体"""

    status: Optional[Literal["pending", "triaged", "promoted", "ignored"]] = Field(
        default=None, description="目标状态"
    )
    expected_notes: Optional[str] = Field(default=None, description="期望答案或人工纠错备注")
    reason_category: Optional[str] = Field(default=None, max_length=64, description="归因分类")
    promoted_case_id: Optional[str] = Field(
        default=None, max_length=128, description="晋升到 Git 数据集后的 case_id"
    )


class BadCaseListItem(BaseModel):
    """Bad Case 收件箱列表项（省略重型 trace_snapshot）"""

    id: int
    query: str
    answer: str
    expected_notes: str
    reason_category: str
    source: str
    status: str
    session_id: Optional[str] = None
    message_id: Optional[str] = None
    promoted_case_id: Optional[str] = None
    has_trace: bool = False
    created_at: str
    updated_at: str


class BadCaseDetailResponse(BadCaseListItem):
    """Bad Case 单条详情（含完整 trace_snapshot）"""

    trace_snapshot: Dict[str, Any] = Field(default_factory=dict)


class BadCaseListResponse(BaseModel):
    """Bad Case 分页列表响应"""

    items: List[BadCaseListItem]
    total: int
    limit: int
    offset: int


class BadCaseExportJsonlResponse(BaseModel):
    """标准 golden_v1.jsonl 单行导出响应"""

    id: int
    case_id: str
    jsonl: str
    case: Dict[str, Any]
