import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { AnimatePresence, motion } from "motion/react"
import { Document, Page, pdfjs } from "react-pdf"
import "react-pdf/dist/Page/AnnotationLayer.css"
import "react-pdf/dist/Page/TextLayer.css"
import {
  Add01Icon,
  ArrowDown01Icon,
  Cancel01Icon,
  Download01Icon,
  File02Icon,
  LinkSquare02Icon,
  Remove01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons"
import { PdfCitationScrubber } from "@/components/chat/PdfCitationScrubber"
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
/** 视口懒渲染缓冲页数：仅挂载当前页及上下各 2 页，远离视口自动卸载 Canvas */
const RENDER_WINDOW_RADIUS = 2

/** 共享纯 CSS 镜面玻璃材质（GPU 合成器原生加速，白纸上边界锐利、零 WebGL 空耗） */
const MIRROR_GLASS_SURFACE_CLASS =
  "bg-white/75 backdrop-blur-xl backdrop-saturate-180 text-neutral-800 ring-1 ring-black/[0.09] shadow-[0_8px_24px_-4px_rgba(0,0,0,0.08),0_2px_6px_-1px_rgba(0,0,0,0.04),inset_0_1.5px_0_rgba(255,255,255,0.95),inset_0_-1px_0_rgba(0,0,0,0.04)] dark:bg-neutral-900/75 dark:text-neutral-100 dark:ring-white/[0.12] dark:shadow-[0_8px_28px_-4px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.14)]"

/** 镜面玻璃下拉菜单材质（略提不透明度保证浮在密集黑字上文字锐利） */
const MIRROR_GLASS_POPOVER_CLASS =
  "bg-white/86 backdrop-blur-xl backdrop-saturate-180 text-neutral-800 ring-1 ring-black/[0.09] shadow-[0_14px_36px_-6px_rgba(0,0,0,0.12),0_4px_10px_-2px_rgba(0,0,0,0.05),inset_0_1.5px_0_rgba(255,255,255,0.95),inset_0_-1px_0_rgba(0,0,0,0.04)] dark:bg-neutral-900/86 dark:text-neutral-100 dark:ring-white/[0.12] dark:shadow-[0_16px_40px_-6px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,255,255,0.14)]"

/** 镜面玻璃胶囊内通用图标按钮样式 */
const MIRROR_GLASS_ICON_BTN_CLASS =
  "inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-neutral-700 transition-colors hover:bg-black/[0.06] hover:text-neutral-950 disabled:pointer-events-none disabled:opacity-35 dark:text-neutral-300 dark:hover:bg-white/[0.1] dark:hover:text-white"

const DROPDOWN_SPRING = {
  type: "spring" as const,
  stiffness: 500,
  damping: 32,
}

const BUTTON_SPRING = {
  type: "spring" as const,
  stiffness: 520,
  damping: 28,
}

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

    for (const item of normalizedSpans) {
      if (item.text.length >= 2 && item.text.includes(query)) {
        item.el.classList.add("pdf-hit-highlight")
        if (!firstHit) firstHit = item.el
      }
    }
    if (firstHit) return firstHit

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

interface PdfPageCanvasProps {
  pageNumber: number
  width: number
  isTargetPage: boolean
  highlightQueries: string[]
  highlightVersion: number
  getCardEl: () => HTMLDivElement | null
  onRenderedChange: (rendered: boolean) => void
  onHighlightHit?: (hitEl: HTMLElement) => void
}

/** 仅在视口窗口内挂载的 Canvas + TextLayer 子组件，远离视口卸载时自动回收内存并重置渲染态 */
function PdfPageCanvas({
  pageNumber,
  width,
  isTargetPage,
  highlightQueries,
  highlightVersion,
  getCardEl,
  onRenderedChange,
  onHighlightHit,
}: PdfPageCanvasProps) {
  const [rendered, setRendered] = useState(false)
  const [textLayerReady, setTextLayerReady] = useState(false)

  useEffect(() => {
    return () => {
      onRenderedChange(false)
    }
  }, [onRenderedChange])

  useEffect(() => {
    if (!textLayerReady) return
    const hitEl = applyTextLayerHighlight(
      getCardEl(),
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
    getCardEl,
    onHighlightHit,
  ])

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: rendered ? 1 : 0 }}
      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
      className={cn(!rendered && "pointer-events-none absolute inset-0")}
    >
      <Page
        pageNumber={pageNumber}
        width={width}
        renderTextLayer
        renderAnnotationLayer
        loading={null}
        onRenderSuccess={() => {
          setRendered(true)
          onRenderedChange(true)
        }}
        onRenderTextLayerSuccess={() => setTextLayerReady(true)}
      />
    </motion.div>
  )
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

/** 单页 PDF 悬浮纸张卡片：固定比例骨架占位 + 视口窗口内按需挂载 Canvas，远离视口自动卸载 */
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

  const estimatedHeight = Math.round(width * aspectRatio)
  const showCanvas = isNearViewport
  const isCanvasVisible = showCanvas && rendered

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      cardRef.current = el
      registerRef(pageNumber, el)
    },
    [pageNumber, registerRef]
  )

  const getCardEl = useCallback(() => cardRef.current, [])

  return (
    <div
      ref={setRefs}
      data-page-number={pageNumber}
      style={{
        width,
        minHeight: isCanvasVisible ? undefined : estimatedHeight,
      }}
      className={cn(
        "relative mx-auto overflow-hidden rounded-xl bg-white ring-1 ring-black/[0.06] transition-shadow duration-200",
        "shadow-[0_2px_10px_rgba(0,0,0,0.045),0_1px_2px_rgba(0,0,0,0.03)]",
        "dark:ring-white/[0.08] dark:shadow-[0_4px_18px_rgba(0,0,0,0.35)]"
      )}
    >
      {/* 视口外或渲染中均保留等高白纸微骨架占位，避免滚动高度抖动与内存暴涨 */}
      {!isCanvasVisible && (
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

      {showCanvas && (
        <PdfPageCanvas
          pageNumber={pageNumber}
          width={width}
          isTargetPage={isTargetPage}
          highlightQueries={highlightQueries}
          highlightVersion={highlightVersion}
          getCardEl={getCardEl}
          onRenderedChange={setRendered}
          onHighlightHit={onHighlightHit}
        />
      )}
    </div>
  )
}

interface PdfPreviewPanelProps {
  target: PreviewTarget | null
  /** 通过顶部引用切换胶囊或右侧刻度尺切换到同回答其他参考来源 */
  onSelectTarget?: (nextTarget: PreviewTarget) => void
  onClose: () => void
}

/**
 * 极简通顶通底一体化 PDF 原文阅读面板：
 * - 纯 CSS 镜面玻璃（GPU 合成器原生加速，零 WebGL 空耗）+ motion/react 弹簧微交互
 * - 右侧极简纯平「引用刻度尺」接管全本页码进度、AI 引用分布与按住拖动切页
 * - 视口窗口化懒渲染（仅挂载当前页及上下各 2 页 Canvas），配合防抖 ResizeObserver 保证顺滑滚动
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
  }>(() => ({
    docUrl: baseUrl,
    numPages: 0,
    currentPage: initialPage,
    scale: 1,
    aspectRatio: DEFAULT_A4_ASPECT_RATIO,
    loadError: null,
    isDocLoading: Boolean(baseUrl),
  }))

  // 切换不同文档或同文档切页时在渲染期同步状态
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
    })
  } else if (currentJumpToken !== prevJumpToken) {
    setPrevJumpToken(currentJumpToken)
    setHighlightVersion((v) => v + 1)
    setDocState((prev) => {
      const clamped =
        prev.numPages > 0
          ? Math.min(Math.max(1, initialPage), prev.numPages)
          : initialPage
      return {
        ...prev,
        currentPage: clamped,
      }
    })
  }

  const { numPages, currentPage, scale, aspectRatio, loadError } = docState
  const targetPage =
    numPages > 0 ? Math.min(Math.max(1, initialPage), numPages) : initialPage

  // 顶部引用下拉菜单展开态
  const [isCitationMenuOpen, setIsCitationMenuOpen] = useState(false)
  const citationDropdownRef = useRef<HTMLDivElement | null>(null)

  const citations = useMemo<PreviewCitationItem[]>(
    () => target?.citations ?? [],
    [target?.citations]
  )
  const canSwitchCitation = citations.length > 1 && Boolean(onSelectTarget)

  // 点击外部或按 Escape 时关闭顶部引用下拉菜单（按 Escape 阻止冒泡避免误关面板）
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

  /** 从顶部下拉菜单或右侧引用刻度尺切换引用来源 */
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

  // 容器宽度动态测量（首次立即测量，后续 resize 120ms 防抖避免拖拽分屏时频繁重绘 Canvas）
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

  // ResizeObserver 防抖监听，保证分屏拖拽与窗口缩放时不会连续重绘多页 PDF Canvas
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    let debounceTimer: number | null = null

    const initialWidth = el.clientWidth
    if (initialWidth > 0) setContainerWidth(initialWidth)

    const observer = new ResizeObserver(() => {
      const next = el.clientWidth
      if (next <= 0) return
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer)
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null
        setContainerWidth((prev) => (Math.abs(prev - next) >= 2 ? next : prev))
      }, 120)
    })
    observer.observe(el)
    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      observer.disconnect()
    }
  }, [])

  /** 基于滚动画布直接计算目标页纵坐标并精准滚动 */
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

      lockProgrammaticScroll(behavior === "smooth" ? 720 : 280)
      container.scrollTo({ top: targetTop, behavior })
      return true
    },
    [lockProgrammaticScroll]
  )

  // 文档未就绪时登记初始定位任务；文档就绪且目标页 DOM 已挂载时执行定位
  useEffect(() => {
    if (!baseUrl) return

    if (numPages === 0) {
      pageRefs.current.clear()
      pendingScrollRef.current = { page: initialPage, behavior: "instant" }
      lockProgrammaticScroll(1200)
      return
    }

    const clamped = Math.min(Math.max(1, initialPage), numPages)
    const pending = pendingScrollRef.current
    const behavior: ScrollBehavior =
      pending && pending.page === clamped ? pending.behavior : "smooth"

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
      }))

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

  /** 滚动回调（rAF 节流）：同步单一页码真相源，驱动顶部页码、右侧刻度尺与 ±2 页视口懒渲染窗口 */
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

  /** 刻度尺点击平滑跳转或按住拖动即时切页 */
  const scrollToPage = useCallback(
    (page: number, behavior: ScrollBehavior = "smooth") => {
      if (numPages <= 0) return
      const clamped = Math.min(Math.max(1, page), numPages)
      setDocState((prev) =>
        prev.currentPage === clamped ? prev : { ...prev, currentPage: clamped }
      )
      requestAnimationFrame(() => {
        scrollContainerToPage(clamped, behavior)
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

  const currentOpenInNewTabUrl =
    baseUrl && currentPage > 1 ? `${baseUrl}#page=${currentPage}` : openInNewTabUrl

  const displayFilename = (target?.filename ?? "原文预览")
    .replace(/\.pdf$/i, "")
    .trim()

  const pageCounterText =
    numPages > 0 ? `${currentPage} / ${numPages}` : `第 ${currentPage} 页`

  // 为左右安全留白（px-10 = 40px×2）预留通道，确保右侧刻度尺绝不压到纸张文字
  const basePageWidth = Math.max(240, Math.min(containerWidth - 80, 880))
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

      {/* 顶部悬浮区：左上纯 CSS 镜面玻璃引用切换胶囊 + 右上圆形镜面玻璃关闭键 */}
      <header className="pointer-events-none absolute inset-x-0 top-3 z-20 flex items-center justify-between gap-2.5 px-3.5">
        {/* 左上角：无红底 PDF 标，引用切换胶囊 */}
        <div
          ref={citationDropdownRef}
          className="pointer-events-auto relative min-w-0 max-w-[calc(100%-52px)]"
        >
          {canSwitchCitation ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  transition={BUTTON_SPRING}
                  onClick={() => setIsCitationMenuOpen((prev) => !prev)}
                  aria-expanded={isCitationMenuOpen}
                  aria-haspopup="listbox"
                  aria-label={`切换参考来源，当前：${target?.filename ?? "原文预览"} ${pageCounterText}`}
                  className={cn(
                    "flex h-9 max-w-full cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition-colors",
                    MIRROR_GLASS_SURFACE_CLASS,
                    "hover:bg-white/88 dark:hover:bg-neutral-900/88"
                  )}
                >
                  <span className="max-w-[200px] truncate sm:max-w-[260px]">
                    {displayFilename}
                  </span>
                  <span className="shrink-0 text-neutral-400 dark:text-neutral-500">
                    ·
                  </span>
                  <span className="shrink-0 text-[12.5px] text-neutral-600 tabular-nums dark:text-neutral-300">
                    {pageCounterText}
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
                    "flex h-9 max-w-full items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium select-none",
                    MIRROR_GLASS_SURFACE_CLASS
                  )}
                >
                  <span className="max-w-[220px] truncate sm:max-w-[280px]">
                    {displayFilename}
                  </span>
                  {target && (
                    <>
                      <span className="shrink-0 text-neutral-400 dark:text-neutral-500">
                        ·
                      </span>
                      <span className="shrink-0 text-[12.5px] text-neutral-600 tabular-nums dark:text-neutral-300">
                        {pageCounterText}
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

          {/* 同款镜面玻璃引用切换下拉菜单（motion/react 弹簧弹出） */}
          <AnimatePresence>
            {canSwitchCitation && isCitationMenuOpen && (
              <motion.div
                initial={{ opacity: 0, y: -6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -6, scale: 0.96 }}
                transition={DROPDOWN_SPRING}
                role="listbox"
                aria-label="切换参考来源"
                className={cn(
                  "absolute top-full left-0 z-30 mt-2 w-[316px] max-w-[calc(100vw-2rem)] origin-top-left overflow-hidden rounded-2xl p-1.5",
                  MIRROR_GLASS_POPOVER_CLASS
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

        {/* 右上角：可选精排切换 + 圆形镜面玻璃关闭按钮 */}
        <div className="pointer-events-auto flex shrink-0 items-center gap-2">
          {hasReadableSnippet && (
            <div
              className={cn(
                "inline-flex h-9 items-center rounded-full p-1 text-[11.5px]",
                MIRROR_GLASS_SURFACE_CLASS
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
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.92 }}
                transition={BUTTON_SPRING}
                aria-label="关闭原文预览"
                onClick={onClose}
                className={cn(
                  "inline-flex size-9 cursor-pointer items-center justify-center rounded-full transition-colors",
                  MIRROR_GLASS_SURFACE_CLASS,
                  "hover:bg-white/88 hover:text-neutral-950 dark:hover:bg-neutral-900/88 dark:hover:text-white"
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

      {/* 画布滚动区：弱化隐藏原生滚动条（由右侧引用刻度尺接管），左右预留安全通道 */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        onWheel={releaseProgrammaticScroll}
        onTouchStart={releaseProgrammaticScroll}
        className="relative min-h-0 flex-1 overflow-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
              className="px-10 pt-16 pb-20"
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
                  {pageNumbers.map((pageNumber) => {
                    // 仅挂载当前页及上下各 2 页，远离视口自动卸载 Canvas 释放显存与主线程开销
                    const isNearViewport =
                      Math.abs(pageNumber - currentPage) <= RENDER_WINDOW_RADIUS
                    return (
                      <PdfPageCard
                        key={`${baseUrl}-${pageNumber}`}
                        pageNumber={pageNumber}
                        width={renderedPageWidth}
                        aspectRatio={aspectRatio}
                        isNearViewport={isNearViewport}
                        isTargetPage={pageNumber === targetPage}
                        highlightQueries={highlightQueries}
                        highlightVersion={highlightVersion}
                        registerRef={registerPageRef}
                        onHighlightHit={handleHighlightHit}
                      />
                    )
                  })}
                </Document>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* 右侧边缘：纯平极简「引用刻度尺」（零遮挡，支持磁吸预览、点击跳转与按住拖动切页） */}
      {target && effectiveViewMode === "pdf" && !loadError && numPages > 1 && (
        <PdfCitationScrubber
          numPages={numPages}
          currentPage={currentPage}
          currentDocBaseUrl={baseUrl}
          citations={citations}
          onJumpToPage={scrollToPage}
          onSelectCitation={
            onSelectTarget ? handleSelectCitationItem : undefined
          }
        />
      )}

      {/* 视口最底缘极克制的 20px 透明羽化（无厚重黑雾遮罩） */}
      {target && effectiveViewMode === "pdf" && !loadError && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-5 bg-gradient-to-t from-[#F7F7F8]/75 to-transparent dark:from-[oklch(0.155_0.003_285.823)]/75"
        />
      )}

      {/* 底部居中：纯 CSS 镜面玻璃精简 5 键控制胶囊（缩放 + 新标签打开 + 下载） */}
      {target && effectiveViewMode === "pdf" && !loadError && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          className={cn(
            "pointer-events-auto absolute bottom-3.5 left-1/2 z-20 flex h-9 -translate-x-1/2 items-center gap-0.5 rounded-full px-1.5 select-none",
            MIRROR_GLASS_SURFACE_CLASS
          )}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                transition={BUTTON_SPRING}
                disabled={scale <= MIN_SCALE}
                aria-label="缩小"
                onClick={handleZoomOut}
                className={MIRROR_GLASS_ICON_BTN_CLASS}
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

          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                transition={BUTTON_SPRING}
                onClick={handleResetZoom}
                aria-label="重置缩放为适应宽度"
                className="h-7 min-w-[44px] cursor-pointer rounded-full px-1.5 text-center text-xs font-medium tabular-nums transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.1]"
              >
                {Math.round(scale * 100)}%
              </motion.button>
            </TooltipTrigger>
            <TooltipContent>重置为适应宽度</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                transition={BUTTON_SPRING}
                disabled={scale >= MAX_SCALE}
                aria-label="放大"
                onClick={handleZoomIn}
                className={MIRROR_GLASS_ICON_BTN_CLASS}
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

          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                transition={BUTTON_SPRING}
                aria-label="在新标签页打开原件"
                onClick={() => {
                  window.open(
                    currentOpenInNewTabUrl,
                    "_blank",
                    "noopener,noreferrer"
                  )
                }}
                className={MIRROR_GLASS_ICON_BTN_CLASS}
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

          <Tooltip>
            <TooltipTrigger asChild>
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                transition={BUTTON_SPRING}
                aria-label="下载原件"
                onClick={handleDownload}
                className={MIRROR_GLASS_ICON_BTN_CLASS}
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
