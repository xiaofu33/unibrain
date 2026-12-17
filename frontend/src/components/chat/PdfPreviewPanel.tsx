import {
  Cancel01Icon,
  File02Icon,
  LinkSquare02Icon,
} from "@hugeicons/core-free-icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type { PreviewTarget } from "@/types/api"

interface PdfPreviewPanelProps {
  target: PreviewTarget | null
  onClose: () => void
}

/** 右侧 PDF 原文对照面板（用于 Resizable 分屏与移动端 Sheet） */
export function PdfPreviewPanel({ target, onClose }: PdfPreviewPanelProps) {
  return (
    <div className="flex h-full flex-col bg-sidebar">
      {/* 顶栏（去掉生硬全宽分割线，保持通透质感） */}
      <div className="flex h-13 shrink-0 items-center justify-between gap-2 bg-sidebar px-4">
        <div className="flex min-w-0 items-center gap-2">
          <AppIcon icon={File02Icon} tone="subtle" className="size-4 text-muted-foreground" />
          <span
            className="truncate text-xs font-medium text-foreground"
            title={target?.filename ?? "原文预览"}
          >
            {target?.filename ?? "原文对照预览"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {target && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-xs" asChild>
                  <a
                    href={target.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="在新标签页打开原文"
                  >
                    <AppIcon icon={LinkSquare02Icon} />
                  </a>
                </Button>
              </TooltipTrigger>
              <TooltipContent>新标签页打开</TooltipContent>
            </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="关闭原文预览"
                onClick={onClose}
              >
                <AppIcon icon={Cancel01Icon} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>收起原文</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* 原文内容区 */}
      <div className="min-h-0 flex-1 p-3">
        {target ? (
          <iframe
            key={target.url}
            src={target.url}
            title={target.filename}
            className="size-full rounded-xl border border-border bg-background"
          />
        ) : (
          <Empty className="h-full border border-dashed border-border bg-card">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <AppIcon icon={File02Icon} tone="subtle" />
              </EmptyMedia>
              <EmptyTitle className="text-sm">选择制度来源查看原文</EmptyTitle>
              <EmptyDescription className="text-xs">
                点击 AI 回复底部的来源徽章，即可在此处与回答并排对照原始 PDF 文档。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    </div>
  )
}
