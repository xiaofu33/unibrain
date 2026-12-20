from typing import Literal, Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from app.api.deps import get_eval_repo
from app.infra.db.models import EvalBadCase, EvalRun
from app.infra.db.repositories.eval_repo import (
    EvalRepository,
    build_jsonl_from_bad_case,
)
from app.schemas.eval_api import (
    BadCaseCreateRequest,
    BadCaseDetailResponse,
    BadCaseExportJsonlResponse,
    BadCaseListItem,
    BadCaseListResponse,
    BadCaseUpdateRequest,
    EvalCaseDetailResponse,
    EvalDiffResponse,
    EvalRunListResponse,
    EvalRunSummaryItem,
)

router = APIRouter(prefix="/eval", tags=["Eval"])


def _serialize_run(run: EvalRun) -> EvalRunSummaryItem:
    return EvalRunSummaryItem(
        id=run.id,
        run_id=run.run_id,
        profile=run.profile,
        dataset_name=run.dataset_name,
        dataset_path=run.dataset_path or "",
        dataset_hash=run.dataset_hash or "",
        git_commit=run.git_commit or "",
        config_snapshot=dict(run.config_snapshot or {}),
        metrics_summary=dict(run.metrics_summary or {}),
        breakdown_by_category=dict(run.breakdown_by_category or {}),
        root_cause_counts=dict(run.root_cause_counts or {}),
        gate_violations=list(run.gate_violations or []),
        gate_passed=bool(run.gate_passed),
        total_cases=int(run.total_cases or 0),
        passed_cases=int(run.passed_cases or 0),
        high_risk_failed_count=int(run.high_risk_failed_count or 0),
        duration_ms=float(run.duration_ms or 0.0),
        created_at=run.created_at.isoformat() if run.created_at else "",
    )


def _serialize_bad_case_detail(row: EvalBadCase) -> BadCaseDetailResponse:
    return BadCaseDetailResponse(
        id=row.id,
        query=row.query,
        answer=row.answer or "",
        expected_notes=row.expected_notes or "",
        reason_category=row.reason_category or "other",
        source=row.source or "chat_feedback",
        status=row.status or "pending",
        session_id=row.session_id,
        message_id=row.message_id,
        promoted_case_id=row.promoted_case_id,
        has_trace=bool(row.trace_snapshot),
        trace_snapshot=dict(row.trace_snapshot or {}),
        created_at=row.created_at.isoformat() if row.created_at else "",
        updated_at=row.updated_at.isoformat() if row.updated_at else "",
    )


# ------------------------------------------------------------------
# 实验大盘与 Diff 对比接口
# ------------------------------------------------------------------


@router.get("/runs", response_model=EvalRunListResponse)
async def list_eval_runs(
    dataset_name: Optional[str] = Query(default=None, description="按数据集名称筛选"),
    profile: Optional[str] = Query(default=None, description="按实验配置档筛选"),
    gate_passed: Optional[bool] = Query(default=None, description="按门禁是否通过筛选"),
    limit: int = Query(default=20, ge=1, le=200, description="每页条数"),
    offset: int = Query(default=0, ge=0, description="分页偏移量"),
    eval_repo: EvalRepository = Depends(get_eval_repo),
):
    """查询历史评测跑批列表及趋势图核心指标摘要"""
    rows, total = await eval_repo.list_runs(
        dataset_name=dataset_name,
        profile=profile,
        gate_passed=gate_passed,
        limit=limit,
        offset=offset,
    )
    return EvalRunListResponse(
        items=[_serialize_run(r) for r in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/diff", response_model=EvalDiffResponse)
async def diff_eval_runs(
    base_run_id: str = Query(..., min_length=1, description="基准跑批 run_id"),
    target_run_id: str = Query(..., min_length=1, description="目标跑批 run_id"),
    only_changed: bool = Query(default=False, description="是否仅返回有状态变化的用例"),
    diff_status: Optional[
        Literal["regressed", "fixed", "unchanged", "added", "removed"]
    ] = Query(default=None, description="按指定 Diff 状态筛选"),
    eval_repo: EvalRepository = Depends(get_eval_repo),
):
    """对比两次实验跑批的核心指标 Delta 与按 case_id 对齐的逐题 Diff 明细"""
    try:
        result = await eval_repo.diff_runs(
            base_run_id=base_run_id,
            target_run_id=target_run_id,
            only_changed=only_changed,
            diff_status=diff_status,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    return EvalDiffResponse(
        base_run=_serialize_run(result["base_run"]),
        target_run=_serialize_run(result["target_run"]),
        dataset_hash_matched=result["dataset_hash_matched"],
        dataset_hash_warning=result["dataset_hash_warning"],
        metrics_delta=result["metrics_delta"],
        summary=result["summary"],
        cases=result["cases"],
    )


@router.get("/runs/{run_id}/cases/{case_id}", response_model=EvalCaseDetailResponse)
async def get_eval_case_detail(
    run_id: str,
    case_id: str,
    eval_repo: EvalRepository = Depends(get_eval_repo),
):
    """按需懒加载指定用例的完整 scores 与 trace_payload 明细"""
    row = await eval_repo.get_case_detail(run_id=run_id, case_id=case_id)
    if row is None:
        raise HTTPException(
            status_code=404,
            detail=f"未找到评测用例明细: run_id={run_id}, case_id={case_id}",
        )
    return EvalCaseDetailResponse(
        run_id=row.run_id,
        case_id=row.case_id,
        category=row.category,
        is_high_risk=bool(row.is_high_risk),
        passed=bool(row.passed),
        failure_stage=row.failure_stage or "none",
        latency_ms=float(row.latency_ms or 0.0),
        scores=dict(row.scores or {}),
        trace_payload=dict(row.trace_payload or {}),
        created_at=row.created_at.isoformat() if row.created_at else "",
    )


# ------------------------------------------------------------------
# 线上 Bad Case 闭环接口
# ------------------------------------------------------------------


@router.post("/bad-cases", response_model=BadCaseDetailResponse, status_code=201)
async def create_bad_case(
    payload: BadCaseCreateRequest,
    eval_repo: EvalRepository = Depends(get_eval_repo),
):
    """接收前端聊天页点踩/纠错或人工录入的 Bad Case 及当次 Trace 快照"""
    row = await eval_repo.create_bad_case(
        query=payload.query,
        answer=payload.answer,
        expected_notes=payload.expected_notes,
        reason_category=payload.reason_category,
        source=payload.source,
        session_id=payload.session_id,
        message_id=payload.message_id,
        trace_snapshot=payload.trace_snapshot,
    )
    return _serialize_bad_case_detail(row)


@router.get("/bad-cases", response_model=BadCaseListResponse)
async def list_bad_cases(
    status: Optional[Literal["pending", "triaged", "promoted", "ignored"]] = Query(
        default=None, description="按状态筛选"
    ),
    reason_category: Optional[str] = Query(default=None, description="按归因分类筛选"),
    source: Optional[Literal["chat_feedback", "manual"]] = Query(
        default=None, description="按来源渠道筛选"
    ),
    limit: int = Query(default=20, ge=1, le=200, description="每页条数"),
    offset: int = Query(default=0, ge=0, description="分页偏移量"),
    eval_repo: EvalRepository = Depends(get_eval_repo),
):
    """分页查询 Bad Case 列表（列表不返回重型 trace_snapshot）"""
    items, total = await eval_repo.list_bad_cases(
        status=status,
        reason_category=reason_category,
        source=source,
        limit=limit,
        offset=offset,
    )
    return BadCaseListResponse(
        items=[BadCaseListItem(**item) for item in items],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/bad-cases/{bad_case_id}", response_model=BadCaseDetailResponse)
async def get_bad_case_detail(
    bad_case_id: int,
    eval_repo: EvalRepository = Depends(get_eval_repo),
):
    """获取单条 Bad Case 完整详情（含完整 trace_snapshot）"""
    row = await eval_repo.get_bad_case(bad_case_id)
    if row is None:
        raise HTTPException(status_code=404, detail=f"Bad Case 不存在: {bad_case_id}")
    return _serialize_bad_case_detail(row)


@router.patch("/bad-cases/{bad_case_id}", response_model=BadCaseDetailResponse)
async def update_bad_case(
    bad_case_id: int,
    payload: BadCaseUpdateRequest,
    eval_repo: EvalRepository = Depends(get_eval_repo),
):
    """更新 Bad Case 状态机（pending -> triaged -> promoted / ignored）、备注与 promoted_case_id"""
    try:
        row = await eval_repo.update_bad_case(
            bad_case_id=bad_case_id,
            status=payload.status,
            expected_notes=payload.expected_notes,
            reason_category=payload.reason_category,
            promoted_case_id=payload.promoted_case_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if row is None:
        raise HTTPException(status_code=404, detail=f"Bad Case 不存在: {bad_case_id}")
    return _serialize_bad_case_detail(row)


@router.get("/bad-cases/{bad_case_id}/export-jsonl", response_model=BadCaseExportJsonlResponse)
async def export_bad_case_jsonl(
    bad_case_id: int,
    eval_repo: EvalRepository = Depends(get_eval_repo),
):
    """将指定 Bad Case 导出为严格符合 golden_v1.jsonl（EvalCase 12 字段）的标准单行 JSONL"""
    row = await eval_repo.get_bad_case(bad_case_id)
    if row is None:
        raise HTTPException(status_code=404, detail=f"Bad Case 不存在: {bad_case_id}")
    jsonl_line, case_dict = build_jsonl_from_bad_case(row)
    return BadCaseExportJsonlResponse(
        id=row.id,
        case_id=case_dict["id"],
        jsonl=jsonl_line,
        case=case_dict,
    )
