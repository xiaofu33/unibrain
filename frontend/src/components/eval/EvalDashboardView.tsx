import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Alert02Icon,
  BarChartIcon,
  CheckmarkCircle02Icon,
  GitBranchIcon,
  RefreshIcon,
  Search01Icon,
  Shield01Icon,
} from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { AppIcon } from "@/components/ui/app-icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { CaseDetailSheet } from "@/components/eval/CaseDetailSheet"
import {
  CATEGORY_LABELS,
  DIFF_STATUS_META,
  EVAL_TONE_CLASSES,
  FAILURE_STAGE_LABELS,
  formatDeltaPercent,
  formatLatencyMs,
  formatPercent,
  formatShortTime,
} from "@/components/eval/eval-tokens"
import { cn } from "@/lib/utils"
import { diffEvalRuns, listEvalRuns } from "@/services/api"
import type {
  DiffCaseItem,
  EvalDiffResponse,
  EvalRunSummaryItem,
} from "@/types/api"

type StatusFilter =
  | "all"
  | "regressed"
  | "failed"
  | "fixed"
  | "unchanged"
  | "added"
  | "removed"

function getRunPassRate(run: EvalRunSummaryItem): number {
  const redline = run.metrics_summary?.redline_pass_rate
  if (typeof redline === "number") return redline
  if (run.total_cases > 0) return run.passed_cases / run.total_cases
  return 0
}

/** 实验大盘与对比页（严格上下分区：上区决策控制与趋势，下区可筛选逐题 Diff 列表） */
export function EvalDashboardView() {
  const [runs, setRuns] = useState<EvalRunSummaryItem[]>([])
  const [isLoadingRuns, setIsLoadingRuns] = useState(true)
  const [datasetFilter, setDatasetFilter] = useState<string>("all")

  const [baseRunId, setBaseRunId] = useState<string>("")
  const [targetRunId, setTargetRunId] = useState<string>("")

  const [diffData, setDiffData] = useState<EvalDiffResponse | null>(null)
  const [isLoadingDiff, setIsLoadingDiff] = useState(false)

  // 下半区筛选条件
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [categoryFilter, setCategoryFilter] = useState<string>("all")
  const [onlyHighRisk, setOnlyHighRisk] = useState(false)
  const [keyword, setKeyword] = useState("")

  // 单题详情右侧抽屉
  const [selectedCase, setSelectedCase] = useState<DiffCaseItem | null>(null)

  const fetchRuns = useCallback(async () => {
    setIsLoadingRuns(true)
    try {
      const res = await listEvalRuns({ limit: 100 })
      setRuns(res.items)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载评测跑批列表失败")
    } finally {
      setIsLoadingRuns(false)
    }
  }, [])

  useEffect(() => {
    void fetchRuns()
  }, [fetchRuns])

  const datasetNames = useMemo(() => {
    const names = Array.from(
      new Set(runs.map((r) => r.dataset_name).filter(Boolean))
    )
    return names.sort()
  }, [runs])

  const visibleRuns = useMemo(() => {
    if (datasetFilter === "all") return runs
    return runs.filter((r) => r.dataset_name === datasetFilter)
  }, [runs, datasetFilter])

  // 默认自动选中同数据集下最新两次跑批作为 Target 与 Base
  useEffect(() => {
    if (visibleRuns.length === 0) {
      setTargetRunId("")
      setBaseRunId("")
      setDiffData(null)
      return
    }
    const validIds = new Set(visibleRuns.map((r) => r.run_id))
    const nextTarget = validIds.has(targetRunId)
      ? targetRunId
      : visibleRuns[0].run_id
    const sameDatasetPeer = visibleRuns.find(
      (r) =>
        r.run_id !== nextTarget &&
        r.dataset_name ===
          (visibleRuns.find((x) => x.run_id === nextTarget)?.dataset_name ?? "")
    )
    const fallbackBase =
      sameDatasetPeer?.run_id ??
      visibleRuns[1]?.run_id ??
      visibleRuns[0].run_id
    const nextBase = validIds.has(baseRunId) ? baseRunId : fallbackBase

    if (nextTarget !== targetRunId) setTargetRunId(nextTarget)
    if (nextBase !== baseRunId) setBaseRunId(nextBase)
  }, [visibleRuns, targetRunId, baseRunId])

  const fetchDiff = useCallback(async (baseId: string, targetId: string) => {
    if (!baseId || !targetId) return
    setIsLoadingDiff(true)
    try {
      const res = await diffEvalRuns({
        base_run_id: baseId,
        target_run_id: targetId,
      })
      setDiffData(res)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载实验对比失败")
    } finally {
      setIsLoadingDiff(false)
    }
  }, [])

  useEffect(() => {
    if (baseRunId && targetRunId) {
      void fetchDiff(baseRunId, targetRunId)
    }
  }, [baseRunId, targetRunId, fetchDiff])

  // 趋势图按时间正序展示最近 12 次跑批
  const trendRuns = useMemo(
    () => [...visibleRuns].slice(0, 12).reverse(),
    [visibleRuns]
  )

  const categories = useMemo(() => {
    const set = new Set((diffData?.cases ?? []).map((c) => c.category))
    return Array.from(set).sort()
  }, [diffData])

  const failedCount = useMemo(() => {
    return (diffData?.cases ?? []).filter((c) => c.target_passed === false)
      .length
  }, [diffData])

  const filteredCases = useMemo(() => {
    const items = diffData?.cases ?? []
    const q = keyword.trim().toLowerCase()

    return items.filter((item) => {
      if (statusFilter === "failed") {
        if (item.target_passed !== false) return false
      } else if (statusFilter !== "all" && item.diff_status !== statusFilter) {
        return false
      }
      if (categoryFilter !== "all" && item.category !== categoryFilter) {
        return false
      }
      if (onlyHighRisk && !item.is_high_risk) return false
      if (q) {
        const catLabel = CATEGORY_LABELS[item.category] ?? item.category
        const stageLabel =
          FAILURE_STAGE_LABELS[item.target_failure_stage ?? "none"] ?? ""
        const hit =
          item.case_id.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          catLabel.toLowerCase().includes(q) ||
          stageLabel.toLowerCase().includes(q)
        if (!hit) return false
      }
      return true
    })
  }, [diffData, statusFilter, categoryFilter, onlyHighRisk, keyword])

  const targetRun = diffData?.target_run
  const baseRun = diffData?.base_run
  const targetPassRate = targetRun ? getRunPassRate(targetRun) : null
  const basePassRate = baseRun ? getRunPassRate(baseRun) : null
  const passRateDelta =
    targetPassRate !== null && basePassRate !== null
      ? targetPassRate - basePassRate
      : null
  const meanLatency =
    targetRun?.metrics_summary?.mean_ms ??
    (targetRun && targetRun.total_cases > 0
      ? targetRun.duration_ms / targetRun.total_cases
      : null)
  const meanLatencyDelta = diffData?.metrics_delta?.mean_ms?.delta ?? null

  const statusPills: { key: StatusFilter; label: string; count: number }[] = [
    { key: "all", label: "全部", count: diffData?.cases.length ?? 0 },
    {
      key: "regressed",
      label: "退化",
      count: diffData?.summary.regressed ?? 0,
    },
    { key: "failed", label: "当前失败", count: failedCount },
    { key: "fixed", label: "已修复", count: diffData?.summary.fixed ?? 0 },
    {
      key: "unchanged",
      label: "持平",
      count: diffData?.summary.unchanged ?? 0,
    },
    { key: "added", label: "新增", count: diffData?.summary.added ?? 0 },
    { key: "removed", label: "移除", count: diffData?.summary.removed ?? 0 },
  ]

  return (
    <div className="flex h-full flex-col bg-background">
      {/* 极简通透顶栏 */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <SidebarTrigger className="size-8 rounded-lg text-muted-foreground hover:text-foreground md:hidden" />
          <h1 className="truncate text-sm font-medium text-foreground">
            实验对比
          </h1>
          {datasetNames.length > 0 && (
            <Select value={datasetFilter} onValueChange={setDatasetFilter}>
              <SelectTrigger
                size="sm"
                className="h-7 rounded-lg border-border bg-transparent px-2.5 text-xs"
              >
                <SelectValue placeholder="数据集" />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value="all">全部数据集</SelectItem>
                {datasetNames.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isLoadingRuns || isLoadingDiff}
          onClick={() => {
            void fetchRuns()
            if (baseRunId && targetRunId) {
              void fetchDiff(baseRunId, targetRunId)
            }
          }}
          className="rounded-lg"
        >
          <AppIcon icon={RefreshIcon} data-icon="inline-start" />
          刷新
        </Button>
      </header>

      {/* 单滚动主体内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
          {isLoadingRuns ? (
            <div className="flex flex-col gap-4">
              <Skeleton className="h-14 w-full rounded-xl" />
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-24 w-full rounded-xl" />
                ))}
              </div>
              <Skeleton className="h-64 w-full rounded-xl" />
            </div>
          ) : visibleRuns.length === 0 ? (
            <div className="rounded-xl border border-border bg-card">
              <Empty className="border-0 py-16">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <AppIcon icon={BarChartIcon} tone="subtle" />
                  </EmptyMedia>
                  <EmptyTitle className="text-base">暂无评测记录</EmptyTitle>
                  <EmptyDescription className="text-xs">
                    运行离线评测或通过 CLI 导入历史报告后即可对比
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <>
              {/* ==================== 上半区：实验控制与核心态势 ==================== */}
              <section className="flex flex-col gap-4">
                {/* 实验切换控制条 */}
                <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 text-xs text-muted-foreground">
                        Base
                      </span>
                      <Select value={baseRunId} onValueChange={setBaseRunId}>
                        <SelectTrigger
                          size="sm"
                          className="h-8 w-[240px] rounded-lg font-mono text-xs sm:w-[270px]"
                        >
                          <SelectValue placeholder="选择基准 Run" />
                        </SelectTrigger>
                        <SelectContent position="popper" align="start">
                          {visibleRuns.map((r) => (
                            <SelectItem key={r.run_id} value={r.run_id}>
                              <span className="font-mono text-xs">
                                {r.run_id}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {r.dataset_name} · {formatShortTime(r.created_at)}
                              </span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <span className="text-xs text-muted-foreground">→</span>

                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 text-xs text-muted-foreground">
                        Target
                      </span>
                      <Select
                        value={targetRunId}
                        onValueChange={setTargetRunId}
                      >
                        <SelectTrigger
                          size="sm"
                          className="h-8 w-[240px] rounded-lg font-mono text-xs sm:w-[270px]"
                        >
                          <SelectValue placeholder="选择目标 Run" />
                        </SelectTrigger>
                        <SelectContent position="popper" align="start">
                          {visibleRuns.map((r) => (
                            <SelectItem key={r.run_id} value={r.run_id}>
                              <span className="font-mono text-xs">
                                {r.run_id}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {r.dataset_name} · {formatShortTime(r.created_at)}
                              </span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {/* 元信息胶囊：dataset_name / dataset_hash / git_commit */}
                    {targetRun && (
                      <div className="ml-auto flex flex-wrap items-center gap-1.5">
                        <Badge variant="secondary" className="font-normal">
                          {targetRun.dataset_name}
                        </Badge>
                        {targetRun.dataset_hash && (
                          <Badge
                            variant="outline"
                            title={`dataset_hash: ${targetRun.dataset_hash}`}
                            className="font-mono text-[11px] font-normal tabular-nums text-muted-foreground"
                          >
                            #{targetRun.dataset_hash.slice(0, 8)}
                          </Badge>
                        )}
                        {targetRun.git_commit && (
                          <Badge
                            variant="outline"
                            className="gap-1 font-mono text-[11px] font-normal text-muted-foreground"
                          >
                            <AppIcon
                              icon={GitBranchIcon}
                              tone="subtle"
                              className="size-3"
                            />
                            {targetRun.git_commit.slice(0, 7)}
                          </Badge>
                        )}
                      </div>
                    )}
                  </div>

                  {/* dataset_hash 不一致克制提示 */}
                  {diffData && !diffData.dataset_hash_matched && (
                    <div
                      className={cn(
                        "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
                        EVAL_TONE_CLASSES.high_risk
                      )}
                    >
                      <AppIcon icon={Alert02Icon} className="size-3.5 shrink-0" />
                      <span className="min-w-0 truncate">
                        {diffData.dataset_hash_warning ||
                          "Base 与 Target 的 dataset_hash 不一致，请谨慎解读指标变化。"}
                      </span>
                    </div>
                  )}
                </div>

                {/* 4 张核心 KPI 指标卡 */}
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <Card size="sm" className="rounded-xl py-3.5 shadow-none">
                    <CardContent className="flex flex-col gap-1 px-4">
                      <span className="text-xs text-muted-foreground">
                        总通过率
                      </span>
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                          {formatPercent(targetPassRate)}
                        </span>
                        {passRateDelta !== null && (
                          <span
                            className={cn(
                              "font-mono text-xs font-medium tabular-nums",
                              passRateDelta > 0
                                ? "text-emerald-700 dark:text-emerald-300"
                                : passRateDelta < 0
                                  ? "text-destructive"
                                  : "text-muted-foreground"
                            )}
                          >
                            {formatDeltaPercent(passRateDelta)}
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {targetRun
                          ? `${targetRun.passed_cases} / ${targetRun.total_cases}`
                          : "—"}
                      </span>
                    </CardContent>
                  </Card>

                  <Card size="sm" className="rounded-xl py-3.5 shadow-none">
                    <CardContent className="flex flex-col gap-1 px-4">
                      <span className="text-xs text-muted-foreground">
                        高危红线失败
                      </span>
                      <div className="flex items-baseline gap-2">
                        <span
                          className={cn(
                            "font-mono text-2xl font-semibold tracking-tight tabular-nums",
                            (targetRun?.high_risk_failed_count ?? 0) > 0
                              ? "text-destructive"
                              : "text-foreground"
                          )}
                        >
                          {targetRun?.high_risk_failed_count ?? 0}
                        </span>
                        <Badge
                          variant="outline"
                          className={cn(
                            "font-normal",
                            (targetRun?.high_risk_failed_count ?? 0) === 0
                              ? EVAL_TONE_CLASSES.passed
                              : EVAL_TONE_CLASSES.failed
                          )}
                        >
                          {(targetRun?.high_risk_failed_count ?? 0) === 0
                            ? "零违例"
                            : "阻断"}
                        </Badge>
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        Base: {baseRun?.high_risk_failed_count ?? 0}
                      </span>
                    </CardContent>
                  </Card>

                  <Card size="sm" className="rounded-xl py-3.5 shadow-none">
                    <CardContent className="flex flex-col gap-1 px-4">
                      <span className="text-xs text-muted-foreground">
                        CI 门禁结论
                      </span>
                      <div className="mt-1 flex items-center gap-2">
                        <Badge
                          variant="outline"
                          className={cn(
                            "gap-1 px-2.5 py-0.5 text-xs font-medium",
                            targetRun?.gate_passed
                              ? EVAL_TONE_CLASSES.passed
                              : EVAL_TONE_CLASSES.failed
                          )}
                        >
                          <AppIcon
                            icon={
                              targetRun?.gate_passed
                                ? CheckmarkCircle02Icon
                                : Shield01Icon
                            }
                            className="size-3.5"
                          />
                          {targetRun?.gate_passed ? "PASS" : "BLOCKED"}
                        </Badge>
                      </div>
                      <span className="truncate font-mono text-[11px] tabular-nums text-muted-foreground">
                        {targetRun?.gate_violations.length
                          ? `${targetRun.gate_violations.length} 项阻断`
                          : "全部通过"}
                      </span>
                    </CardContent>
                  </Card>

                  <Card size="sm" className="rounded-xl py-3.5 shadow-none">
                    <CardContent className="flex flex-col gap-1 px-4">
                      <span className="text-xs text-muted-foreground">
                        单题平均耗时
                      </span>
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                          {formatLatencyMs(meanLatency)}
                        </span>
                        {meanLatencyDelta !== null && (
                          <span
                            className={cn(
                              "font-mono text-xs font-medium tabular-nums",
                              meanLatencyDelta <= 0
                                ? "text-emerald-700 dark:text-emerald-300"
                                : "text-amber-700 dark:text-amber-300"
                            )}
                          >
                            {meanLatencyDelta > 0 ? "+" : ""}
                            {Math.round(meanLatencyDelta)}ms
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        P95:{" "}
                        {formatLatencyMs(targetRun?.metrics_summary?.p95_ms)}
                      </span>
                    </CardContent>
                  </Card>
                </div>

                {/* 极简历史趋势条（点击切换 Target，按住 Shift 点击切换 Base） */}
                {trendRuns.length > 1 && (
                  <div className="rounded-xl border border-border bg-card px-4 py-3">
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        近期跑批通过率趋势
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        最近 {trendRuns.length} 次 · 点击设 Target / Shift+点击设
                        Base
                      </span>
                    </div>
                    <div className="flex h-20 items-end gap-1.5">
                      {trendRuns.map((r) => {
                        const rate = getRunPassRate(r)
                        const pct = Math.max(8, Math.round(rate * 100))
                        const isTarget = r.run_id === targetRunId
                        const isBase = r.run_id === baseRunId
                        return (
                          <button
                            key={r.run_id}
                            type="button"
                            title={`${r.run_id} (${r.dataset_name}) · ${formatPercent(rate)} · ${r.gate_passed ? "PASS" : "BLOCKED"}`}
                            onClick={(e) => {
                              if (e.shiftKey) {
                                setBaseRunId(r.run_id)
                              } else {
                                setTargetRunId(r.run_id)
                              }
                            }}
                            className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1 rounded-md px-0.5 py-1 transition-colors hover:bg-accent/50"
                          >
                            <span className="font-mono text-[10px] tabular-nums text-muted-foreground group-hover:text-foreground">
                              {Math.round(rate * 100)}%
                            </span>
                            <div className="flex w-full flex-1 items-end">
                              <div
                                style={{ height: `${pct}%` }}
                                className={cn(
                                  "w-full rounded-sm border transition-all",
                                  r.gate_passed
                                    ? "border-emerald-500/30 bg-emerald-500/20 group-hover:bg-emerald-500/35 dark:border-emerald-400/30 dark:bg-emerald-400/20"
                                    : "border-destructive/30 bg-destructive/15 group-hover:bg-destructive/30",
                                  isTarget && "ring-2 ring-foreground/60",
                                  isBase &&
                                    !isTarget &&
                                    "ring-1 ring-muted-foreground/60"
                                )}
                              />
                            </div>
                            <span className="w-full truncate text-center font-mono text-[10px] tabular-nums text-muted-foreground">
                              {isTarget
                                ? "T"
                                : isBase
                                  ? "B"
                                  : r.created_at.slice(5, 10)}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </section>

              {/* ==================== 下半区：可筛选逐题 Diff 列表 ==================== */}
              <section className="flex flex-col gap-3">
                {/* 紧凑筛选条 */}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {statusPills.map((pill) => {
                      const active = statusFilter === pill.key
                      return (
                        <Button
                          key={pill.key}
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => setStatusFilter(pill.key)}
                          className={cn(
                            "h-7 rounded-full border px-2.5 text-xs font-normal",
                            active
                              ? "border-foreground/20 bg-accent text-foreground"
                              : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                          )}
                        >
                          <span>{pill.label}</span>
                          <span className="font-mono text-[11px] tabular-nums opacity-75">
                            {pill.count}
                          </span>
                        </Button>
                      )
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={categoryFilter}
                      onValueChange={setCategoryFilter}
                    >
                      <SelectTrigger
                        size="sm"
                        className="h-8 w-36 rounded-lg text-xs"
                      >
                        <SelectValue placeholder="场景分类" />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectItem value="all">全部场景</SelectItem>
                        {categories.map((cat) => (
                          <SelectItem key={cat} value={cat}>
                            {CATEGORY_LABELS[cat] ?? cat}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Button
                      type="button"
                      variant={onlyHighRisk ? "secondary" : "outline"}
                      size="sm"
                      onClick={() => setOnlyHighRisk((v) => !v)}
                      className={cn(
                        "h-8 rounded-lg text-xs font-normal",
                        onlyHighRisk && EVAL_TONE_CLASSES.high_risk
                      )}
                    >
                      仅高危
                    </Button>

                    <div className="relative w-48">
                      <AppIcon
                        icon={Search01Icon}
                        tone="subtle"
                        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        value={keyword}
                        onChange={(e) => setKeyword(e.target.value)}
                        placeholder="搜索 case_id / 分类"
                        className="h-8 rounded-lg pl-8 text-xs"
                      />
                    </div>
                  </div>
                </div>

                {/* 逐题 Diff 数据表格 */}
                <div className="overflow-hidden rounded-xl border border-border bg-card">
                  {isLoadingDiff ? (
                    <div className="flex flex-col gap-2.5 p-4">
                      {Array.from({ length: 6 }).map((_, idx) => (
                        <Skeleton key={idx} className="h-10 w-full rounded-lg" />
                      ))}
                    </div>
                  ) : filteredCases.length === 0 ? (
                    <Empty className="border-0 py-14">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <AppIcon icon={BarChartIcon} tone="subtle" />
                        </EmptyMedia>
                        <EmptyTitle className="text-base">
                          无匹配对比用例
                        </EmptyTitle>
                        <EmptyDescription className="text-xs">
                          调整筛选条件以查看其他用例
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    <Table className="table-fixed">
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="h-10 w-[28%] text-xs text-muted-foreground">
                            Case ID
                          </TableHead>
                          <TableHead className="h-10 w-[14%] text-xs text-muted-foreground">
                            场景
                          </TableHead>
                          <TableHead className="h-10 w-[12%] text-xs text-muted-foreground">
                            Diff 状态
                          </TableHead>
                          <TableHead className="h-10 w-[14%] text-xs text-muted-foreground">
                            Base → Target
                          </TableHead>
                          <TableHead className="h-10 w-[18%] text-xs text-muted-foreground">
                            失败阶段
                          </TableHead>
                          <TableHead className="h-10 w-[14%] text-right text-xs text-muted-foreground">
                            耗时 / Delta
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredCases.map((item) => {
                          const isAlertRow =
                            item.diff_status === "regressed" ||
                            item.target_passed === false
                          const stage =
                            item.target_failure_stage ??
                            item.base_failure_stage ??
                            "none"
                          return (
                            <TableRow
                              key={item.case_id}
                              onClick={() => setSelectedCase(item)}
                              className={cn(
                                "cursor-pointer",
                                isAlertRow &&
                                  "bg-destructive/[0.04] hover:bg-destructive/[0.08]"
                              )}
                            >
                              <TableCell className="overflow-hidden py-2.5">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span
                                    className="truncate font-mono text-xs font-medium text-foreground"
                                    title={item.case_id}
                                  >
                                    {item.case_id}
                                  </span>
                                  {item.is_high_risk && (
                                    <Badge
                                      variant="outline"
                                      className={cn(
                                        "shrink-0 px-1.5 text-[10px] font-normal",
                                        EVAL_TONE_CLASSES.high_risk
                                      )}
                                    >
                                      高危
                                    </Badge>
                                  )}
                                </div>
                              </TableCell>

                              <TableCell className="overflow-hidden py-2.5">
                                <span
                                  className="block truncate text-xs text-muted-foreground"
                                  title={item.category}
                                >
                                  {CATEGORY_LABELS[item.category] ??
                                    item.category}
                                </span>
                              </TableCell>

                              <TableCell className="py-2.5">
                                <Badge
                                  variant="outline"
                                  className={cn(
                                    "font-normal",
                                    DIFF_STATUS_META[item.diff_status].className
                                  )}
                                >
                                  {DIFF_STATUS_META[item.diff_status].label}
                                </Badge>
                              </TableCell>

                              <TableCell className="py-2.5">
                                <div className="flex items-center gap-1 font-mono text-xs tabular-nums">
                                  <span
                                    className={cn(
                                      item.base_passed === true
                                        ? "text-emerald-700 dark:text-emerald-300"
                                        : item.base_passed === false
                                          ? "text-destructive"
                                          : "text-muted-foreground"
                                    )}
                                  >
                                    {item.base_passed === null
                                      ? "—"
                                      : item.base_passed
                                        ? "PASS"
                                        : "FAIL"}
                                  </span>
                                  <span className="text-muted-foreground">→</span>
                                  <span
                                    className={cn(
                                      item.target_passed === true
                                        ? "text-emerald-700 dark:text-emerald-300"
                                        : item.target_passed === false
                                          ? "text-destructive"
                                          : "text-muted-foreground"
                                    )}
                                  >
                                    {item.target_passed === null
                                      ? "—"
                                      : item.target_passed
                                        ? "PASS"
                                        : "FAIL"}
                                  </span>
                                </div>
                              </TableCell>

                              <TableCell className="overflow-hidden py-2.5">
                                <span
                                  className={cn(
                                    "block truncate text-xs",
                                    stage !== "none"
                                      ? "text-destructive"
                                      : "text-muted-foreground"
                                  )}
                                  title={stage}
                                >
                                  {FAILURE_STAGE_LABELS[stage] ?? stage}
                                </span>
                              </TableCell>

                              <TableCell className="py-2.5 text-right font-mono text-xs tabular-nums">
                                <div className="flex flex-col items-end">
                                  <span className="text-foreground">
                                    {formatLatencyMs(
                                      item.target_latency_ms ??
                                        item.base_latency_ms
                                    )}
                                  </span>
                                  {item.latency_delta_ms !== null && (
                                    <span
                                      className={cn(
                                        "text-[11px]",
                                        item.latency_delta_ms <= 0
                                          ? "text-emerald-700 dark:text-emerald-300"
                                          : "text-muted-foreground"
                                      )}
                                    >
                                      {item.latency_delta_ms > 0 ? "+" : ""}
                                      {Math.round(item.latency_delta_ms)}ms
                                    </span>
                                  )}
                                </div>
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      {/* 单题详情右侧滑出抽屉 */}
      <CaseDetailSheet
        open={Boolean(selectedCase)}
        onOpenChange={(open) => {
          if (!open) setSelectedCase(null)
        }}
        diffCase={selectedCase}
        baseRunId={baseRunId}
        targetRunId={targetRunId}
      />
    </div>
  )
}
