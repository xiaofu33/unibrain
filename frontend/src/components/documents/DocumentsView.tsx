import { useMemo, useRef, useState } from "react"
import {
  Delete02Icon,
  File02Icon,
  FolderLibraryIcon,
  RefreshIcon,
  Search01Icon,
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
import {
  Sheet,
  SheetContent,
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
  getDocumentPreviewUrl,
  uploadDocument,
} from "@/services/api"
import type { DocumentInfo, PreviewTarget } from "@/types/api"

interface DocumentsViewProps {
  documents: DocumentInfo[]
  isLoading: boolean
  onRefresh: () => Promise<void>
}

/** 制度知识库管理页面（提供拖拽上传、检索、预览与二次确认删除） */
export function DocumentsView({
  documents,
  isLoading,
  onRefresh,
}: DocumentsViewProps) {
  const [keyword, setKeyword] = useState("")
  const [isDragging, setIsDragging] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const [deletingDoc, setDeletingDoc] = useState<DocumentInfo | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const filteredDocs = useMemo(() => {
    const trimmed = keyword.trim().toLowerCase()
    if (!trimmed) return documents
    return documents.filter(
      (doc) =>
        doc.filename.toLowerCase().includes(trimmed) ||
        doc.title.toLowerCase().includes(trimmed) ||
        doc.summary.toLowerCase().includes(trimmed)
    )
  }, [documents, keyword])

  const handleUploadFile = async (file: File) => {
    if (isUploading) return
    setIsUploading(true)
    const toastId = toast.loading(`正在解析并向量化「${file.name}」...`)
    try {
      const res = await uploadDocument(file)
      toast.success(
        `「${file.name}」入库成功，共处理 ${res.chunks_processed ?? 0} 个子切片`,
        { id: toastId }
      )
      await onRefresh()
    } catch (err) {
      const message = err instanceof Error ? err.message : "上传解析失败"
      toast.error(message, { id: toastId })
    } finally {
      setIsUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ""
    }
  }

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setIsDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) {
      void handleUploadFile(file)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deletingDoc || isDeleting) return
    setIsDeleting(true)
    try {
      await deleteDocument(deletingDoc.doc_id || deletingDoc.filename)
      toast.success(`已彻底删除「${deletingDoc.filename}」`)
      setDeletingDoc(null)
      await onRefresh()
    } catch (err) {
      const message = err instanceof Error ? err.message : "删除失败"
      toast.error(message)
    } finally {
      setIsDeleting(false)
    }
  }

  return (
    <div className="flex h-full flex-col bg-background">
      {/* 极简通透顶栏（无重复面包屑与全宽分割线） */}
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
            onClick={() => void onRefresh()}
          >
            <AppIcon icon={RefreshIcon} data-icon="inline-start" />
            刷新
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={isUploading}
            onClick={() => fileInputRef.current?.click()}
          >
            {isUploading ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <AppIcon icon={Upload04Icon} data-icon="inline-start" />
            )}
            {isUploading ? "解析入库中..." : "上传制度"}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.doc,.docx,.txt"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handleUploadFile(file)
            }}
          />
        </div>
      </header>

      {/* 主体内容区 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
          {/* 拖拽上传区域 */}
          <div
            onDragOver={(e) => {
              e.preventDefault()
              setIsDragging(true)
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onClick={() => !isUploading && fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                if (!isUploading) fileInputRef.current?.click()
              }
            }}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-between gap-3 rounded-lg border border-dashed border-border bg-sidebar/70 p-4 transition-colors hover:bg-accent/50 sm:flex-row",
              isDragging && "border-primary bg-accent"
            )}
          >
            <div className="flex items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground">
                {isUploading ? <Spinner /> : <AppIcon icon={Upload04Icon} className="size-4" />}
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">
                  {isUploading
                    ? "正在通过 MinerU 解析并写入父子切片索引..."
                    : "拖拽制度文档到此处，或点击选择文件上传"}
                </span>
                <span className="text-xs text-muted-foreground">
                  支持 PDF / Word / TXT 格式，自动完成结构化切片与双库入库
                </span>
              </div>
            </div>
            <Badge variant="outline" className="shrink-0">
              PDF · DOCX · TXT
            </Badge>
          </div>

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
                placeholder="按文件名或标题搜索制度文档..."
                className="pl-8 text-sm"
              />
            </div>
            <span className="shrink-0 text-xs text-muted-foreground">
              共显示{" "}
              <span className="font-mono font-medium tabular-nums text-foreground">
                {filteredDocs.length}
              </span>{" "}
              份文档
            </span>
          </div>

          {/* 文档数据表格 */}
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
                      : "点击上方「上传制度」按钮导入第一份企业制度 PDF"}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[48%]">文档名称</TableHead>
                    <TableHead>版本 / 切片</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredDocs.map((doc) => (
                    <TableRow key={doc.doc_id || doc.filename}>
                      <TableCell>
                        <div className="flex items-center gap-2.5">
                          <AppIcon
                            icon={File02Icon}
                            tone="subtle"
                            className="size-4 text-muted-foreground"
                          />
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span
                              className="truncate font-medium text-foreground"
                              title={doc.filename}
                            >
                              {doc.filename}
                            </span>
                            {doc.summary && (
                              <span className="truncate text-xs text-muted-foreground">
                                {doc.summary}
                              </span>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <Badge variant="outline" className="font-mono">
                            {doc.version || "v1"}
                          </Badge>
                          <span className="font-mono tabular-nums">
                            {doc.parent_count} 父 / {doc.child_count} 子
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="secondary">
                          {doc.status === "active" || !doc.status
                            ? "已索引"
                            : doc.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              setPreviewTarget({
                                filename: doc.filename,
                                url: getDocumentPreviewUrl(doc.filename),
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
                            <AppIcon icon={Delete02Icon} data-icon="inline-start" />
                            删除
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </div>
      </div>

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
            <AlertDialogTitle>确认删除该制度文档？</AlertDialogTitle>
            <AlertDialogDescription>
              即将删除「{deletingDoc?.filename}
              」，系统将同步清理 PostgreSQL 父切片、Elasticsearch 向量索引与本地原文，此操作无法撤销。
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
