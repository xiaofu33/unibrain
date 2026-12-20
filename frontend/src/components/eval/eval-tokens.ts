import type { BadCaseStatus, DiffStatus } from "@/types/api"

/**
 * 严格遵循 UI_GUIDELINES.md 2.2 节评测数据态语义色契约：
 * 浅色半透明底（8%–12%）+ 清晰深/亮文字 + 细描边（20%–30%），配齐 dark: 变体
 */
export const EVAL_TONE_CLASSES = {
  passed:
    "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300",
  regressed:
    "border-destructive/30 bg-destructive/10 text-destructive dark:border-destructive/35 dark:bg-destructive/15",
  failed:
    "border-destructive/30 bg-destructive/10 text-destructive dark:border-destructive/35 dark:bg-destructive/15",
  fixed:
    "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-300",
  high_risk:
    "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300",
  pending: "border-border bg-muted/60 text-muted-foreground",
} as const

export const DIFF_STATUS_META: Record<
  DiffStatus,
  { label: string; className: string }
> = {
  regressed: { label: "退化", className: EVAL_TONE_CLASSES.regressed },
  fixed: { label: "已修复", className: EVAL_TONE_CLASSES.fixed },
  added: { label: "新增", className: EVAL_TONE_CLASSES.high_risk },
  removed: { label: "移除", className: EVAL_TONE_CLASSES.pending },
  unchanged: { label: "持平", className: EVAL_TONE_CLASSES.pending },
}

export const BAD_CASE_STATUS_META: Record<
  BadCaseStatus,
  { label: string; className: string }
> = {
  pending: { label: "待处理", className: EVAL_TONE_CLASSES.pending },
  triaged: { label: "已归因", className: EVAL_TONE_CLASSES.high_risk },
  promoted: { label: "已入集", className: EVAL_TONE_CLASSES.passed },
  ignored: { label: "已忽略", className: EVAL_TONE_CLASSES.pending },
}

export const FAILURE_STAGE_LABELS: Record<string, string> = {
  none: "无异常",
  auth_or_hierarchy_violation: "权限/层级越界",
  reject_mismatch: "拒答不匹配",
  guardrail_violation: "护栏违例",
  retrieval_miss: "检索遗漏",
  generation_error: "生成错误",
}

export const CATEGORY_LABELS: Record<string, string> = {
  factual: "单点事实",
  conditional: "多条件计算",
  cross_ref: "跨文档引用",
  ambiguous: "意图澄清",
  multi_turn: "多轮对话",
  version_conflict: "版本冲突",
  hierarchy: "层级覆盖",
  out_of_scope: "超纲拒答",
  false_premise: "错误前提",
  security_auth: "权限隔离",
  overpromise: "防越权承诺",
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—"
  return `${(value * 100).toFixed(1)}%`
}

export function formatDeltaPercent(delta: number | null | undefined): string {
  if (delta === null || delta === undefined || Number.isNaN(delta)) return "—"
  const pct = delta * 100
  const sign = pct > 0 ? "+" : ""
  return `${sign}${pct.toFixed(1)}%`
}

export function formatLatencyMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return "—"
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`
  return `${Math.round(ms)}ms`
}

export function formatShortTime(iso?: string): string {
  if (!iso) return "—"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
}
