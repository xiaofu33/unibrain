import { useMemo } from "react"
import type { Components } from "react-markdown"
import { Markdown } from "@/components/ui/markdown"
import { Source, SourceContent, SourceTrigger } from "@/components/ui/source"
import { stabilizeStreamingMarkdown } from "@/hooks/use-smooth-stream"
import { getDocumentPreviewUrl } from "@/services/api"
import type {
  DocumentInfo,
  PreviewCitationItem,
  PreviewTarget,
} from "@/types/api"

interface MarkdownContentProps {
  /** 消息唯一标识，用于稳定 Markdown 分块 memo 的 key */
  id?: string
  content: string
  /** 是否处于流式渐显吐字中 */
  isStreaming?: boolean
  /** 可选制度库文档列表，用于补全悬浮来源卡片的摘要与版本元数据 */
  documents?: DocumentInfo[]
  /** 当前右侧面板正在预览的目标，用于高亮对应引用胶囊 */
  activePreviewTarget?: PreviewTarget | null
  onOpenPreview: (target: PreviewTarget) => void
}

interface ParsedCitation {
  key: string
  title: string
  shortLabel: string
  badge?: string
  meta?: string
  sectionPath?: string
  page?: number
  description?: string
  /** 纯 PDF 资源路径（不含 #page= 锚点） */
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

/** 从 URL 中剥离 #page=N 锚点并提取页码 */
function splitUrlAndPage(rawUrl: string): { baseUrl: string; page?: number } {
  const trimmed = rawUrl.trim()
  const hashIdx = trimmed.indexOf("#")
  if (hashIdx === -1) {
    return { baseUrl: trimmed }
  }
  const baseUrl = trimmed.slice(0, hashIdx)
  const hash = trimmed.slice(hashIdx + 1)
  const pageMatch = hash.match(/page=(\d+)/i)
  const page = pageMatch ? Number.parseInt(pageMatch[1], 10) : undefined
  return {
    baseUrl,
    page: page && Number.isFinite(page) && page > 0 ? page : undefined,
  }
}

/** 解析单条溯源链接文案：如《制度名》（版本 · 章节，第15页） */
function parseTraceLinkLabel(rawLabel: string): {
  title: string
  meta?: string
  sectionPath?: string
  badge?: string
  page?: number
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
  const pageMatch = inner.match(/[，,\s]*第\s*(\d+)\s*页\s*$/)
  const page = pageMatch ? Number.parseInt(pageMatch[1], 10) : undefined
  const badge = page ? `第${page}页` : undefined
  const meta = pageMatch
    ? inner.slice(0, pageMatch.index).trim() || undefined
    : inner || undefined

  // 从 "版本 · 章节路径" 中提取纯章节路径，便于后续 PDF 文本层定位高亮
  let sectionPath: string | undefined
  if (meta) {
    const parts = meta
      .split("·")
      .map((p) => p.trim())
      .filter(Boolean)
    if (parts.length >= 2) {
      sectionPath = parts.slice(1).join(" · ")
    } else if (parts.length === 1 && !/^v?\d+(\.\d+)?$/i.test(parts[0])) {
      sectionPath = parts[0]
    }
  }

  return { title, meta, sectionPath, badge, page }
}

/** 判断某条引用胶囊是否与当前右侧预览面板匹配 */
function isCitationActive(
  item: ParsedCitation,
  activeTarget?: PreviewTarget | null
): boolean {
  if (!activeTarget) return false
  if (activeTarget.citationKey && activeTarget.citationKey === item.key) {
    return true
  }
  const activeBaseUrl = splitUrlAndPage(activeTarget.url).baseUrl
  if (activeBaseUrl !== item.url) return false
  if (item.page !== undefined) {
    return (activeTarget.page ?? 1) === item.page
  }
  return true
}

/**
 * 解析 AI 回复中的 Markdown 正文与制度来源：
 * - 使用 prompt-kit 的 Markdown（marked 分块 memo + shiki 代码高亮）流畅渲染流式正文
 * - 自动剥离末尾「📚 制度原文溯源」列表及 [来源: xxx] 标记，统一渲染为受控 Source 悬浮预览胶囊
 * - 点击任意制度来源或文内 /static/uploads/ 链接，直接在右侧一体化阅读面板中打开原始 PDF
 */
export function MarkdownContent({
  id,
  content,
  isStreaming = false,
  documents = [],
  activePreviewTarget,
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
        const { baseUrl, page: urlPage } = splitUrlAndPage(rawUrl)
        const {
          title,
          meta,
          sectionPath,
          badge,
          page: labelPage,
        } = parseTraceLinkLabel(rawLabel)
        const resolvedPage = labelPage ?? urlPage
        const dedupeKey = `${baseUrl}#${resolvedPage ?? 1}|${rawLabel}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        extractedAny = true

        const matchedDoc = docLookup(title)
        found.push({
          key: dedupeKey,
          title,
          shortLabel: buildShortLabel(title),
          badge: badge ?? (resolvedPage ? `第${resolvedPage}页` : undefined),
          meta: meta || matchedDoc?.version || "企业制度原文",
          sectionPath,
          page: resolvedPage,
          description: matchedDoc?.summary || undefined,
          url: baseUrl,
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

  // 将当前回答的全部参考来源整理为右侧 PDF 顶部下拉可切换的列表
  const previewCitations = useMemo<PreviewCitationItem[]>(
    () =>
      citations.map((item) => ({
        key: item.key,
        filename: item.title,
        shortLabel: item.shortLabel,
        url: item.url,
        page: item.page,
        sectionPath: item.sectionPath,
        meta: item.meta,
      })),
    [citations]
  )

  // 稳定 ReactMarkdown 自定义链接渲染器，避免破坏分块 memo 性能
  const markdownComponents = useMemo<Partial<Components>>(
    () => ({
      a: ({ href, children, ...props }) => {
        const isUpload = href?.includes("/static/uploads/")
        if (isUpload && href) {
          const label = typeof children === "string" ? children : "制度原文"
          const { baseUrl, page } = splitUrlAndPage(href)
          return (
            <button
              type="button"
              onClick={() =>
                onOpenPreview({
                  filename: label,
                  url: baseUrl,
                  page,
                  citations:
                    previewCitations.length > 0 ? previewCitations : undefined,
                })
              }
              className="inline cursor-pointer font-medium text-foreground underline decoration-foreground/30 underline-offset-4 transition-colors hover:decoration-foreground"
            >
              {children}
            </button>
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
    [onOpenPreview, previewCitations]
  )

  return (
    <div className="flex flex-col gap-3">
      {cleanedMarkdown && (
        <Markdown
          id={id}
          isStreaming={isStreaming}
          className="chat-prose"
          components={markdownComponents}
        >
          {cleanedMarkdown}
        </Markdown>
      )}

      {/* 基于受控 HoverCard 的结构化制度原文溯源胶囊 */}
      {citations.length > 0 && (
        <div className="flex flex-col gap-2 pt-1">
          <span className="text-[11.5px] font-medium text-muted-foreground/80">
            参考来源
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {citations.map((item) => {
              const active = isCitationActive(item, activePreviewTarget)
              return (
                <Source
                  key={item.key}
                  href={item.url}
                  active={active}
                  onSelect={() =>
                    onOpenPreview({
                      filename: item.title,
                      url: item.url,
                      page: item.page,
                      sectionPath: item.sectionPath,
                      citationKey: item.key,
                      citations: previewCitations,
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
                    actionHint="点击在右侧对照原文"
                  />
                </Source>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
