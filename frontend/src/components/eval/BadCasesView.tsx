import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  Copy01Icon,
  InboxIcon,
  RefreshIcon,
  Search01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { AppIcon } from "@/components/ui/app-icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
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
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import {
  BAD_CASE_STATUS_META,
  formatShortTime,
} from "@/components/eval/eval-tokens"
import { cn } from "@/lib/utils"
import {
  createBadCase,
  exportBadCaseJsonl,
  getBadCaseDetail,
  listBadCases,
  updateBadCase,
} from "@/services/api"
import type {
  BadCaseDetailResponse,
  BadCaseListItem,
  BadCaseSource,
  BadCaseStatus,
} from "@/types/api"

const REASON_OPTIONS = [
  "检索遗漏",
  "引用不准",
  "回答幻觉",
  "制度已过时",
  "表述不清",
  "越权",
  "超纲",
  "other",
] as const

const SOURCE_LABELS: Record<string, string> = {
  chat_feedback: "线上点踩",
  manual: "人工录入",
}

const ALLOWED_NEXT_STATUS: Record<BadCaseStatus, BadCaseStatus[]> = {
  pending: ["pending", "triaged", "promoted", "ignored"],
  triaged: ["triaged", "pending", "promoted", "ignored"],
  promoted: ["promoted", "triaged"],
  ignored: ["ignored", "triaged", "pending"],
}

/** Bad Case 收件箱（筛选列表 + 右侧流转抽屉 + 一键复制标准 JSONL） */
export function BadCasesView() {
  const [items, setItems] = useState<BadCaseListItem[]>([])
  const [total, setTotal] = useState(0)
  const [isLoading, setIsLoading] = useState(true)

  // 筛选条件
  const [statusFilter, setStatusFilter] = useState<BadCaseStatus | "all">("all")
  const [sourceFilter, setSourceFilter] = useState<BadCaseSource | "all">("all")
  const [keyword, setKeyword] = useState("")

  // 详情与流转抽屉
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [detail, setDetail] = useState<BadCaseDetailResponse | null>(null)
  const [isLoadingDetail, setIsLoadingDetail] = useState(false)
  const [editStatus, setEditStatus] = useState<BadCaseStatus>("pending")
  const [editReason, setEditReason] = useState("")
  const [editNotes, setEditNotes] = useState("")
  const [editPromotedId, setEditPromotedId] = useState("")
  const [isSaving, setIsSaving] = useState(false)
  const [showTraceJson, setShowTraceJson] = useState(false)
  const [copiedJsonlId, setCopiedJsonlId] = useState<number | null>(null)

  // 人工录入抽屉
  const [createOpen, setCreateOpen] = useState(false)
  const [newQuery, setNewQuery] = useState("")
  const [newAnswer, setNewAnswer] = useState("")
  const [newNotes, setNewNotes] = useState("")
  const [newReason, setNewReason] = useState("检索遗漏")
  const [isCreating, setIsCreating] = useState(false)

  const fetchList = useCallback(async () => {
    setIsLoading(true)
    try {
      const res = await listBadCases({
        status: statusFilter === "all" ? undefined : statusFilter,
        source: sourceFilter === "all" ? undefined : sourceFilter,
        limit: 100,
      })
      setItems(res.items)
      setTotal(res.total)
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "加载 Bad Case 列表失败"
      )
    } finally {
      setIsLoading(false)
    }
  }, [statusFilter, sourceFilter])

  useEffect(() => {
    void fetchList()
  }, [fetchList])

  const openDetail = useCallback(async (id: number) => {
    setSelectedId(id)
    setShowTraceJson(false)
    setIsLoadingDetail(true)
    try {
      const res = await getBadCaseDetail(id)
      setDetail(res)
      setEditStatus(res.status)
      setEditReason(res.reason_category)
      setEditNotes(res.expected_notes)
      setEditPromotedId(res.promoted_case_id ?? "")
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "加载 Bad Case 详情失败"
      )
      setSelectedId(null)
    } finally {
      setIsLoadingDetail(false)
    }
  }, [])

  const handleSave = async () => {
    if (!detail) return
    setIsSaving(true)
    try {
      const updated = await updateBadCase(detail.id, {
        status: editStatus,
        reason_category: editReason,
        expected_notes: editNotes,
        promoted_case_id: editPromotedId,
      })
      setDetail(updated)
      setItems((prev) =>
        prev.map((item) =>
          item.id === updated.id
            ? {
                ...item,
                status: updated.status,
                reason_category: updated.reason_category,
                expected_notes: updated.expected_notes,
                promoted_case_id: updated.promoted_case_id,
                updated_at: updated.updated_at,
              }
            : item
        )
      )
      toast.success("已更新 Bad Case 状态")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新失败")
    } finally {
      setIsSaving(false)
    }
  }

  const handleCopyJsonl = async (id: number) => {
    try {
      const res = await exportBadCaseJsonl(id)
      await navigator.clipboard.writeText(res.jsonl)
      setCopiedJsonlId(id)
      toast.success(`已复制 ${res.case_id} 标准 JSONL`)
      setTimeout(
        () => setCopiedJsonlId((curr) => (curr === id ? null : curr)),
        1800
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "导出 JSONL 失败")
    }
  }

  const handleCreateManual = async () => {
    const q = newQuery.trim()
    if (!q) {
      toast.error("请输入用户提问")
      return
    }
    setIsCreating(true)
    try {
      await createBadCase({
        query: q,
        answer: newAnswer.trim(),
        expected_notes: newNotes.trim(),
        reason_category: newReason,
        source: "manual",
      })
      toast.success("已录入 Bad Case")
      setCreateOpen(false)
      setNewQuery("")
      setNewAnswer("")
      setNewNotes("")
      setNewReason("检索遗漏")
      void fetchList()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "录入失败")
    } finally {
      setIsCreating(false)
    }
  }

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (item) =>
        item.query.toLowerCase().includes(q) ||
        item.reason_category.toLowerCase().includes(q) ||
        (item.promoted_case_id ?? "").toLowerCase().includes(q)
    )
  }, [items, keyword])

  const statusTabs: { key: BadCaseStatus | "all"; label: string }[] = [
    { key: "all", label: "全部" },
    { key: "pending", label: "待处理" },
    { key: "triaged", label: "已归因" },
    { key: "promoted", label: "已入集" },
    { key: "ignored", label: "已忽略" },
  ]

  const allowedStatuses = detail
    ? ALLOWED_NEXT_STATUS[detail.status]
    : (["pending", "triaged", "promoted", "ignored"] as BadCaseStatus[])

  return (
    <div className="flex h-full flex-col bg-background">
      {/* 极简通透顶栏 */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 px-4">
        <div className="flex items-center gap-2">
          <SidebarTrigger className="size-8 rounded-lg text-muted-foreground hover:text-foreground md:hidden" />
          <h1 className="text-sm font-medium text-foreground">
            Bad Case 收件箱
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isLoading}
            onClick={() => void fetchList()}
            className="rounded-lg"
          >
            <AppIcon icon={RefreshIcon} data-icon="inline-start" />
            刷新
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setCreateOpen(true)}
            className="rounded-lg"
          >
            <AppIcon icon={Add01Icon} data-icon="inline-start" />
            录入 Case
          </Button>
        </div>
      </header>

      {/* 单滚动主体内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
          {/* 紧凑筛选条 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {statusTabs.map((tab) => {
                const active = statusFilter === tab.key
                return (
                  <Button
                    key={tab.key}
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setStatusFilter(tab.key)}
                    className={cn(
                      "h-7 rounded-full border px-2.5 text-xs font-normal",
                      active
                        ? "border-foreground/20 bg-accent text-foreground"
                        : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                    )}
                  >
                    {tab.label}
                  </Button>
                )
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={sourceFilter}
                onValueChange={(v) =>
                  setSourceFilter(v as BadCaseSource | "all")
                }
              >
                <SelectTrigger size="sm" className="h-8 w-32 rounded-lg text-xs">
                  <SelectValue placeholder="来源" />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectItem value="all">全部来源</SelectItem>
                  <SelectItem value="chat_feedback">线上点踩</SelectItem>
                  <SelectItem value="manual">人工录入</SelectItem>
                </SelectContent>
              </Select>

              <div className="relative w-52">
                <AppIcon
                  icon={Search01Icon}
                  tone="subtle"
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="搜索提问 / 原因 / case_id"
                  className="h-8 rounded-lg pl-8 text-xs"
                />
              </div>

              <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                共 {total} 条
              </span>
            </div>
          </div>

          {/* 数据表格 */}
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            {isLoading ? (
              <div className="flex flex-col gap-2.5 p-4">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-10 w-full rounded-lg" />
                ))}
              </div>
            ) : filteredItems.length === 0 ? (
              <Empty className="border-0 py-16">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <AppIcon icon={InboxIcon} tone="subtle" />
                  </EmptyMedia>
                  <EmptyTitle className="text-base">暂无 Bad Case</EmptyTitle>
                  <EmptyDescription className="text-xs">
                    对话点踩反馈或人工录入后将自动汇聚至此
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-10 w-[38%] text-xs text-muted-foreground">
                      提问摘要
                    </TableHead>
                    <TableHead className="h-10 w-[13%] text-xs text-muted-foreground">
                      原因分类
                    </TableHead>
                    <TableHead className="h-10 w-[10%] text-xs text-muted-foreground">
                      来源
                    </TableHead>
                    <TableHead className="h-10 w-[10%] text-xs text-muted-foreground">
                      状态
                    </TableHead>
                    <TableHead className="h-10 w-[13%] text-xs text-muted-foreground">
                      Case ID
                    </TableHead>
                    <TableHead className="h-10 w-[10%] text-xs text-muted-foreground">
                      时间
                    </TableHead>
                    <TableHead className="h-10 w-[6%] text-right text-xs text-muted-foreground">
                      导出
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredItems.map((item) => {
                    const statusMeta =
                      BAD_CASE_STATUS_META[item.status] ??
                      BAD_CASE_STATUS_META.pending
                    return (
                      <TableRow
                        key={item.id}
                        onClick={() => void openDetail(item.id)}
                        className="cursor-pointer"
                      >
                        <TableCell className="overflow-hidden py-2.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                              #{item.id}
                            </span>
                            <span
                              className="truncate text-sm text-foreground"
                              title={item.query}
                            >
                              {item.query}
                            </span>
                          </div>
                        </TableCell>

                        <TableCell className="overflow-hidden py-2.5">
                          <Badge
                            variant="secondary"
                            className="max-w-full truncate font-normal"
                          >
                            {item.reason_category}
                          </Badge>
                        </TableCell>

                        <TableCell className="py-2.5 text-xs text-muted-foreground">
                          {SOURCE_LABELS[item.source] ?? item.source}
                        </TableCell>

                        <TableCell className="py-2.5">
                          <Badge
                            variant="outline"
                            className={cn("font-normal", statusMeta.className)}
                          >
                            {statusMeta.label}
                          </Badge>
                        </TableCell>

                        <TableCell className="overflow-hidden py-2.5">
                          <span
                            className="block truncate font-mono text-xs tabular-nums text-muted-foreground"
                            title={item.promoted_case_id ?? ""}
                          >
                            {item.promoted_case_id || "—"}
                          </span>
                        </TableCell>

                        <TableCell className="py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                          {formatShortTime(item.created_at)}
                        </TableCell>

                        <TableCell className="py-2.5 text-right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label="复制 JSONL"
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleCopyJsonl(item.id)
                            }}
                            className="rounded-lg text-muted-foreground hover:text-foreground"
                          >
                            <AppIcon
                              icon={Copy01Icon}
                              altIcon={Tick02Icon}
                              showAlt={copiedJsonlId === item.id}
                              tone={
                                copiedJsonlId === item.id ? "strong" : "subtle"
                              }
                              className="size-3.5"
                            />
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </div>
        </div>
      </div>

      {/* 单条 Bad Case 详情与流转抽屉 */}
      <Sheet
        open={selectedId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedId(null)
            setDetail(null)
          }
        }}
      >
        <SheetContent
          side="right"
          className="w-[min(94vw,640px)] gap-0 overflow-hidden p-0 sm:max-w-xl"
        >
          <SheetHeader className="border-b border-border px-5 py-4 pr-12">
            <div className="flex items-center gap-2">
              <SheetTitle className="font-mono text-sm font-semibold tabular-nums">
                Bad Case #{selectedId}
              </SheetTitle>
              {detail && (
                <Badge
                  variant="outline"
                  className={cn(
                    "font-normal",
                    BAD_CASE_STATUS_META[detail.status].className
                  )}
                >
                  {BAD_CASE_STATUS_META[detail.status].label}
                </Badge>
              )}
              {detail && (
                <span className="ml-auto font-mono text-xs tabular-nums text-muted-foreground">
                  {formatShortTime(detail.created_at)}
                </span>
              )}
            </div>
          </SheetHeader>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {isLoadingDetail ? (
              <div className="flex flex-col gap-3">
                <Skeleton className="h-16 w-full rounded-lg" />
                <Skeleton className="h-24 w-full rounded-lg" />
                <Skeleton className="h-28 w-full rounded-lg" />
              </div>
            ) : detail ? (
              <div className="flex flex-col gap-4">
                {/* 现场提问与回答 */}
                <div className="rounded-lg border border-border bg-muted/40 p-3">
                  <div className="text-[11px] text-muted-foreground">
                    用户提问
                  </div>
                  <p className="mt-1 text-sm leading-relaxed break-words text-foreground">
                    {detail.query}
                  </p>
                </div>

                {detail.answer && (
                  <div className="rounded-lg border border-border bg-card p-3">
                    <div className="text-[11px] text-muted-foreground">
                      模型回答
                    </div>
                    <p className="mt-1 max-h-48 overflow-y-auto text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                      {detail.answer}
                    </p>
                  </div>
                )}

                {/* Trace 快照 */}
                {detail.has_trace && (
                  <div className="flex flex-col gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowTraceJson((v) => !v)}
                      className="w-fit rounded-lg px-2 text-xs text-muted-foreground"
                    >
                      <AppIcon
                        icon={showTraceJson ? ArrowUp01Icon : ArrowDown01Icon}
                        tone="subtle"
                        className="size-3.5"
                      />
                      {showTraceJson ? "收起 Trace 快照" : "查看 Trace 快照"}
                    </Button>
                    {showTraceJson && (
                      <pre className="max-h-56 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-foreground">
                        {JSON.stringify(detail.trace_snapshot, null, 2)}
                      </pre>
                    )}
                  </div>
                )}

                <Separator />

                {/* 状态机与归因编辑表单 */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs text-muted-foreground">
                      处理状态
                    </label>
                    <Select
                      value={editStatus}
                      onValueChange={(v) => setEditStatus(v as BadCaseStatus)}
                    >
                      <SelectTrigger className="h-9 w-full rounded-lg text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        {allowedStatuses.map((st) => (
                          <SelectItem key={st} value={st}>
                            {BAD_CASE_STATUS_META[st].label} ({st})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs text-muted-foreground">
                      原因分类
                    </label>
                    <Select value={editReason} onValueChange={setEditReason}>
                      <SelectTrigger className="h-9 w-full rounded-lg text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        {REASON_OPTIONS.map((r) => (
                          <SelectItem key={r} value={r}>
                            {r}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs text-muted-foreground">
                    期望答案 / 归因备注
                  </label>
                  <Textarea
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder="填写正确制度结论或排查备注"
                    rows={4}
                    className="rounded-lg text-xs"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs text-muted-foreground">
                    Promoted Case ID（合入黄金集后回填）
                  </label>
                  <Input
                    value={editPromotedId}
                    onChange={(e) => setEditPromotedId(e.target.value)}
                    placeholder="如 golden_bc_001"
                    className="h-9 rounded-lg font-mono text-xs"
                  />
                </div>
              </div>
            ) : null}
          </div>

          {detail && (
            <SheetFooter className="flex-row items-center justify-between gap-2 border-t border-border px-5 py-3.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleCopyJsonl(detail.id)}
                className="rounded-lg"
              >
                <AppIcon
                  icon={Copy01Icon}
                  altIcon={Tick02Icon}
                  showAlt={copiedJsonlId === detail.id}
                  data-icon="inline-start"
                />
                复制 JSONL
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={isSaving}
                onClick={() => void handleSave()}
                className="rounded-lg"
              >
                {isSaving && <Spinner data-icon="inline-start" />}
                保存变更
              </Button>
            </SheetFooter>
          )}
        </SheetContent>
      </Sheet>

      {/* 人工录入 Bad Case 抽屉 */}
      <Sheet open={createOpen} onOpenChange={setCreateOpen}>
        <SheetContent
          side="right"
          className="w-[min(94vw,520px)] gap-0 overflow-hidden p-0 sm:max-w-lg"
        >
          <SheetHeader className="border-b border-border px-5 py-4 pr-12">
            <SheetTitle className="text-sm font-semibold">
              人工录入 Bad Case
            </SheetTitle>
          </SheetHeader>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs text-muted-foreground">
                  用户提问 *
                </label>
                <Textarea
                  value={newQuery}
                  onChange={(e) => setNewQuery(e.target.value)}
                  placeholder="输入触发问题的原始提问"
                  rows={3}
                  className="rounded-lg text-xs"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs text-muted-foreground">
                  原因分类
                </label>
                <Select value={newReason} onValueChange={setNewReason}>
                  <SelectTrigger className="h-9 w-full rounded-lg text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {REASON_OPTIONS.map((r) => (
                      <SelectItem key={r} value={r}>
                        {r}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs text-muted-foreground">
                  当前回答（可选）
                </label>
                <Textarea
                  value={newAnswer}
                  onChange={(e) => setNewAnswer(e.target.value)}
                  placeholder="粘贴模型生成的错误回答"
                  rows={3}
                  className="rounded-lg text-xs"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs text-muted-foreground">
                  期望答案 / 备注（可选）
                </label>
                <Textarea
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder="填写期望结论与涉及条款"
                  rows={3}
                  className="rounded-lg text-xs"
                />
              </div>
            </div>
          </div>

          <SheetFooter className="flex-row justify-end gap-2 border-t border-border px-5 py-3.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setCreateOpen(false)}
              className="rounded-lg"
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isCreating || !newQuery.trim()}
              onClick={() => void handleCreateManual()}
              className="rounded-lg"
            >
              {isCreating && <Spinner data-icon="inline-start" />}
              提交录入
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  )
}
