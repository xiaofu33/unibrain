import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertCircleIcon,
  Archive02Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Delete02Icon,
  File02Icon,
  FolderLibraryIcon,
  GitBranchIcon,
  RefreshIcon,
  Search01Icon,
  UndoIcon,
  Upload04Icon,
  ViewIcon,
} from "@hugeicons/core-free-icons"
import { AppIcon } from "@/components/ui/app-icon"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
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
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Sheet,
  SheetContent,
  SheetDescription,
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
import { PdfPreviewPanel } from "@/components/chat/PdfPreviewPanel"
import { cn } from "@/lib/utils"
import {
  deleteDocument,
  deprecateDocumentVersion,
  getDocumentPreviewUrl,
  getDocumentVersions,
  listIngestionTasks,
  publishDocument,
  rollbackDocumentVersion,
} from "@/services/api"
import type {
  DocumentInfo,
  IngestionTaskInfo,
  PreviewTarget,
} from "@/types/api"

interface DocumentsViewProps {
  documents: DocumentInfo[]
  isLoading: boolean
  onRefresh: () => Promise<void>
}

const ACTIVE_TASK_STATUSES = new Set([
  "pending",
  "parsing",
  "embedding",
  "indexing",
  "switching",
])

function getTaskStageLabel(status: string): string {
  switch (status) {
    case "pending":
      return "排队等待 Worker"
    case "parsing":
      return "版面解析与增强"
    case "embedding":
      return "向量化编码中"
    case "indexing":
      return "影子写入双库"
    case "switching":
      return "蓝绿原子切换"
    case "completed":
      return "已生效"
    case "failed":
      return "处理失败"
    default:
      return status
  }
}

function getEventTypeLabel(eventType: string): string {
  switch (eventType) {
    case "DOC_PUBLISHED":
      return "发布"
    case "DOC_ROLLBACK":
      return "回滚"
    case "DOC_DEPRECATED":
      return "废止"
    default:
      return eventType
  }
}

function getDocStatusMeta(status: string): {
  label: string
  variant: "secondary" | "outline" | "destructive"
} {
  switch (status) {
    case "active":
    case "":
      return { label: "生效中", variant: "secondary" }
    case "indexing":
      return { label: "影子入库中", variant: "outline" }
    case "deprecated":
      return { label: "已废止", variant: "outline" }
    case "failed":
      return { label: "入库失败", variant: "destructive" }
    default:
      return { label: status, variant: "outline" }
  }
}

function formatTime(iso?: string): string {
  if (!iso) return ""
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
}

/** 制度知识库管理页面（RocketMQ 异步发布、实时状态轮询、版本历史与秒级回滚） */
export function DocumentsView({
  documents,
  isLoading,
  onRefresh,
}: DocumentsViewProps) {
  const [keyword, setKeyword] = useState("")
  const [isDragging, setIsDragging] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [deletingDoc, setDeletingDoc] = useState<DocumentInfo | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)

  // 异步热更新任务列表（自动轮询进行中的任务）
  const [tasks, setTasks] = useState<IngestionTaskInfo[]>([])
  const prevActiveTaskIdsRef = useRef<Set<string>>(new Set())

  // 版本历史抽屉状态
  const [historyDoc, setHistoryDoc] = useState<DocumentInfo | null>(null)
  const [versions, setVersions] = useState<DocumentInfo[]>([])
  const [isLoadingVersions, setIsLoadingVersions] = useState(false)
  const [operatingDocId, setOperatingDocId] = useState<string | null>(null)

  // 文件选择器（支持新建制度发布 & 针对已有制度系列发布新版本）
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const versionUploadInputRef = useRef<HTMLInputElement | null>(null)
  const [targetGroupForNewVersion, setTargetGroupForNewVersion] =
    useState<DocumentInfo | null>(null)

  const filteredDocs = useMemo(() => {
    const trimmed = keyword.trim().toLowerCase()
    if (!trimmed) return documents
    return documents.filter(
      (doc) =>
        doc.filename.toLowerCase().includes(trimmed) ||
        doc.title.toLowerCase().includes(trimmed) ||
        doc.summary.toLowerCase().includes(trimmed) ||
        (doc.version || "").toLowerCase().includes(trimmed)
    )
  }, [documents, keyword])

  // 展示近期活跃任务及最近 3 条失败任务，保持界面克制
  const visibleTasks = useMemo(() => {
    const active = tasks.filter((t) => ACTIVE_TASK_STATUSES.has(t.status))
    const recentFailed = tasks.filter((t) => t.status === "failed").slice(0, 2)
    return [...active, ...recentFailed]
  }, [tasks])

  const hasActiveTasks = useMemo(
    () => tasks.some((t) => ACTIVE_TASK_STATUSES.has(t.status)),
    [tasks]
  )

  const loadVersions = useCallback(async (groupId: string) => {
    setIsLoadingVersions(true)
    try {
      const res = await getDocumentVersions(groupId)
      setVersions(res.versions)
    } catch (err) {
      const message = err instanceof Error ? err.message : "加载历史版本失败"
      toast.error(message)
    } finally {
      setIsLoadingVersions(false)
    }
  }, [])

  const fetchTasks = useCallback(async () => {
    const latest = await listIngestionTasks(15)
    setTasks(latest)

    // 检测之前进行中的任务是否有新完成/新失败项，自动刷新列表与版本抽屉
    const prevActive = prevActiveTaskIdsRef.current
    const nextActive = new Set<string>()
    let shouldRefresh = false

    for (const task of latest) {
      if (ACTIVE_TASK_STATUSES.has(task.status)) {
        nextActive.add(task.task_id)
      } else if (prevActive.has(task.task_id)) {
        shouldRefresh = true
        if (task.status === "completed") {
          toast.success(
            `「${task.filename || task.doc_id}」${getEventTypeLabel(task.event_type)}已热切换生效`
          )
        } else if (task.status === "failed") {
          toast.error(
            `「${task.filename || task.doc_id}」处理失败：${task.error_message || "请查看 Worker 日志"}`
          )
        }
      }
    }

    prevActiveTaskIdsRef.current = nextActive
    if (shouldRefresh) {
      await onRefresh()
      if (historyDoc) {
        const gid = historyDoc.doc_group_id || historyDoc.doc_id
        await loadVersions(gid)
      }
    }
  }, [historyDoc, loadVersions, onRefresh])

  // 初次加载拉取一次任务队列
  useEffect(() => {
    void fetchTasks()
  }, [fetchTasks])

  // 存在进行中的异步任务时，每 2 秒自动轮询一次进度
  useEffect(() => {
    if (!hasActiveTasks) return
    const timer = window.setInterval(() => {
      void fetchTasks()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [hasActiveTasks, fetchTasks])

  const handlePublishFile = async (
    file: File,
    targetGroup?: DocumentInfo | null
  ) => {
    if (isSubmitting) return
    setIsSubmitting(true)
    const groupId = targetGroup
      ? targetGroup.doc_group_id || targetGroup.doc_id
      : undefined
    const actionLabel = targetGroup
      ? `正在为「${targetGroup.title || targetGroup.filename}」提交新版本...`
      : `正在提交「${file.name}」至异步发布队列...`
    const toastId = toast.loading(actionLabel)

    try {
      const res = await publishDocument(file, { docGroupId: groupId })
      if (res.deduplicated) {
        toast.info(res.message, { id: toastId })
      } else {
        toast.success(
          `已进入 RocketMQ 热更新队列（rev #${res.revision_seq}），后台将执行影子入库与蓝绿切换`,
          { id: toastId }
        )
        if (res.task_id) {
          prevActiveTaskIdsRef.current.add(res.task_id)
        }
        await fetchTasks()
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "提交发布失败"
      toast.error(message, { id: toastId })
    } finally {
      setIsSubmitting(false)
      setTargetGroupForNewVersion(null)
      if (fileInputRef.current) fileInputRef.current.value = ""
      if (versionUploadInputRef.current) versionUploadInputRef.current.value = ""
    }
  }

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setIsDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) {
      void handlePublishFile(file, null)
    }
  }

  const handleOpenHistory = (doc: DocumentInfo) => {
    setHistoryDoc(doc)
    const gid = doc.doc_group_id || doc.doc_id
    void loadVersions(gid)
  }

  const handleRollback = async (ver: DocumentInfo) => {
    if (operatingDocId) return
    setOperatingDocId(ver.doc_id)
    try {
      const res = await rollbackDocumentVersion(ver.doc_id)
      if (res.deduplicated) {
        toast.info(res.message)
      } else {
        toast.success(res.message)
        if (res.task_id) prevActiveTaskIdsRef.current.add(res.task_id)
        await fetchTasks()
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交回滚失败")
    } finally {
      setOperatingDocId(null)
    }
  }

  const handleDeprecate = async (ver: DocumentInfo) => {
    if (operatingDocId) return
    setOperatingDocId(ver.doc_id)
    try {
      const res = await deprecateDocumentVersion(ver.doc_id)
      if (res.deduplicated) {
        toast.info(res.message)
      } else {
        toast.success(res.message)
        if (res.task_id) prevActiveTaskIdsRef.current.add(res.task_id)
        await fetchTasks()
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交废止失败")
    } finally {
      setOperatingDocId(null)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deletingDoc || isDeleting) return
    setIsDeleting(true)
    try {
      await deleteDocument(deletingDoc.doc_id || deletingDoc.filename)
      toast.success(`已彻底删除「${deletingDoc.filename}」`)
      const deletedGroupId = deletingDoc.doc_group_id || deletingDoc.doc_id
      setDeletingDoc(null)
      await onRefresh()
      if (historyDoc && (historyDoc.doc_group_id || historyDoc.doc_id) === deletedGroupId) {
        await loadVersions(deletedGroupId)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "删除失败"
      toast.error(message)
    } finally {
      setIsDeleting(false)
    }
  }

  return (
    <div className="flex h-full flex-col bg-background">
      {/* 极简通透顶栏 */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 px-4">
        <div className="flex items-center gap-2">
          <SidebarTrigger className="size-8 rounded-lg text-muted-foreground hover:text-foreground md:hidden" />
          <h1 className="text-sm font-medium text-foreground">制度知识库</h1>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isLoading}
            onClick={() => {
              void onRefresh()
              void fetchTasks()
            }}
          >
            <AppIcon icon={RefreshIcon} data-icon="inline-start" />
            刷新
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={isSubmitting}
            onClick={() => fileInputRef.current?.click()}
          >
            {isSubmitting ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <AppIcon icon={Upload04Icon} data-icon="inline-start" />
            )}
            {isSubmitting ? "提交队列中..." : "发布新制度"}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.doc,.docx,.txt"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handlePublishFile(file, null)
            }}
          />
          <input
            ref={versionUploadInputRef}
            type="file"
            accept=".pdf,.doc,.docx,.txt"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handlePublishFile(file, targetGroupForNewVersion)
            }}
          />
        </div>
      </header>

      {/* 主体内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
          {/* 拖拽发布区域 */}
          <div
            onDragOver={(e) => {
              e.preventDefault()
              setIsDragging(true)
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onClick={() => !isSubmitting && fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                if (!isSubmitting) fileInputRef.current?.click()
              }
            }}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-between gap-3 rounded-lg border border-dashed border-border bg-sidebar/70 p-4 transition-colors hover:bg-accent/50 sm:flex-row",
              isDragging && "border-primary bg-accent"
            )}
          >
            <div className="flex items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground">
                {isSubmitting ? (
                  <Spinner />
                ) : (
                  <AppIcon icon={Upload04Icon} className="size-4" />
                )}
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">
                  {isSubmitting
                    ? "正在投递 RocketMQ 异步发布事件..."
                    : "拖拽审批通过的制度文档到此处，或点击选择文件发布"}
                </span>
                <span className="text-xs text-muted-foreground">
                  经 RocketMQ 顺序队列异步解析与蓝绿热切换，更新期间线上检索零中断，历史版本自动归档
                </span>
              </div>
            </div>
            <Badge variant="outline" className="shrink-0">
              PDF · DOCX · TXT
            </Badge>
          </div>

          {/* 异步热更新任务实时进度区（仅在有进行中或近期失败任务时出现） */}
          {visibleTasks.length > 0 && (
            <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                  {hasActiveTasks ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <AppIcon
                      icon={AlertCircleIcon}
                      className="size-3.5 text-destructive"
                    />
                  )}
                  <span>热更新异步队列状态</span>
                </div>
                <span className="text-xs text-muted-foreground">
                  RocketMQ 5.x · 蓝绿切换
                </span>
              </div>
              <div className="flex flex-col gap-1.5">
                {visibleTasks.map((task) => {
                  const isRunning = ACTIVE_TASK_STATUSES.has(task.status)
                  const isFailed = task.status === "failed"
                  return (
                    <div
                      key={task.task_id}
                      className="flex items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-2 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge variant="outline" className="shrink-0 font-normal">
                          {getEventTypeLabel(task.event_type)}
                        </Badge>
                        <span
                          className="truncate font-medium text-foreground"
                          title={task.filename || task.doc_id}
                        >
                          {task.filename || task.doc_id}
                        </span>
                        <span className="shrink-0 font-mono text-muted-foreground">
                          {task.version}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {isRunning && <Spinner className="size-3" />}
                        <Badge
                          variant={isFailed ? "destructive" : "secondary"}
                          className="font-normal"
                        >
                          {getTaskStageLabel(task.status)}
                        </Badge>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* 搜索工具栏 */}
          <div className="flex items-center justify-between gap-3">
            <div className="relative w-full max-w-sm">
              <AppIcon
                icon={Search01Icon}
                tone="subtle"
                className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="按文件名、标题或版本号搜索制度文档..."
                className="pl-8 text-sm"
              />
            </div>
            <span className="shrink-0 text-xs text-muted-foreground">
              共显示{" "}
              <span className="font-mono font-medium tabular-nums text-foreground">
                {filteredDocs.length}
              </span>{" "}
              项制度
            </span>
          </div>

          {/* 文档数据表格（table-fixed 防止长文本挤出操作列） */}
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            {isLoading ? (
              <div className="flex flex-col gap-3 p-4">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-10 w-full rounded-lg" />
                ))}
              </div>
            ) : filteredDocs.length === 0 ? (
              <Empty className="border-0 py-14">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <AppIcon icon={FolderLibraryIcon} tone="subtle" />
                  </EmptyMedia>
                  <EmptyTitle className="text-base">
                    {keyword ? "未找到匹配的制度文档" : "制度知识库为空"}
                  </EmptyTitle>
                  <EmptyDescription className="text-xs">
                    {keyword
                      ? "请尝试更换搜索关键词"
                      : "点击上方「发布新制度」按钮导入第一份企业制度 PDF"}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[44%]">文档名称</TableHead>
                    <TableHead className="w-[20%]">当前版本 / 切片</TableHead>
                    <TableHead className="w-[10%]">状态</TableHead>
                    <TableHead className="w-[26%] text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredDocs.map((doc) => {
                    const statusMeta = getDocStatusMeta(doc.status)
                    const versionCount = doc.version_count ?? 1
                    return (
                      <TableRow key={doc.doc_id || doc.filename}>
                        <TableCell className="overflow-hidden">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <AppIcon
                              icon={File02Icon}
                              tone="subtle"
                              className="size-4 shrink-0 text-muted-foreground"
                            />
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span
                                className="truncate font-medium text-foreground"
                                title={doc.filename}
                              >
                                {doc.filename}
                              </span>
                              {doc.summary && (
                                <span
                                  className="truncate text-xs text-muted-foreground"
                                  title={doc.summary}
                                >
                                  {doc.summary}
                                </span>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="overflow-hidden">
                          <div className="flex min-w-0 flex-col items-start gap-1 text-xs text-muted-foreground">
                            <Badge
                              variant="outline"
                              className="block max-w-full truncate font-mono"
                              title={doc.version || "v1"}
                            >
                              {doc.version || "v1"}
                            </Badge>
                            <span className="font-mono tabular-nums">
                              {doc.parent_count} 父 / {doc.child_count} 子
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={statusMeta.variant}>
                            {statusMeta.label}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              title="为此制度发布新版本（保留历史版本并蓝绿切换）"
                              disabled={isSubmitting}
                              onClick={() => {
                                setTargetGroupForNewVersion(doc)
                                versionUploadInputRef.current?.click()
                              }}
                            >
                              <AppIcon
                                icon={GitBranchIcon}
                                data-icon="inline-start"
                              />
                              发新版
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              title="查看历史版本与一键回滚"
                              onClick={() => handleOpenHistory(doc)}
                            >
                              <AppIcon
                                icon={Clock01Icon}
                                data-icon="inline-start"
                              />
                              历史{versionCount > 1 ? `(${versionCount})` : ""}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              onClick={() =>
                                setPreviewTarget({
                                  filename: doc.filename,
                                  url: getDocumentPreviewUrl(
                                    doc.storage_path || doc.filename
                                  ),
                                })
                              }
                            >
                              <AppIcon icon={ViewIcon} data-icon="inline-start" />
                              预览
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="text-destructive hover:text-destructive"
                              onClick={() => setDeletingDoc(doc)}
                            >
                              <AppIcon
                                icon={Delete02Icon}
                                data-icon="inline-start"
                              />
                              删除
                            </Button>
                          </div>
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

      {/* 版本历史与秒级回滚 Sheet */}
      <Sheet
        open={Boolean(historyDoc)}
        onOpenChange={(open) => {
          if (!open) {
            setHistoryDoc(null)
            setVersions([])
          }
        }}
      >
        <SheetContent side="right" className="flex w-full flex-col sm:max-w-lg">
          <SheetHeader className="border-b border-border pb-4">
            <SheetTitle className="truncate pr-6 text-base">
              {historyDoc?.title || historyDoc?.filename}
            </SheetTitle>
            <SheetDescription className="flex items-center justify-between gap-2 text-xs">
              <span>
                制度系列{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                  {historyDoc?.doc_group_id || historyDoc?.doc_id}
                </code>
              </span>
              {historyDoc && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() => {
                    setTargetGroupForNewVersion(historyDoc)
                    versionUploadInputRef.current?.click()
                  }}
                >
                  <AppIcon icon={Upload04Icon} data-icon="inline-start" />
                  发布新版本
                </Button>
              )}
            </SheetDescription>
          </SheetHeader>

          <ScrollArea className="min-h-0 flex-1 py-4">
            {isLoadingVersions ? (
              <div className="flex flex-col gap-3 px-1">
                {Array.from({ length: 3 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-24 w-full rounded-lg" />
                ))}
              </div>
            ) : versions.length === 0 ? (
              <div className="py-12 text-center text-xs text-muted-foreground">
                暂无版本记录
              </div>
            ) : (
              <div className="flex flex-col gap-3 px-1">
                {versions.map((ver) => {
                  const statusMeta = getDocStatusMeta(ver.status)
                  const isActive = ver.status === "active"
                  const isDeprecated = ver.status === "deprecated"
                  const isOperating = operatingDocId === ver.doc_id

                  return (
                    <div
                      key={ver.doc_id}
                      className={cn(
                        "flex flex-col gap-2.5 rounded-lg border p-3.5 transition-colors",
                        isActive
                          ? "border-foreground/30 bg-accent/30"
                          : "border-border bg-card"
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-col gap-1">
                          <div className="flex items-center gap-1.5">
                            <Badge variant="outline" className="font-mono text-[11px]">
                              rev #{ver.revision_seq ?? 1}
                            </Badge>
                            <Badge variant="outline" className="font-mono text-[11px]">
                              {ver.version || "v1"}
                            </Badge>
                            <Badge variant={statusMeta.variant} className="text-[11px]">
                              {isActive && (
                                <AppIcon
                                  icon={CheckmarkCircle02Icon}
                                  data-icon="inline-start"
                                />
                              )}
                              {statusMeta.label}
                            </Badge>
                          </div>
                          <span
                            className="truncate text-sm font-medium text-foreground"
                            title={ver.filename}
                          >
                            {ver.filename}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                          {formatTime(ver.created_at)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="font-mono tabular-nums">
                          {ver.parent_count} 父块 · {ver.child_count} 子块
                          {ver.effective_date ? ` · 生效 ${ver.effective_date}` : ""}
                        </span>

                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              setPreviewTarget({
                                filename: ver.filename,
                                url: getDocumentPreviewUrl(
                                  ver.storage_path || ver.filename
                                ),
                              })
                            }
                          >
                            <AppIcon icon={ViewIcon} data-icon="inline-start" />
                            原文
                          </Button>

                          {isDeprecated && (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={isOperating}
                              onClick={() => void handleRollback(ver)}
                            >
                              {isOperating ? (
                                <Spinner data-icon="inline-start" />
                              ) : (
                                <AppIcon icon={UndoIcon} data-icon="inline-start" />
                              )}
                              回滚此版
                            </Button>
                          )}

                          {isActive && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={isOperating}
                              onClick={() => void handleDeprecate(ver)}
                            >
                              <AppIcon
                                icon={Archive02Icon}
                                data-icon="inline-start"
                              />
                              废止
                            </Button>
                          )}

                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="text-destructive hover:text-destructive"
                            onClick={() => setDeletingDoc(ver)}
                          >
                            <AppIcon
                              icon={Delete02Icon}
                              data-icon="inline-start"
                            />
                          </Button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </ScrollArea>
        </SheetContent>
      </Sheet>

      {/* 在线原文预览 Sheet */}
      <Sheet
        open={Boolean(previewTarget)}
        onOpenChange={(open) => {
          if (!open) setPreviewTarget(null)
        }}
      >
        <SheetContent side="right" className="w-full p-0 sm:max-w-2xl">
          <SheetHeader className="sr-only">
            <SheetTitle>{previewTarget?.filename ?? "文档预览"}</SheetTitle>
          </SheetHeader>
          <PdfPreviewPanel
            target={previewTarget}
            onClose={() => setPreviewTarget(null)}
          />
        </SheetContent>
      </Sheet>

      {/* 删除二次确认 AlertDialog */}
      <AlertDialog
        open={Boolean(deletingDoc)}
        onOpenChange={(open) => {
          if (!open && !isDeleting) setDeletingDoc(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认物理删除该版本文档？</AlertDialogTitle>
            <AlertDialogDescription>
              即将删除「{deletingDoc?.filename}」（版本 {deletingDoc?.version || "v1"}
              ），系统将同步清理该版本的 PostgreSQL 父切片、Elasticsearch
              向量索引与本地原文（不影响其他历史版本）。此操作无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isDeleting}
              onClick={(e) => {
                e.preventDefault()
                void handleConfirmDelete()
              }}
            >
              {isDeleting && <Spinner data-icon="inline-start" />}
              {isDeleting ? "删除中..." : "确认删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
