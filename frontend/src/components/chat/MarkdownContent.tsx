import { useMemo } from "react"
import type { Components } from "react-markdown"
import { Markdown } from "@/components/ui/markdown"
import { Source, SourceContent, SourceTrigger } from "@/components/ui/source"
import { stabilizeStreamingMarkdown } from "@/hooks/use-smooth-stream"
import { getDocumentPreviewUrl } from "@/services/api"
import type { DocumentInfo, PreviewTarget } from "@/types/api"

interface MarkdownContentProps {
  /** 消息唯一标识，用于稳定 Markdown 分块 memo 的 key */
  id?: string
  content: string
  /** 是否处于流式渐显吐字中 */
  isStreaming?: boolean
  /** 可选制度库文档列表，用于补全悬浮来源卡片的摘要与版本元数据 */
  documents?: DocumentInfo[]
  onOpenPreview: (target: PreviewTarget) => void
}

interface ParsedCitation {
  key: string
  title: string
  shortLabel: string
  badge?: string
  meta?: string
  description?: string
  url: string
}

const INLINE_CITATION_REGEX = /\[来源[:：]\s*(.+?)\]/g
const TRACE_SECTION_REGEX =
  /(?:\n*\s*(?:---+|<\s*hr\s*\/?>)\s*\n*)?\*\*📚\s*制度原文溯源[:：]\*\*[\s\S]*$/i
const MARKDOWN_LINK_LINE_REGEX = /^[-*•]\s*\[([^\]]+)\]\(([^)]+)\)\s*$/

/** 精简过长的制度标题以便在紧凑来源胶囊中展示 */
function buildShortLabel(title: string): string {
  const cleaned = title.replace(/^《|》$/g, "").replace(/\.pdf$/i, "").trim()
  return cleaned || title
}

/** 解析单条溯源链接文案：如《制度名》（版本 · 章节，第15页） */
function parseTraceLinkLabel(rawLabel: string): {
  title: string
  meta?: string
  badge?: string
} {
  const trimmed = rawLabel.trim()
  const titleMatch = trimmed.match(/《([^》]+)》/)
  const title = titleMatch ? titleMatch[1].trim() : trimmed

  // 提取全角或半角括号内的版本、章节与页码信息
  const parenMatch = trimmed.match(/[（(]([^）)]+)[）)]/)
  if (!parenMatch) {
    return { title }
  }

  const inner = parenMatch[1].trim()
  const pageMatch = inner.match(/[，,\s]*(第\s*\d+\s*页)\s*$/)
  const badge = pageMatch ? pageMatch[1].replace(/\s+/g, "") : undefined
  const meta = pageMatch
    ? inner.slice(0, pageMatch.index).trim() || undefined
    : inner || undefined

  return { title, meta, badge }
}

/**
 * 解析 AI 回复中的 Markdown 正文与制度来源：
 * - 使用 prompt-kit 的 Markdown（marked 分块 memo + shiki 代码高亮）流畅渲染流式正文
 * - 自动剥离末尾「📚 制度原文溯源」列表及 [来源: xxx] 标记，统一渲染为 prompt-kit Source 悬浮预览胶囊
 * - 点击任意制度来源或文内 /static/uploads/ 链接，直接在右侧分屏对照打开原始 PDF
 */
export function MarkdownContent({
  id,
  content,
  isStreaming = false,
  documents = [],
  onOpenPreview,
}: MarkdownContentProps) {
  const { cleanedMarkdown, citations } = useMemo(() => {
    const found: ParsedCitation[] = []
    const seen = new Set<string>()

    const docLookup = (nameOrTitle: string) =>
      documents.find(
        (d) =>
          d.filename === nameOrTitle ||
          d.title === nameOrTitle ||
          d.filename.includes(nameOrTitle) ||
          nameOrTitle.includes(d.title)
      )

    let working = content
      .replace(/<hr\s*\/?>\s*\n?/gi, "\n\n---\n\n")
      .replace(/(\*\*📚\s*制度原文溯源[:：]\*\*)\s*\n(?!\n)/g, "$1\n\n")

    // 1. 提取末尾结构化「📚 制度原文溯源」链接列表
    const traceMatch = working.match(TRACE_SECTION_REGEX)
    if (traceMatch) {
      const traceBlock = traceMatch[0]
      const lines = traceBlock.split("\n")
      let extractedAny = false

      for (const line of lines) {
        const linkMatch = line.trim().match(MARKDOWN_LINK_LINE_REGEX)
        if (!linkMatch) continue

        const [, rawLabel, rawUrl] = linkMatch
        const url = rawUrl.trim()
        const { title, meta, badge } = parseTraceLinkLabel(rawLabel)
        const dedupeKey = `${url}|${rawLabel}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        extractedAny = true

        const matchedDoc = docLookup(title)
        found.push({
          key: dedupeKey,
          title,
          shortLabel: buildShortLabel(title),
          badge,
          meta: meta || matchedDoc?.version || "企业制度原文",
          description: matchedDoc?.summary || undefined,
          url,
        })
      }

      // 成功解析出链接，或流式输出刚开始吐出溯源标题时即剥离原始尾段，避免裸 Markdown 闪现
      if (extractedAny || isStreaming) {
        working = working.slice(0, traceMatch.index)
      }
    }

    // 2. 兼容提取旧版 / 演示数据中的 [来源: filename.pdf]
    working = working.replace(
      INLINE_CITATION_REGEX,
      (_match, rawName: string) => {
        const name = rawName.trim()
        const url = getDocumentPreviewUrl(name)
        const dedupeKey = `${url}|${name}`
        if (name && !seen.has(dedupeKey)) {
          seen.add(dedupeKey)
          const matchedDoc = docLookup(name)
          found.push({
            key: dedupeKey,
            title: matchedDoc?.title || buildShortLabel(name),
            shortLabel: matchedDoc?.title || buildShortLabel(name),
            badge: matchedDoc?.version || undefined,
            meta: matchedDoc?.effective_date
              ? `生效日期 ${matchedDoc.effective_date}`
              : "企业制度原文",
            description: matchedDoc?.summary || name,
            url,
          })
        }
        return ""
      }
    )

    // 流式输出时隐藏末尾尚未完整闭合的 [来源: xxx 片段，防止露出半截标签
    if (isStreaming) {
      working = working.replace(/\[来源[:：][^\]\n]*$/, "")
    }

    const trimmed = working.trim()
    const stabilized = isStreaming
      ? stabilizeStreamingMarkdown(trimmed)
      : trimmed

    return {
      cleanedMarkdown: stabilized,
      citations: found,
    }
  }, [content, documents, isStreaming])

  // 稳定 ReactMarkdown 自定义链接渲染器，避免破坏分块 memo 性能
  const markdownComponents = useMemo<Partial<Components>>(
    () => ({
      a: ({ href, children, ...props }) => {
        const isUpload = href?.includes("/static/uploads/")
        if (isUpload && href) {
          const label = typeof children === "string" ? children : "制度原文"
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
    }),
    [onOpenPreview]
  )

  return (
    <div className="flex flex-col gap-3">
      {cleanedMarkdown && (
        <Markdown
          id={id}
          isStreaming={isStreaming}
          className="prose prose-neutral dark:prose-invert prose-chat max-w-none text-[15px] leading-[1.75] prose-headings:font-semibold prose-headings:tracking-tight prose-p:leading-[1.75] prose-li:leading-[1.75] prose-a:underline-offset-4 prose-code:before:content-none prose-code:after:content-none prose-pre:bg-transparent prose-pre:p-0"
          components={markdownComponents}
        >
          {cleanedMarkdown}
        </Markdown>
      )}

      {/* 基于 prompt-kit Source 的结构化制度原文溯源胶囊 */}
      {citations.length > 0 && (
        <div className="flex flex-col gap-2 pt-1">
          <span className="text-[11.5px] font-medium text-muted-foreground/80">
            参考来源 · {citations.length} 处制度原文
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {citations.map((item) => (
              <Source
                key={item.key}
                href={item.url}
                onSelect={() =>
                  onOpenPreview({
                    filename: item.title,
                    url: item.url,
                  })
                }
              >
                <SourceTrigger
                  label={item.shortLabel}
                  badge={item.badge}
                />
                <SourceContent
                  title={item.title}
                  meta={item.meta}
                  description={item.description}
                  actionHint="点击在右侧分屏对照原文 PDF"
                />
              </Source>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
