import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"
import { AnimatePresence, motion } from "motion/react"
import { Document, Page, pdfjs } from "react-pdf"
import "react-pdf/dist/Page/AnnotationLayer.css"
import "react-pdf/dist/Page/TextLayer.css"
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
  Download01Icon,
  File02Icon,
  LinkSquare02Icon,
  Remove01Icon,
  Tick02Icon,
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
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import type { PreviewCitationItem, PreviewTarget } from "@/types/api"

// 使用 Vite 兼容方式加载本地 pdf.worker，避免依赖外部 CDN
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString()

// 稳定的 PDF 加载配置（模块级常量，防止重复创建导致 Document 重载）
const PDF_DOCUMENT_OPTIONS = {
  cMapUrl: "/assets/pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "/assets/pdfjs/standard_fonts/",
} as const

const MIN_SCALE = 0.65
const MAX_SCALE = 2.0
const SCALE_STEP = 0.15
const DEFAULT_A4_ASPECT_RATIO = 1.4142
/** 顶部悬浮胶囊留白偏移（对应 pt-16 = 64px） */
const TOP_SCROLL_OFFSET = 64

/** 上下悬浮胶囊与关闭按钮共享的通透磨砂玻璃表面样式（浅色/暗色双态统一） */
const FLOATING_GLASS_SURFACE_CLASS =
  "backdrop-blur-xl bg-white/78 text-neutral-800 ring-1 ring-black/10 shadow-[0_8px_24px_rgba(0,0,0,0.08),inset_0_1px_0_rgba(255,255,255,0.85)] dark:bg-neutral-900/72 dark:text-neutral-100 dark:ring-white/12 dark:shadow-[0_8px_24px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.12)]"

/** 悬浮引用下拉菜单共享的同款通透玻璃表面样式 */
const FLOATING_GLASS_POPOVER_CLASS =
  "backdrop-blur-xl bg-white/88 text-neutral-800 ring-1 ring-black/10 shadow-[0_14px_36px_rgba(0,0,0,0.12),inset_0_1px_0_rgba(255,255,255,0.85)] dark:bg-neutral-900/86 dark:text-neutral-100 dark:ring-white/12 dark:shadow-[0_14px_36px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.12)]"

/** 悬浮胶囊内通用圆形图标按钮样式 */
const FLOATING_GLASS_ICON_BTN_CLASS =
  "inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-neutral-600 transition-colors hover:bg-black/[0.06] hover:text-neutral-900 disabled:pointer-events-none disabled:opacity-35 dark:text-neutral-300 dark:hover:bg-white/[0.1] dark:hover:text-white"

interface PdfDocumentProxyLike {
  numPages: number
  getPage?: (pageNumber: number) => Promise<{
    getViewport: (params: { scale: number }) => { width: number; height: number }
  }>
}

/** 剥离 URL 末尾的 #page=N 锚点并提取页码 */
function parsePdfTarget(target: PreviewTarget | null): {
  baseUrl: string
  initialPage: number
  openInNewTabUrl: string
} {
  if (!target) {
    return { baseUrl: "", initialPage: 1, openInNewTabUrl: "" }
  }
  const raw = target.url.trim()
  const hashIdx = raw.indexOf("#")
  const baseUrl = hashIdx === -1 ? raw : raw.slice(0, hashIdx)
  let pageFromHash: number | undefined
  if (hashIdx !== -1) {
    const m = raw.slice(hashIdx + 1).match(/page=(\d+)/i)
    if (m) {
      const parsed = Number.parseInt(m[1], 10)
      if (Number.isFinite(parsed) && parsed > 0) pageFromHash = parsed
    }
  }
  const initialPage =
    target.page && target.page > 0 ? target.page : (pageFromHash ?? 1)
  const openInNewTabUrl =
    initialPage > 1 ? `${baseUrl}#page=${initialPage}` : baseUrl
  return { baseUrl, initialPage, openInNewTabUrl }
}

/** 从章节路径或原文切片中提取适合在 PDF TextLayer 中定位高亮的候选短语 */
function extractHighlightQueries(
  sectionPath?: string,
  snippet?: string
): string[] {
  const candidates: string[] = []
  if (sectionPath) {
    const parts = sectionPath
      .split(/[·/|>、，,\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)
    // 优先匹配完整章节路径，再尝试拆分后的关键条款号/小节标题
    const cleaned = sectionPath.replace(/\s+/g, "").trim()
    if (cleaned.length >= 2) candidates.push(cleaned)
    for (const part of parts) {
      if (!candidates.includes(part)) candidates.push(part)
    }
  }
  if (snippet) {
    const sentences = snippet
      .split(/[。！？\n]+/)
      .map((s) => s.replace(/\s+/g, "").trim())
      .filter((s) => s.length >= 6)
    for (const s of sentences.slice(0, 3)) {
      candidates.push(s.slice(0, 24))
    }
  }
  return candidates
}

/** 在指定页容器的 TextLayer 中高亮命中短语，返回首个命中的 DOM 元素 */
function applyTextLayerHighlight(
  pageEl: HTMLElement | null,
  queries: string[]
): HTMLElement | null {
  if (!pageEl) return null
  const textLayer = pageEl.querySelector<HTMLElement>(
    ".react-pdf__Page__textContent"
  )
  if (!textLayer) return null

  // 清除旧高亮
  const prevHighlighted = textLayer.querySelectorAll(".pdf-hit-highlight")
  prevHighlighted.forEach((el) => el.classList.remove("pdf-hit-highlight"))

  if (queries.length === 0) return null

  const spans = Array.from(textLayer.querySelectorAll<HTMLElement>("span"))
  if (spans.length === 0) return null

  const normalizedSpans = spans.map((el) => ({
    el,
    text: (el.textContent ?? "").replace(/\s+/g, ""),
  }))

  let firstHit: HTMLElement | null = null

  for (const rawQuery of queries) {
    const query = rawQuery.replace(/\s+/g, "")
    if (query.length < 2) continue

    // 1. 单 span 直接命中
    for (const item of normalizedSpans) {
      if (item.text.length >= 2 && item.text.includes(query)) {
        item.el.classList.add("pdf-hit-highlight")
        if (!firstHit) firstHit = item.el
      }
    }
    if (firstHit) return firstHit

    // 2. 跨相邻 span 拼接命中（中文 PDF 经常把标题拆成多个短 span）
    let concat = ""
    const indexMap: { start: number; end: number; el: HTMLElement }[] = []
    for (const item of normalizedSpans) {
      if (!item.text) continue
      const start = concat.length
      concat += item.text
      indexMap.push({ start, end: concat.length, el: item.el })
    }
    const matchPos = concat.indexOf(query)
    if (matchPos !== -1) {
      const matchEnd = matchPos + query.length
      for (const seg of indexMap) {
        if (seg.end > matchPos && seg.start < matchEnd) {
          seg.el.classList.add("pdf-hit-highlight")
          if (!firstHit) firstHit = seg.el
        }
      }
      if (firstHit) return firstHit
    }
  }

  return firstHit
}

interface PdfPageCardProps {
  pageNumber: number
  width: number
  aspectRatio: number
  isNearViewport: boolean
  isTargetPage: boolean
  highlightQueries: string[]
  highlightVersion: number
  registerRef: (pageNumber: number, el: HTMLDivElement | null) => void
  onHighlightHit?: (hitEl: HTMLElement) => void
}

/** 单页 PDF 悬浮纸张卡片：含真实比例骨架占位、按需挂载、渲染完成平滑显影与文本高亮 */
function PdfPageCard({
  pageNumber,
  width,
  aspectRatio,
  isNearViewport,
  isTargetPage,
  highlightQueries,
  highlightVersion,
  registerRef,
  onHighlightHit,
}: PdfPageCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [rendered, setRendered] = useState(false)
  const [textLayerReady, setTextLayerReady] = useState(false)

  const estimatedHeight = Math.round(width * aspectRatio)

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      cardRef.current = el
      registerRef(pageNumber, el)
    },
    [pageNumber, registerRef]
  )

  // 当目标页或高亮短语更新，且 TextLayer 已就绪时执行高亮并通知滚动居中
  useEffect(() => {
    if (!textLayerReady) return
    const hitEl = applyTextLayerHighlight(
      cardRef.current,
      isTargetPage ? highlightQueries : []
    )
    if (hitEl && isTargetPage) {
      onHighlightHit?.(hitEl)
    }
  }, [
    textLayerReady,
    isTargetPage,
    highlightQueries,
    highlightVersion,
    onHighlightHit,
  ])

  return (
    <div
      ref={setRefs}
      data-page-number={pageNumber}
      style={{
        width,
        minHeight: rendered ? undefined : estimatedHeight,
      }}
      className={cn(
        "relative mx-auto overflow-hidden rounded-xl bg-white ring-1 ring-black/[0.06] transition-shadow duration-200",
        "shadow-[0_2px_10px_rgba(0,0,0,0.045),0_1px_2px_rgba(0,0,0,0.03)]",
        "dark:ring-white/[0.08] dark:shadow-[0_4px_18px_rgba(0,0,0,0.35)]"
      )}
    >
      {/* 渲染前按真实页面比例的骨架占位，避免深页码跳转高度塌陷与白屏闪烁 */}
      {!rendered && (
        <div
          style={{ height: estimatedHeight }}
          className="flex flex-col gap-4 bg-white p-8 dark:bg-zinc-900/95"
        >
          <Skeleton className="h-5 w-2/5 rounded-md bg-black/[0.06] dark:bg-white/[0.08]" />
          <div className="mt-2 flex flex-col gap-2.5">
            <Skeleton className="h-3 w-full rounded bg-black/[0.045] dark:bg-white/[0.06]" />
            <Skeleton className="h-3 w-11/12 rounded bg-black/[0.045] dark:bg-white/[0.06]" />
            <Skeleton className="h-3 w-4/5 rounded bg-black/[0.045] dark:bg-white/[0.06]" />
          </div>
          <div className="mt-4 flex flex-col gap-2.5">
            <Skeleton className="h-3 w-full rounded bg-black/[0.04] dark:bg-white/[0.05]" />
            <Skeleton className="h-3 w-5/6 rounded bg-black/[0.04] dark:bg-white/[0.05]" />
            <Skeleton className="h-3 w-3/4 rounded bg-black/[0.04] dark:bg-white/[0.05]" />
          </div>
        </div>
      )}

      {isNearViewport && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: rendered ? 1 : 0 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          className={cn(!rendered && "pointer-events-none absolute inset-0")}
        >
          <Page
            pageNumber={pageNumber}
            width={width}
            renderTextLayer
            renderAnnotationLayer
            loading={null}
            onRenderSuccess={() => setRendered(true)}
            onRenderTextLayerSuccess={() => setTextLayerReady(true)}
          />
        </motion.div>
      )}
    </div>
  )
}

interface PdfPreviewPanelProps {
  target: PreviewTarget | null
  /** 通过顶部引用切换胶囊切换到同回答其他参考来源 */
  onSelectTarget?: (nextTarget: PreviewTarget) => void
  onClose: () => void
}

/**
 * 极简通顶通底一体化 PDF 原文阅读面板：
 * - 使用 react-pdf（pdfjs-dist）原生 Canvas + TextLayer 渲染，彻底告别 <iframe> 浏览器套壳
 * - 取消整条顶栏与底部厚重暗色遮罩，采用统一的 h-9 通透磨砂玻璃悬浮胶囊体系（左上引用切换 + 右上圆形关闭 + 底部工具栏）
 * - 左上角页码、底部页码与左侧激活引用胶囊绑定单一页码真相源，配合程序化滚动锁杜绝页码不同步与回跳
 */
export function PdfPreviewPanel({
  target,
  onSelectTarget,
  onClose,
}: PdfPreviewPanelProps) {
  const { baseUrl, initialPage, openInNewTabUrl } = useMemo(
    () => parsePdfTarget(target),
    [target]
  )

  const hasReadableSnippet = Boolean(
    target?.snippet && target.snippet.trim().length >= 40
  )
  const [viewMode, setViewMode] = useState<"pdf" | "snippet">("pdf")
  const effectiveViewMode = hasReadableSnippet ? viewMode : "pdf"

  const [docState, setDocState] = useState<{
    docUrl: string
    numPages: number
    currentPage: number
    scale: number
    aspectRatio: number
    loadError: string | null
    isDocLoading: boolean
    mountedPages: Set<number>
  }>(() => ({
    docUrl: baseUrl,
    numPages: 0,
    currentPage: initialPage,
    scale: 1,
    aspectRatio: DEFAULT_A4_ASPECT_RATIO,
    loadError: null,
    isDocLoading: Boolean(baseUrl),
    mountedPages: new Set([
      Math.max(1, initialPage - 1),
      initialPage,
      initialPage + 1,
    ]),
  }))

  // 切换不同文档或同文档切页时在渲染期同步状态（避免在 useEffect 中同步 setState）
  const [prevBaseUrl, setPrevBaseUrl] = useState(baseUrl)
  const [prevJumpToken, setPrevJumpToken] = useState(
    `${baseUrl}|${initialPage}|${target?.citationKey ?? ""}`
  )
  const [highlightVersion, setHighlightVersion] = useState(0)

  const currentJumpToken = `${baseUrl}|${initialPage}|${target?.citationKey ?? ""}`
  if (baseUrl !== prevBaseUrl) {
    setPrevBaseUrl(baseUrl)
    setPrevJumpToken(currentJumpToken)
    setHighlightVersion((v) => v + 1)
    setDocState({
      docUrl: baseUrl,
      numPages: 0,
      currentPage: initialPage,
      scale: 1,
      aspectRatio: DEFAULT_A4_ASPECT_RATIO,
      loadError: null,
      isDocLoading: Boolean(baseUrl),
      mountedPages: new Set([
        Math.max(1, initialPage - 1),
        initialPage,
        initialPage + 1,
      ]),
    })
  } else if (currentJumpToken !== prevJumpToken) {
    setPrevJumpToken(currentJumpToken)
    setHighlightVersion((v) => v + 1)
    setDocState((prev) => {
      const clamped =
        prev.numPages > 0
          ? Math.min(Math.max(1, initialPage), prev.numPages)
          : initialPage
      const nextMounted = new Set(prev.mountedPages)
      nextMounted.add(Math.max(1, clamped - 1))
      nextMounted.add(clamped)
      nextMounted.add(
        prev.numPages > 0 ? Math.min(prev.numPages, clamped + 1) : clamped + 1
      )
      return {
        ...prev,
        currentPage: clamped,
        mountedPages: nextMounted,
      }
    })
  }

  const {
    numPages,
    currentPage,
    scale,
    aspectRatio,
    loadError,
    isDocLoading,
    mountedPages,
  } = docState
  const targetPage =
    numPages > 0 ? Math.min(Math.max(1, initialPage), numPages) : initialPage

  // 页码编辑态与顶部引用下拉菜单展开态
  const [isEditingPage, setIsEditingPage] = useState(false)
  const [pageInput, setPageInput] = useState(String(initialPage))
  const [isCitationMenuOpen, setIsCitationMenuOpen] = useState(false)
  const citationDropdownRef = useRef<HTMLDivElement | null>(null)

  const citations = useMemo<PreviewCitationItem[]>(
    () => target?.citations ?? [],
    [target?.citations]
  )
  const canSwitchCitation = citations.length > 1 && Boolean(onSelectTarget)

  // 点击外部或按 Escape 时关闭顶部引用下拉菜单（按 Escape 时阻止冒泡避免误关整个面板）
  useEffect(() => {
    if (!isCitationMenuOpen) return
    const handlePointerDown = (e: MouseEvent) => {
      if (
        citationDropdownRef.current &&
        !citationDropdownRef.current.contains(e.target as Node)
      ) {
        setIsCitationMenuOpen(false)
      }
    }
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopImmediatePropagation()
        setIsCitationMenuOpen(false)
      }
    }
    window.addEventListener("mousedown", handlePointerDown)
    window.addEventListener("keydown", handleKeyDown, true)
    return () => {
      window.removeEventListener("mousedown", handlePointerDown)
      window.removeEventListener("keydown", handleKeyDown, true)
    }
  }, [isCitationMenuOpen])

  /** 判断引用下拉项是否为当前激活项 */
  const isCitationItemActive = (item: PreviewCitationItem) => {
    if (target?.citationKey && item.key === target.citationKey) return true
    if (item.url !== baseUrl) return false
    if (item.page !== undefined) return currentPage === item.page
    return true
  }

  /** 从顶部下拉菜单切换引用来源 */
  const handleSelectCitationItem = useCallback(
    (item: PreviewCitationItem) => {
      setIsCitationMenuOpen(false)
      onSelectTarget?.({
        filename: item.filename,
        url: item.url,
        page: item.page,
        sectionPath: item.sectionPath,
        citationKey: item.key,
        citations,
      })
    },
    [onSelectTarget, citations]
  )

  // 容器宽度动态测量（ResizeObserver）
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const [containerWidth, setContainerWidth] = useState<number>(520)

  // 各页 DOM 引用、待执行的跳转任务与程序化滚动锁
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const pendingScrollRef = useRef<{
    page: number
    behavior: ScrollBehavior
  } | null>({ page: initialPage, behavior: "instant" })
  const isProgrammaticScrollRef = useRef<boolean>(false)
  const unlockTimerRef = useRef<number | null>(null)
  const scrollRafRef = useRef<number | null>(null)

  const highlightQueries = useMemo(
    () => extractHighlightQueries(target?.sectionPath, target?.snippet),
    [target?.sectionPath, target?.snippet]
  )

  /** 在程序化滚动期间短暂加锁，防止初始渲染或平滑滚动中途将目标页码覆写回第 1/2 页 */
  const lockProgrammaticScroll = useCallback((durationMs: number) => {
    isProgrammaticScrollRef.current = true
    if (unlockTimerRef.current !== null) {
      window.clearTimeout(unlockTimerRef.current)
    }
    unlockTimerRef.current = window.setTimeout(() => {
      isProgrammaticScrollRef.current = false
      unlockTimerRef.current = null
    }, durationMs)
  }, [])

  /** 用户主动滚轮或触摸滚动时立刻释放程序化锁，及时响应手动翻页 */
  const releaseProgrammaticScroll = useCallback(() => {
    if (!isProgrammaticScrollRef.current) return
    isProgrammaticScrollRef.current = false
    if (unlockTimerRef.current !== null) {
      window.clearTimeout(unlockTimerRef.current)
      unlockTimerRef.current = null
    }
  }, [])

  // 卸载时清理定时器与 rAF
  useEffect(() => {
    return () => {
      if (unlockTimerRef.current !== null) {
        window.clearTimeout(unlockTimerRef.current)
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current)
      }
    }
  }, [])

  // 监听滚动容器宽度变化，实时调整 PDF 渲染宽度
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const updateWidth = () => {
      const next = el.clientWidth
      if (next > 0) setContainerWidth(next)
    }
    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  /** 基于滚动画布直接计算目标页纵坐标并精准滚动（不受外部动效 transform 干扰） */
  const scrollContainerToPage = useCallback(
    (page: number, behavior: ScrollBehavior) => {
      const container = scrollContainerRef.current
      const pageEl = pageRefs.current.get(page)
      if (!container || !pageEl) return false

      const containerRect = container.getBoundingClientRect()
      const pageRect = pageEl.getBoundingClientRect()
      const targetTop = Math.max(
        0,
        pageRect.top - containerRect.top + container.scrollTop - TOP_SCROLL_OFFSET
      )

      lockProgrammaticScroll(behavior === "smooth" ? 720 : 420)
      container.scrollTo({ top: targetTop, behavior })
      return true
    },
    [lockProgrammaticScroll]
  )

  // 文档未就绪时登记初始定位任务；文档就绪且目标页 DOM 已挂载时执行定位
  useEffect(() => {
    if (!baseUrl) return

    if (numPages === 0) {
      // 切换不同文档或首次打开加载中：清理旧 ref，预设直达目标页任务（不从第 1 页晃眼滚过去）
      pageRefs.current.clear()
      pendingScrollRef.current = { page: initialPage, behavior: "instant" }
      lockProgrammaticScroll(1200)
      return
    }

    const clamped = Math.min(Math.max(1, initialPage), numPages)
    const pending = pendingScrollRef.current
    const behavior: ScrollBehavior =
      pending && pending.page === clamped ? pending.behavior : "smooth"

    // 等待本轮渲染完成（确保全部页占位 DOM 与最新 aspectRatio 均已布局到位）
    const rafId = requestAnimationFrame(() => {
      if (scrollContainerToPage(clamped, behavior)) {
        pendingScrollRef.current = null
      }
    })
    return () => cancelAnimationFrame(rafId)
  }, [
    baseUrl,
    initialPage,
    target?.citationKey,
    numPages,
    aspectRatio,
    lockProgrammaticScroll,
    scrollContainerToPage,
  ])

  // 文档加载成功：提取真实首页宽高比并校正目标页码
  const handleDocumentLoadSuccess = useCallback(
    (pdf: PdfDocumentProxyLike) => {
      const total = pdf.numPages
      const desired = Math.min(
        Math.max(1, pendingScrollRef.current?.page ?? initialPage),
        total
      )
      pendingScrollRef.current = { page: desired, behavior: "instant" }
      lockProgrammaticScroll(900)

      setDocState((prev) => ({
        ...prev,
        numPages: total,
        currentPage: desired,
        isDocLoading: false,
        loadError: null,
        mountedPages: new Set([
          Math.max(1, desired - 1),
          desired,
          Math.min(total, desired + 1),
        ]),
      }))
      setPageInput(String(desired))

      // 读取首页真实 viewport 比例，避免非标准 A4 文档在深页码定位时发生高度偏移
      if (pdf.getPage) {
        void pdf
          .getPage(1)
          .then((page) => {
            const vp = page.getViewport({ scale: 1 })
            if (vp.width > 0 && vp.height > 0) {
              const ratio = vp.height / vp.width
              setDocState((prev) =>
                prev.docUrl === baseUrl && Math.abs(prev.aspectRatio - ratio) > 0.01
                  ? { ...prev, aspectRatio: ratio }
                  : prev
              )
            }
          })
          .catch(() => {
            // 保持默认 A4 比例兜底
          })
      }
    },
    [baseUrl, initialPage, lockProgrammaticScroll]
  )

  const handleDocumentLoadError = useCallback((err: Error) => {
    setDocState((prev) => ({
      ...prev,
      isDocLoading: false,
      loadError: err?.message || "PDF 文档加载失败",
    }))
  }, [])

  // 仅用于近视口懒挂载（不负责页码回写，彻底消除初始化竞态）
  useEffect(() => {
    const root = scrollContainerRef.current
    if (!root || numPages === 0 || effectiveViewMode !== "pdf") return

    const mountObserver = new IntersectionObserver(
      (entries) => {
        setDocState((prev) => {
          let changed = false
          const next = new Set(prev.mountedPages)
          for (const entry of entries) {
            if (!entry.isIntersecting) continue
            const p = Number((entry.target as HTMLElement).dataset.pageNumber)
            if (p && !next.has(p)) {
              next.add(p)
              changed = true
            }
          }
          return changed ? { ...prev, mountedPages: next } : prev
        })
      },
      { root, rootMargin: "900px 0px" }
    )

    for (const el of pageRefs.current.values()) {
      mountObserver.observe(el)
    }

    return () => {
      mountObserver.disconnect()
    }
  }, [numPages, baseUrl, effectiveViewMode])

  /** 滚动回调：非程序化滚动时根据视口中线精准同步单一页码状态 */
  const handleScroll = useCallback(() => {
    const container = scrollContainerRef.current
    if (!container) return

    if (
      isProgrammaticScrollRef.current ||
      numPages <= 0 ||
      effectiveViewMode !== "pdf"
    ) {
      return
    }

    if (scrollRafRef.current !== null) return
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null
      if (isProgrammaticScrollRef.current) return
      const el = scrollContainerRef.current
      if (!el) return

      const containerRect = el.getBoundingClientRect()
      const anchorY = containerRect.top + containerRect.height * 0.35

      let bestPage = currentPage
      let bestDist = Number.POSITIVE_INFINITY
      for (const [pageNo, pageEl] of pageRefs.current.entries()) {
        const rect = pageEl.getBoundingClientRect()
        if (rect.top <= anchorY && rect.bottom >= anchorY) {
          bestPage = pageNo
          break
        }
        const center = (rect.top + rect.bottom) / 2
        const dist = Math.abs(center - anchorY)
        if (dist < bestDist) {
          bestDist = dist
          bestPage = pageNo
        }
      }

      setDocState((prev) =>
        prev.currentPage === bestPage ? prev : { ...prev, currentPage: bestPage }
      )
    })
  }, [numPages, effectiveViewMode, currentPage])

  const registerPageRef = useCallback(
    (pageNumber: number, el: HTMLDivElement | null) => {
      if (el) {
        pageRefs.current.set(pageNumber, el)
      } else {
        pageRefs.current.delete(pageNumber)
      }
    },
    []
  )

  /** 底部胶囊翻页 / 输入跳转（平滑滚动） */
  const scrollToPage = useCallback(
    (page: number) => {
      if (numPages <= 0) return
      const clamped = Math.min(Math.max(1, page), numPages)
      setDocState((prev) => {
        const next = new Set(prev.mountedPages)
        next.add(Math.max(1, clamped - 1))
        next.add(clamped)
        next.add(Math.min(numPages, clamped + 1))
        return { ...prev, currentPage: clamped, mountedPages: next }
      })
      setPageInput(String(clamped))
      requestAnimationFrame(() => {
        scrollContainerToPage(clamped, "smooth")
      })
    },
    [numPages, scrollContainerToPage]
  )

  /** 高亮命中时在滚动容器内平滑居中（不触发页码回跳） */
  const handleHighlightHit = useCallback(
    (hitEl: HTMLElement) => {
      const container = scrollContainerRef.current
      if (!container) return
      requestAnimationFrame(() => {
        const containerRect = container.getBoundingClientRect()
        const hitRect = hitEl.getBoundingClientRect()
        const targetTop = Math.max(
          0,
          hitRect.top -
            containerRect.top +
            container.scrollTop -
            containerRect.height * 0.42
        )
        lockProgrammaticScroll(720)
        container.scrollTo({ top: targetTop, behavior: "smooth" })
      })
    },
    [lockProgrammaticScroll]
  )

  const handleZoomOut = () =>
    setDocState((prev) => ({
      ...prev,
      scale: Math.max(MIN_SCALE, Number((prev.scale - SCALE_STEP).toFixed(2))),
    }))
  const handleZoomIn = () =>
    setDocState((prev) => ({
      ...prev,
      scale: Math.min(MAX_SCALE, Number((prev.scale + SCALE_STEP).toFixed(2))),
    }))
  const handleResetZoom = () => setDocState((prev) => ({ ...prev, scale: 1 }))

  const handlePageInputCommit = () => {
    setIsEditingPage(false)
    const parsed = Number.parseInt(pageInput.trim(), 10)
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= numPages) {
      scrollToPage(parsed)
    } else {
      setPageInput(String(currentPage))
    }
  }

  const handlePageInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault()
      handlePageInputCommit()
    } else if (e.key === "Escape") {
      setIsEditingPage(false)
      setPageInput(String(currentPage))
    }
  }

  const handleDownload = () => {
    if (!baseUrl) return
    const a = document.createElement("a")
    a.href = baseUrl
    const rawName = target?.filename || "document"
    a.download = rawName.toLowerCase().endsWith(".pdf")
      ? rawName
      : `${rawName}.pdf`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  // 实时拼接当前阅读页的新标签页打开链接
  const currentOpenInNewTabUrl =
    baseUrl && currentPage > 1 ? `${baseUrl}#page=${currentPage}` : openInNewTabUrl

  const displayFilename = (target?.filename ?? "原文预览")
    .replace(/\.pdf$/i, "")
    .trim()

  // 计算自适应渲染宽度（四周留出适度呼吸边距，防止横向溢出）
  const basePageWidth = Math.max(240, Math.min(containerWidth - 40, 880))
  const renderedPageWidth = Math.round(basePageWidth * scale)
  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, i) => i + 1),
    [numPages]
  )

  return (
    <div className="relative flex h-full min-w-0 flex-col overflow-hidden border-l border-neutral-200/60 bg-[#F7F7F8] dark:border-white/[0.08] dark:bg-[oklch(0.155_0.003_285.823)]">
      {/* 视口最顶缘极克制的纯色透明羽化（防文字硬切，不压暗、不模糊正文） */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-12 bg-gradient-to-b from-[#F7F7F8]/85 via-[#F7F7F8]/35 to-transparent dark:from-[oklch(0.155_0.003_285.823)]/85 dark:via-[oklch(0.155_0.003_285.823)]/35"
      />

      {/* 顶部通透悬浮双胶囊区：左上引用切换胶囊 + 右上独立圆形关闭按钮（统一 h-9） */}
      <header className="pointer-events-none absolute inset-x-0 top-3 z-20 flex items-center justify-between gap-2.5 px-3.5">
        {/* 左上角：通透引用切换胶囊（多引用可下拉切换，单引用静态展示） */}
        <div
          ref={citationDropdownRef}
          className="pointer-events-auto relative min-w-0 max-w-[calc(100%-48px)]"
        >
          {canSwitchCitation ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  onClick={() => setIsCitationMenuOpen((prev) => !prev)}
                  aria-expanded={isCitationMenuOpen}
                  aria-haspopup="listbox"
                  aria-label={`切换参考来源，当前：${target?.filename ?? "原文预览"} 第 ${currentPage} 页`}
                  className={cn(
                    "flex h-9 max-w-full cursor-pointer items-center gap-1.5 rounded-full pr-3 pl-2.5 text-[13px] font-medium transition-colors",
                    FLOATING_GLASS_SURFACE_CLASS,
                    "hover:bg-white/92 dark:hover:bg-neutral-900/86"
                  )}
                >
                  <span className="shrink-0 rounded-full bg-red-500/10 px-1.5 py-0.5 text-[10px] leading-none font-semibold tracking-wide text-red-600 dark:bg-red-500/15 dark:text-red-400">
                    PDF
                  </span>
                  <span className="max-w-[220px] truncate sm:max-w-[280px]">
                    {displayFilename}
                  </span>
                  <span className="shrink-0 text-neutral-400 dark:text-neutral-500">
                    ·
                  </span>
                  <span className="shrink-0 text-[12.5px] text-neutral-600 tabular-nums dark:text-neutral-300">
                    第 {currentPage} 页
                  </span>
                  <AppIcon
                    icon={ArrowDown01Icon}
                    strokeWidth={1.75}
                    className={cn(
                      "ml-0.5 size-[15px] shrink-0 text-neutral-500 transition-transform duration-150 dark:text-neutral-400",
                      isCitationMenuOpen && "rotate-180"
                    )}
                  />
                </motion.button>
              </TooltipTrigger>
              {!isCitationMenuOpen && target?.filename && (
                <TooltipContent side="bottom" align="start" className="max-w-xs">
                  {target.filename}
                </TooltipContent>
              )}
            </Tooltip>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  className={cn(
                    "flex h-9 max-w-full items-center gap-1.5 rounded-full pr-3.5 pl-2.5 text-[13px] font-medium select-none",
                    FLOATING_GLASS_SURFACE_CLASS
                  )}
                >
                  <span className="shrink-0 rounded-full bg-red-500/10 px-1.5 py-0.5 text-[10px] leading-none font-semibold tracking-wide text-red-600 dark:bg-red-500/15 dark:text-red-400">
                    PDF
                  </span>
                  <span className="max-w-[240px] truncate sm:max-w-[300px]">
                    {displayFilename}
                  </span>
                  {target && (
                    <>
                      <span className="shrink-0 text-neutral-400 dark:text-neutral-500">
                        ·
                      </span>
                      <span className="shrink-0 text-[12.5px] text-neutral-600 tabular-nums dark:text-neutral-300">
                        第 {currentPage} 页
                      </span>
                    </>
                  )}
                </div>
              </TooltipTrigger>
              {target?.filename && (
                <TooltipContent side="bottom" align="start" className="max-w-xs">
                  {target.filename}
                </TooltipContent>
              )}
            </Tooltip>
          )}

          {/* 同款通透玻璃材质的引用切换下拉菜单 */}
          <AnimatePresence>
            {canSwitchCitation && isCitationMenuOpen && (
              <motion.div
                initial={{ opacity: 0, y: -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -6, scale: 0.98 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                role="listbox"
                aria-label="切换参考来源"
                className={cn(
                  "absolute top-full left-0 z-30 mt-2 w-[316px] max-w-[calc(100vw-2rem)] origin-top-left overflow-hidden rounded-2xl p-1.5",
                  FLOATING_GLASS_POPOVER_CLASS
                )}
              >
                <div className="px-2.5 py-1.5 text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                  本次回答关联的 {citations.length} 处参考来源
                </div>
                <div className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
                  {citations.map((item) => {
                    const active = isCitationItemActive(item)
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onClick={() => handleSelectCitationItem(item)}
                        className={cn(
                          "flex w-full cursor-pointer items-start justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors",
                          active
                            ? "bg-black/[0.06] dark:bg-white/[0.1]"
                            : "hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-medium text-neutral-900 dark:text-neutral-100">
                              {item.shortLabel}
                            </span>
                            {item.page !== undefined && (
                              <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10.5px] font-medium text-neutral-600 tabular-nums dark:bg-white/[0.1] dark:text-neutral-300">
                                第 {item.page} 页
                              </span>
                            )}
                          </div>
                          {(item.sectionPath || item.meta) && (
                            <p className="mt-0.5 truncate text-[11.5px] text-neutral-500 dark:text-neutral-400">
                              {item.sectionPath || item.meta}
                            </p>
                          )}
                        </div>
                        <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                          {active && (
                            <AppIcon
                              icon={Tick02Icon}
                              strokeWidth={2}
                              className="size-3.5 text-neutral-900 dark:text-white"
                            />
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* 右上角：独立圆形通透关闭按钮（h-9 w-9，与左侧胶囊同材质） */}
        <div className="pointer-events-auto flex shrink-0 items-center gap-2">
          {hasReadableSnippet && (
            <div
              className={cn(
                "inline-flex h-9 items-center rounded-full p-1 text-[11.5px]",
                FLOATING_GLASS_SURFACE_CLASS
              )}
            >
              <button
                type="button"
                onClick={() => setViewMode("pdf")}
                className={cn(
                  "cursor-pointer rounded-full px-2.5 py-1 font-medium transition-colors",
                  effectiveViewMode === "pdf"
                    ? "bg-black/[0.08] text-neutral-900 dark:bg-white/[0.14] dark:text-white"
                    : "text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-100"
                )}
              >
                PDF 原件
              </button>
              <button
                type="button"
                onClick={() => setViewMode("snippet")}
                className={cn(
                  "cursor-pointer rounded-full px-2.5 py-1 font-medium transition-colors",
                  effectiveViewMode === "snippet"
                    ? "bg-black/[0.08] text-neutral-900 dark:bg-white/[0.14] dark:text-white"
                    : "text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-100"
                )}
              >
                精排原文
              </button>
            </div>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                aria-label="关闭原文预览"
                onClick={onClose}
                className={cn(
                  "inline-flex size-9 cursor-pointer items-center justify-center rounded-full transition-colors",
                  FLOATING_GLASS_SURFACE_CLASS,
                  "text-neutral-600 hover:bg-white/92 hover:text-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-900/86 dark:hover:text-white"
                )}
              >
                <AppIcon
                  icon={Cancel01Icon}
                  strokeWidth={1.75}
                  className="size-[15px]"
                />
              </motion.button>
            </TooltipTrigger>
            <TooltipContent side="bottom">关闭</TooltipContent>
          </Tooltip>
        </div>
      </header>

      {/* 画布滚动区：切换不同文档时内部 160ms 轻微纵向淡入 */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        onWheel={releaseProgrammaticScroll}
        onTouchStart={releaseProgrammaticScroll}
        className="relative min-h-0 flex-1 overflow-auto"
      >
        <AnimatePresence mode="wait" initial={false}>
          {!target ? (
            <motion.div
              key="empty"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="flex h-full items-center justify-center p-6 pt-16"
            >
              <Empty className="border-0 bg-transparent">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <AppIcon icon={File02Icon} tone="subtle" />
                  </EmptyMedia>
                  <EmptyTitle className="text-sm">选择参考来源</EmptyTitle>
                  <EmptyDescription className="text-xs">
                    点击回答中的来源胶囊即可在此对照原文。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </motion.div>
          ) : effectiveViewMode === "snippet" && hasReadableSnippet ? (
            <motion.div
              key={`snippet-${baseUrl}`}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              className="mx-auto max-w-2xl px-6 pt-16 pb-20"
            >
              <div className="rounded-xl bg-background p-6 ring-1 ring-black/[0.06] dark:ring-white/[0.08]">
                {target.sectionPath && (
                  <div className="mb-3 text-xs font-medium text-muted-foreground">
                    {target.sectionPath}
                    {target.page ? ` · 第 ${target.page} 页` : ""}
                  </div>
                )}
                <p className="text-[14.5px] leading-relaxed whitespace-pre-wrap text-foreground">
                  {target.snippet}
                </p>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key={baseUrl}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              className="px-4 pt-16 pb-20 sm:px-5"
            >
              {loadError ? (
                <div className="mx-auto mt-10 max-w-sm rounded-xl border border-border bg-background p-6 text-center shadow-xs">
                  <p className="text-sm font-medium text-foreground">
                    无法渲染此 PDF 文档
                  </p>
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {loadError}
                  </p>
                  <div className="mt-4 flex items-center justify-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        window.open(
                          currentOpenInNewTabUrl,
                          "_blank",
                          "noopener,noreferrer"
                        )
                      }
                    >
                      新标签页打开
                    </Button>
                  </div>
                </div>
              ) : (
                <Document
                  file={baseUrl}
                  options={PDF_DOCUMENT_OPTIONS}
                  onLoadSuccess={handleDocumentLoadSuccess}
                  onLoadError={handleDocumentLoadError}
                  loading={
                    <div
                      style={{
                        width: renderedPageWidth,
                        height: Math.round(renderedPageWidth * aspectRatio),
                      }}
                      className="mx-auto flex flex-col gap-4 rounded-xl bg-white p-8 ring-1 ring-black/[0.06] dark:bg-zinc-900/95 dark:ring-white/[0.08]"
                    >
                      <Skeleton className="h-5 w-2/5 rounded-md bg-black/[0.06] dark:bg-white/[0.08]" />
                      <div className="mt-2 flex flex-col gap-2.5">
                        <Skeleton className="h-3 w-full rounded bg-black/[0.045] dark:bg-white/[0.06]" />
                        <Skeleton className="h-3 w-11/12 rounded bg-black/[0.045] dark:bg-white/[0.06]" />
                        <Skeleton className="h-3 w-4/5 rounded bg-black/[0.045] dark:bg-white/[0.06]" />
                      </div>
                      <div className="mt-4 flex flex-col gap-2.5">
                        <Skeleton className="h-3 w-full rounded bg-black/[0.04] dark:bg-white/[0.05]" />
                        <Skeleton className="h-3 w-5/6 rounded bg-black/[0.04] dark:bg-white/[0.05]" />
                        <Skeleton className="h-3 w-2/3 rounded bg-black/[0.04] dark:bg-white/[0.05]" />
                      </div>
                    </div>
                  }
                  className="flex flex-col gap-4"
                >
                  {pageNumbers.map((pageNumber) => (
                    <PdfPageCard
                      key={`${baseUrl}-${pageNumber}`}
                      pageNumber={pageNumber}
                      width={renderedPageWidth}
                      aspectRatio={aspectRatio}
                      isNearViewport={mountedPages.has(pageNumber)}
                      isTargetPage={pageNumber === targetPage}
                      highlightQueries={highlightQueries}
                      highlightVersion={highlightVersion}
                      registerRef={registerPageRef}
                      onHighlightHit={handleHighlightHit}
                    />
                  ))}
                </Document>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* 视口最底缘极克制的 20px 透明羽化（撤掉厚重暗色雾状遮罩，保持纸张边缘干脆通透） */}
      {target && effectiveViewMode === "pdf" && !loadError && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-5 bg-gradient-to-t from-[#F7F7F8]/75 to-transparent dark:from-[oklch(0.155_0.003_285.823)]/75"
        />
      )}

      {/* 底部居中同材质通透磨砂玻璃工具栏胶囊（统一 h-9，与顶部胶囊完全对齐） */}
      {target && effectiveViewMode === "pdf" && !loadError && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{
            delay: 0.06,
            duration: 0.24,
            ease: [0.22, 1, 0.36, 1],
          }}
          className={cn(
            "pointer-events-auto absolute bottom-3.5 left-1/2 z-20 flex h-9 -translate-x-1/2 items-center gap-0.5 rounded-full px-1.5",
            FLOATING_GLASS_SURFACE_CLASS
          )}
        >
          {/* 上一页 */}
          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                disabled={isDocLoading || currentPage <= 1}
                aria-label="上一页"
                onClick={() => scrollToPage(currentPage - 1)}
                className={FLOATING_GLASS_ICON_BTN_CLASS}
              >
                <AppIcon
                  icon={ArrowUp01Icon}
                  strokeWidth={1.75}
                  className="size-[15px]"
                />
              </motion.button>
            </TooltipTrigger>
            <TooltipContent>上一页</TooltipContent>
          </Tooltip>

          {/* 当前页 / 总页数（等宽数字，点击可输入页码跳转） */}
          <div className="flex items-center px-1 text-xs tabular-nums select-none">
            {isEditingPage ? (
              <input
                type="text"
                inputMode="numeric"
                autoFocus
                value={pageInput}
                onChange={(e) =>
                  setPageInput(e.target.value.replace(/[^\d]/g, ""))
                }
                onBlur={handlePageInputCommit}
                onKeyDown={handlePageInputKeyDown}
                aria-label="输入目标页码"
                className="h-5 w-9 rounded-md border border-black/15 bg-white/90 text-center text-xs font-medium text-neutral-900 tabular-nums focus:ring-1 focus:ring-ring focus:outline-none dark:border-white/20 dark:bg-neutral-800 dark:text-neutral-100"
              />
            ) : (
              <button
                type="button"
                disabled={numPages <= 0}
                onClick={() => {
                  setPageInput(String(currentPage))
                  setIsEditingPage(true)
                }}
                title="点击输入页码跳转"
                className="h-6 min-w-6 cursor-pointer rounded-md px-1 text-center font-medium transition-colors hover:bg-black/[0.06] disabled:pointer-events-none dark:hover:bg-white/[0.1]"
              >
                {numPages > 0 ? currentPage : "–"}
              </button>
            )}
            <span className="mx-0.5 text-neutral-400 dark:text-neutral-500">
              /
            </span>
            <span className="min-w-5 text-center text-neutral-500 dark:text-neutral-400">
              {numPages > 0 ? numPages : "–"}
            </span>
          </div>

          {/* 下一页 */}
          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                disabled={
                  isDocLoading || numPages === 0 || currentPage >= numPages
                }
                aria-label="下一页"
                onClick={() => scrollToPage(currentPage + 1)}
                className={FLOATING_GLASS_ICON_BTN_CLASS}
              >
                <AppIcon
                  icon={ArrowDown01Icon}
                  strokeWidth={1.75}
                  className="size-[15px]"
                />
              </motion.button>
            </TooltipTrigger>
            <TooltipContent>下一页</TooltipContent>
          </Tooltip>

          <div className="mx-1 h-3.5 w-px bg-black/10 dark:bg-white/12" />

          {/* 缩小 */}
          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                disabled={scale <= MIN_SCALE}
                aria-label="缩小"
                onClick={handleZoomOut}
                className={FLOATING_GLASS_ICON_BTN_CLASS}
              >
                <AppIcon
                  icon={Remove01Icon}
                  strokeWidth={1.75}
                  className="size-[15px]"
                />
              </motion.button>
            </TooltipTrigger>
            <TooltipContent>缩小</TooltipContent>
          </Tooltip>

          {/* 缩放比例（点击重置 100%） */}
          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                onClick={handleResetZoom}
                aria-label="重置缩放比例"
                className="h-6 min-w-[42px] cursor-pointer rounded-md px-1 text-center text-xs font-medium tabular-nums transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.1]"
              >
                {Math.round(scale * 100)}%
              </motion.button>
            </TooltipTrigger>
            <TooltipContent>重置为适应宽度</TooltipContent>
          </Tooltip>

          {/* 放大 */}
          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                disabled={scale >= MAX_SCALE}
                aria-label="放大"
                onClick={handleZoomIn}
                className={FLOATING_GLASS_ICON_BTN_CLASS}
              >
                <AppIcon
                  icon={Add01Icon}
                  strokeWidth={1.75}
                  className="size-[15px]"
                />
              </motion.button>
            </TooltipTrigger>
            <TooltipContent>放大</TooltipContent>
          </Tooltip>

          <div className="mx-1 h-3.5 w-px bg-black/10 dark:bg-white/12" />

          {/* 新标签页打开原件 */}
          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                aria-label="在新标签页打开原件"
                onClick={() => {
                  window.open(
                    currentOpenInNewTabUrl,
                    "_blank",
                    "noopener,noreferrer"
                  )
                }}
                className={FLOATING_GLASS_ICON_BTN_CLASS}
              >
                <AppIcon
                  icon={LinkSquare02Icon}
                  strokeWidth={1.75}
                  className="size-[15px]"
                />
              </motion.button>
            </TooltipTrigger>
            <TooltipContent>新标签页打开原件</TooltipContent>
          </Tooltip>

          {/* 下载原件 */}
          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                aria-label="下载原件"
                onClick={handleDownload}
                className={FLOATING_GLASS_ICON_BTN_CLASS}
              >
                <AppIcon
                  icon={Download01Icon}
                  strokeWidth={1.75}
                  className="size-[15px]"
                />
              </motion.button>
            </TooltipTrigger>
            <TooltipContent>下载原件</TooltipContent>
          </Tooltip>
        </motion.div>
      )}
    </div>
  )
}
