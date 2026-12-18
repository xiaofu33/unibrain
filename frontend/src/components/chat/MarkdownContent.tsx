import { useMemo } from "react"
import { File02Icon } from "@hugeicons/core-free-icons"
import { AppIcon } from "@/components/ui/app-icon"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { Badge } from "@/components/ui/badge"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { getDocumentPreviewUrl } from "@/services/api"
import type { PreviewTarget } from "@/types/api"

interface MarkdownContentProps {
  content: string
  onOpenPreview: (target: PreviewTarget) => void
}

const CITATION_REGEX = /\[来源[:：]\s*(.+?)\]/g

/** 解析 AI 回复中的 Markdown 内容，并提取 [来源: xxx] 渲染为可点击的引用徽章 */
export function MarkdownContent({
  content,
  onOpenPreview,
}: MarkdownContentProps) {
  const { cleanedMarkdown, citations } = useMemo(() => {
    const found: string[] = []
    const seen = new Set<string>()

    const replaced = content.replace(CITATION_REGEX, (_match, rawName: string) => {
      const name = rawName.trim()
      if (name && !seen.has(name)) {
        seen.add(name)
        found.push(name)
      }
      return ""
    })

    // 兼容历史消息中以 <hr/> 开头且缺少空行导致 CommonMark 吞并后续 Markdown 的溯源段落
    const normalized = replaced
      .replace(/<hr\s*\/?>\s*\n?/gi, "\n\n---\n\n")
      .replace(/(\*\*📚 制度原文溯源：\*\*)\s*\n(?!\n)/g, "$1\n\n")

    return {
      cleanedMarkdown: normalized.trim(),
      citations: found,
    }
  }, [content])

  return (
    <div className="flex flex-col gap-3">
      {cleanedMarkdown && (
        <div className="prose-chat">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children, ...props }) => {
                const isUpload = href?.includes("/static/uploads/")
                if (isUpload && href) {
                  const label =
                    typeof children === "string" ? children : "制度原文"
                  return (
                    <a
                      {...props}
                      href={href}
                      onClick={(e) => {
                        e.preventDefault()
                        onOpenPreview({ filename: label, url: href })
                      }}
                    >
                      {children}
                    </a>
                  )
                }
                return (
                  <a
                    {...props}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {children}
                  </a>
                )
              },
            }}
          >
            {cleanedMarkdown}
          </ReactMarkdown>
        </div>
      )}

      {/* 结构化来源引用徽章列表 */}
      {citations.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {citations.map((filename) => (
            <Tooltip key={filename}>
              <TooltipTrigger asChild>
                <Badge
                  variant="secondary"
                  asChild
                  className="max-w-[260px] cursor-pointer gap-1.5 border border-border px-2.5 py-1 text-xs font-normal hover:bg-accent"
                >
                  <button
                    type="button"
                    onClick={() =>
                      onOpenPreview({
                        filename,
                        url: getDocumentPreviewUrl(filename),
                      })
                    }
                  >
                    <AppIcon
                      icon={File02Icon}
                      tone="subtle"
                      className="size-3.5 text-muted-foreground"
                    />
                    <span className="truncate">{filename}</span>
                  </button>
                </Badge>
              </TooltipTrigger>
              <TooltipContent>点击在右侧对照原文：{filename}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      )}
    </div>
  )
}
