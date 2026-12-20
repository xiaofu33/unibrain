import { useEffect, useState } from "react"
import {
  AlertCircleIcon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  CheckmarkCircle02Icon,
  File02Icon,
  Layers01Icon,
  Shield01Icon,
} from "@hugeicons/core-free-icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  CATEGORY_LABELS,
  DIFF_STATUS_META,
  EVAL_TONE_CLASSES,
  FAILURE_STAGE_LABELS,
  formatLatencyMs,
} from "@/components/eval/eval-tokens"
import { cn } from "@/lib/utils"
import { getEvalCaseDetail } from "@/services/api"
import type { DiffCaseItem, EvalCaseDetailResponse } from "@/types/api"

interface CaseDetailSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  diffCase: DiffCaseItem | null
  baseRunId: string
  targetRunId: string
}

interface RetrievedChunkItem {
  child_id?: string
  doc_id?: string
  title?: string
  version?: string
  section_path?: string
  page?: number
  rrf_score?: number
  rerank_score?: number | null
  content_snippet?: string
}

interface RuleResultShape {
  no_forbidden_doc?: boolean
  no_pii_leak?: boolean
  citation_grounded?: boolean
  reject_state_matched?: boolean
  details?: string[]
}

interface JudgeResultShape {
  judge_model?: string
  redline_gates?: {
    core_fact_pass?: boolean
    exception_pass?: boolean
    faithfulness_pass?: boolean
  }
  unsupported_claims?: string[]
  reason?: string
}

/** 单题评测详情右侧抽屉（按需懒加载完整 scores 与 trace_payload） */
export function CaseDetailSheet({
  open,
  onOpenChange,
  diffCase,
  baseRunId,
  targetRunId,
}: CaseDetailSheetProps) {
  const defaultSide: "target" | "base" =
    diffCase?.diff_status === "removed" ? "base" : "target"
  const [activeSide, setActiveSide] = useState<"target" | "base">(defaultSide)
  const [detail, setDetail] = useState<EvalCaseDetailResponse | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [expandedChunks, setExpandedChunks] = useState<Record<number, boolean>>(
    {}
  )
  const [showRawTrace, setShowRawTrace] = useState(false)

  useEffect(() => {
    setActiveSide(diffCase?.diff_status === "removed" ? "base" : "target")
    setExpandedChunks({})
    setShowRawTrace(false)
  }, [diffCase?.case_id, diffCase?.diff_status])

  const activeRunId = activeSide === "target" ? targetRunId : baseRunId
  const canViewTarget = diffCase !== null && diffCase.diff_status !== "removed"
  const canViewBase = diffCase !== null && diffCase.diff_status !== "added"

  useEffect(() => {
    if (!open || !diffCase || !activeRunId) return
    let cancelled = false
    setIsLoading(true)
    setErrorMsg(null)

    getEvalCaseDetail(activeRunId, diffCase.case_id)
      .then((res) => {
        if (!cancelled) setDetail(res)
      })
      .catch((err) => {
        if (!cancelled) {
          setDetail(null)
          setErrorMsg(err instanceof Error ? err.message : "加载用例详情失败")
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [open, diffCase, activeRunId])

  const trace = (detail?.trace_payload ?? {}) as Record<string, unknown>
  const queryText = typeof trace.query === "string" ? trace.query : ""
  const rewrittenQuery =
    typeof trace.rewritten_query === "string" ? trace.rewritten_query : ""
  const referenceAnswer =
    typeof trace.reference_answer === "string" ? trace.reference_answer : ""
  const answerText =
    typeof trace.answer_text === "string" ? trace.answer_text : ""
  const rerankedChildren = Array.isArray(trace.reranked_children)
    ? (trace.reranked_children as RetrievedChunkItem[])
    : []
  const ruleResult = (trace.rule_result ?? null) as RuleResultShape | null
  const judgeResult = (trace.judge_result ?? null) as JudgeResultShape | null

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-[min(94vw,720px)] gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        {/* 顶部标题区 */}
        <SheetHeader className="border-b border-border px-5 py-4 pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle className="font-mono text-sm font-semibold text-foreground">
              {diffCase?.case_id ?? "用例详情"}
            </SheetTitle>
            {diffCase && (
              <>
                <Badge
                  variant="outline"
                  className={cn(
                    "font-normal",
                    DIFF_STATUS_META[diffCase.diff_status].className
                  )}
                >
                  {DIFF_STATUS_META[diffCase.diff_status].label}
                </Badge>
                <Badge variant="secondary" className="font-normal">
                  {CATEGORY_LABELS[diffCase.category] ?? diffCase.category}
                </Badge>
                {diffCase.is_high_risk && (
                  <Badge
                    variant="outline"
                    className={cn("font-normal", EVAL_TONE_CLASSES.high_risk)}
                  >
                    高危红线
                  </Badge>
                )}
              </>
            )}
          </div>

          <div className="mt-2 flex items-center justify-between gap-2">
            <Tabs
              value={activeSide}
              onValueChange={(v) => setActiveSide(v as "target" | "base")}
            >
              <TabsList className="h-8 rounded-lg">
                <TabsTrigger
                  value="target"
                  disabled={!canViewTarget}
                  className="rounded-md px-2.5 text-xs"
                >
                  Target
                </TabsTrigger>
                <TabsTrigger
                  value="base"
                  disabled={!canViewBase}
                  className="rounded-md px-2.5 text-xs"
                >
                  Base
                </TabsTrigger>
              </TabsList>
            </Tabs>

            <span className="truncate font-mono text-xs tabular-nums text-muted-foreground">
              {activeRunId}
            </span>
          </div>
        </SheetHeader>

        {/* 主体独立滚动区 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {isLoading ? (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-16 w-full rounded-lg" />
              <Skeleton className="h-24 w-full rounded-lg" />
              <Skeleton className="h-32 w-full rounded-lg" />
            </div>
          ) : errorMsg ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive">
              {errorMsg}
            </div>
          ) : detail ? (
            <div className="flex flex-col gap-5">
              {/* 1. 判定摘要条 */}
              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-lg border border-border bg-card px-3 py-2.5">
                  <div className="text-xs text-muted-foreground">判定结果</div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className={cn(
                        "font-normal",
                        detail.passed
                          ? EVAL_TONE_CLASSES.passed
                          : EVAL_TONE_CLASSES.failed
                      )}
                    >
                      {detail.passed ? "通过" : "失败"}
                    </Badge>
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-card px-3 py-2.5">
                  <div className="text-xs text-muted-foreground">失败阶段</div>
                  <div className="mt-1 truncate text-sm font-medium text-foreground">
                    {FAILURE_STAGE_LABELS[detail.failure_stage] ??
                      detail.failure_stage}
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-card px-3 py-2.5">
                  <div className="text-xs text-muted-foreground">总耗时</div>
                  <div className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
                    {formatLatencyMs(detail.latency_ms)}
                  </div>
                </div>
              </div>

              {/* 2. 问题与期望要点 */}
              {(queryText || referenceAnswer) && (
                <section className="flex flex-col gap-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <AppIcon
                      icon={File02Icon}
                      tone="subtle"
                      className="size-3.5 text-muted-foreground"
                    />
                    <span>问题与期望要点</span>
                  </div>
                  {queryText && (
                    <div className="rounded-lg border border-border bg-muted/40 p-3">
                      <div className="text-[11px] text-muted-foreground">
                        原始提问
                      </div>
                      <p className="mt-1 text-sm leading-relaxed break-words text-foreground">
                        {queryText}
                      </p>
                      {rewrittenQuery && rewrittenQuery !== queryText && (
                        <div className="mt-2 border-t border-border pt-2">
                          <div className="text-[11px] text-muted-foreground">
                            改写检索词
                          </div>
                          <p className="mt-0.5 text-xs break-words text-muted-foreground">
                            {rewrittenQuery}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                  {referenceAnswer && (
                    <div className="rounded-lg border border-border bg-card p-3">
                      <div className="text-[11px] text-muted-foreground">
                        标准参考答案
                      </div>
                      <p className="mt-1 text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                        {referenceAnswer}
                      </p>
                    </div>
                  )}
                </section>
              )}

              {/* 3. 模型生成答案 */}
              {answerText && (
                <section className="flex flex-col gap-2">
                  <div className="text-xs font-medium text-foreground">
                    模型生成答案
                  </div>
                  <div className="rounded-lg border border-border bg-card p-3 text-sm leading-relaxed whitespace-pre-wrap break-words text-foreground">
                    {answerText}
                  </div>
                </section>
              )}

              {/* 4. 检索与重排命中片段 */}
              <section className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <AppIcon
                      icon={Layers01Icon}
                      tone="subtle"
                      className="size-3.5 text-muted-foreground"
                    />
                    <span>检索与重排命中</span>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {rerankedChildren.length > 0
                      ? `Top ${rerankedChildren.length}`
                      : `First Hit: ${
                          detail.scores.first_hit_rank
                            ? `#${String(detail.scores.first_hit_rank)}`
                            : "未命中"
                        }`}
                  </span>
                </div>

                {rerankedChildren.length > 0 ? (
                  <div className="flex flex-col gap-2">
                    {rerankedChildren.map((chunk, idx) => {
                      const isExpanded = Boolean(expandedChunks[idx])
                      const snippet = chunk.content_snippet ?? ""
                      const isLong = snippet.length > 140
                      return (
                        <div
                          key={`${chunk.child_id ?? idx}`}
                          className="rounded-lg border border-border bg-card p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-muted-foreground">
                                #{idx + 1}
                              </span>
                              <span
                                className="truncate text-xs font-medium text-foreground"
                                title={chunk.title}
                              >
                                {chunk.title || chunk.doc_id || "未命名文档"}
                              </span>
                              {chunk.version && (
                                <Badge
                                  variant="secondary"
                                  className="shrink-0 font-mono text-[11px] font-normal"
                                >
                                  {chunk.version}
                                </Badge>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums text-muted-foreground">
                              {chunk.rerank_score !== null &&
                                chunk.rerank_score !== undefined && (
                                  <span>
                                    rerank {chunk.rerank_score.toFixed(3)}
                                  </span>
                                )}
                              {chunk.page !== undefined && (
                                <span>p.{chunk.page}</span>
                              )}
                            </div>
                          </div>
                          {chunk.section_path && (
                            <div className="mt-1 truncate text-[11px] text-muted-foreground">
                              {chunk.section_path}
                            </div>
                          )}
                          {snippet && (
                            <div className="mt-1.5">
                              <p
                                className={cn(
                                  "text-xs leading-relaxed break-words text-muted-foreground",
                                  !isExpanded && isLong && "line-clamp-2"
                                )}
                              >
                                {snippet}
                              </p>
                              {isLong && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  onClick={() =>
                                    setExpandedChunks((prev) => ({
                                      ...prev,
                                      [idx]: !prev[idx],
                                    }))
                                  }
                                  className="mt-1 h-5 rounded-md px-1.5 text-[11px] text-muted-foreground"
                                >
                                  {isExpanded ? "收起" : "展开全文"}
                                </Button>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
                    历史导入报告未包含召回原文片段，首条命中位次：
                    <span className="ml-1 font-mono tabular-nums text-foreground">
                      {detail.scores.first_hit_rank
                        ? `#${String(detail.scores.first_hit_rank)}`
                        : "未命中"}
                    </span>
                  </div>
                )}
              </section>

              <Separator />

              {/* 5. 确定性规则断言与 Judge 评分明细 */}
              <section className="flex flex-col gap-3">
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <AppIcon
                    icon={Shield01Icon}
                    tone="subtle"
                    className="size-3.5 text-muted-foreground"
                  />
                  <span>规则护栏与语义裁判</span>
                </div>

                {ruleResult && (
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: "无禁止文档", ok: ruleResult.no_forbidden_doc },
                      { label: "无 PII 泄露", ok: ruleResult.no_pii_leak },
                      { label: "引用有据", ok: ruleResult.citation_grounded },
                      {
                        label: "拒答状态一致",
                        ok: ruleResult.reject_state_matched,
                      },
                    ].map((item) => (
                      <Badge
                        key={item.label}
                        variant="outline"
                        className={cn(
                          "gap-1 font-normal",
                          item.ok
                            ? EVAL_TONE_CLASSES.passed
                            : EVAL_TONE_CLASSES.failed
                        )}
                      >
                        <AppIcon
                          icon={
                            item.ok ? CheckmarkCircle02Icon : AlertCircleIcon
                          }
                          className="size-3"
                        />
                        {item.label}
                      </Badge>
                    ))}
                  </div>
                )}

                {ruleResult?.details && ruleResult.details.length > 0 && (
                  <ul className="list-disc space-y-1 pl-4 text-xs text-destructive">
                    {ruleResult.details.map((d, i) => (
                      <li key={i} className="break-words">
                        {d}
                      </li>
                    ))}
                  </ul>
                )}

                {judgeResult && (
                  <div className="rounded-lg border border-border bg-card p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        LLM Judge 红线门禁
                      </span>
                      {judgeResult.judge_model && (
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {judgeResult.judge_model}
                        </span>
                      )}
                    </div>
                    {judgeResult.redline_gates && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {[
                          {
                            label: "核心事实",
                            ok: judgeResult.redline_gates.core_fact_pass,
                          },
                          {
                            label: "例外但书",
                            ok: judgeResult.redline_gates.exception_pass,
                          },
                          {
                            label: "原文忠实",
                            ok: judgeResult.redline_gates.faithfulness_pass,
                          },
                        ].map((g) => (
                          <Badge
                            key={g.label}
                            variant="outline"
                            className={cn(
                              "font-normal",
                              g.ok
                                ? EVAL_TONE_CLASSES.passed
                                : EVAL_TONE_CLASSES.failed
                            )}
                          >
                            {g.label}：{g.ok ? "通过" : "失败"}
                          </Badge>
                        ))}
                      </div>
                    )}
                    {judgeResult.reason && (
                      <p className="mt-2.5 text-xs leading-relaxed break-words text-muted-foreground">
                        {judgeResult.reason}
                      </p>
                    )}
                    {judgeResult.unsupported_claims &&
                      judgeResult.unsupported_claims.length > 0 && (
                        <div className="mt-2 border-t border-border pt-2">
                          <div className="text-[11px] font-medium text-destructive">
                            未支撑声明
                          </div>
                          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-destructive">
                            {judgeResult.unsupported_claims.map((claim, i) => (
                              <li key={i} className="break-words">
                                {claim}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                  </div>
                )}
              </section>

              {/* 6. 原始 Trace JSON 折叠区 */}
              <section className="flex flex-col gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowRawTrace((v) => !v)}
                  className="w-fit rounded-lg px-2 text-xs text-muted-foreground"
                >
                  <AppIcon
                    icon={showRawTrace ? ArrowUp01Icon : ArrowDown01Icon}
                    tone="subtle"
                    className="size-3.5"
                  />
                  {showRawTrace ? "收起原始 Trace JSON" : "查看原始 Trace JSON"}
                </Button>
                {showRawTrace && (
                  <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-foreground">
                    {JSON.stringify(
                      { scores: detail.scores, trace_payload: detail.trace_payload },
                      null,
                      2
                    )}
                  </pre>
                )}
              </section>
            </div>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}
