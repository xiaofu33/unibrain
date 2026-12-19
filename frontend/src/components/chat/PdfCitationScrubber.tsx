import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { AnimatePresence, motion } from "motion/react"
import { cn } from "@/lib/utils"
import type { PreviewCitationItem } from "@/types/api"

/** 超过该页数时启用等比采样，避免刻度尺溢出视口 */
const MAX_FULL_TICKS = 35
const SAMPLED_BASE_SLOTS = 31

/** 微型镜面玻璃气泡样式（与主面板镜面玻璃材质保持一致） */
const SCRUBBER_BUBBLE_GLASS_CLASS =
  "bg-white/84 backdrop-blur-xl backdrop-saturate-180 text-neutral-800 ring-1 ring-black/[0.09] shadow-[0_8px_24px_-4px_rgba(0,0,0,0.09),0_2px_6px_-1px_rgba(0,0,0,0.04),inset_0_1.5px_0_rgba(255,255,255,0.95),inset_0_-1px_0_rgba(0,0,0,0.04)] dark:bg-neutral-900/84 dark:text-neutral-100 dark:ring-white/[0.12] dark:shadow-[0_8px_28px_-4px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.14)]"

interface PdfCitationScrubberProps {
  /** 文档总页数 */
  numPages: number
  /** 当前所在页码（1-based） */
  currentPage: number
  /** 当前文档的 baseUrl（用于筛选属于本文档的引用页） */
  currentDocBaseUrl: string
  /** 本条回答关联的全部引用来源 */
  citations: PreviewCitationItem[]
  /** 点击或拖动刻度跳转至对应页（拖动时使用 instant 避免平滑滚动堆叠） */
  onJumpToPage: (page: number, behavior?: ScrollBehavior) => void
  /** 点击引用页时优先同步选中对应引用项 */
  onSelectCitation?: (item: PreviewCitationItem) => void
}

/** 剥离引用 URL 末尾的 #page=N 锚点用于同文档比对 */
function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  const hashIdx = trimmed.indexOf("#")
  return hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx)
}

/**
 * 右侧纯平极简「引用刻度尺」（零遮挡，双向联动）：
 * - 普通页：极淡灰细短线
 * - AI 引用页：左侧柔和琥珀色微光圆点 + 琥珀色加长短线
 * - 当前所在页：高对比度加长深色短线（暗色模式亮白；若同时为引用页则保留左侧琥珀光点）
 * - 支持悬停磁吸伸长、左侧微型镜面玻璃预览气泡、点击平滑跳页与按住上下拖动快速切页（Scrubbing）
 * - 超过 35 页自动等比采样，强制保留首尾页、当前页及所有 AI 引用页
 */
export function PdfCitationScrubber({
  numPages,
  currentPage,
  currentDocBaseUrl,
  citations,
  onJumpToPage,
  onSelectCitation,
}: PdfCitationScrubberProps) {
  const navRef = useRef<HTMLElement | null>(null)
  const isScrubbingRef = useRef(false)
  const lastScrubbedPageRef = useRef<number | null>(null)
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [isScrubbing, setIsScrubbing] = useState(false)

  // 提取属于当前文档的引用页映射（页码 -> 引用详情）
  const citedPageMap = useMemo(() => {
    const map = new Map<number, PreviewCitationItem>()
    const normalizedCurrent = normalizeBaseUrl(currentDocBaseUrl)
    for (const item of citations) {
      if (!item.page || item.page < 1 || item.page > numPages) continue
      if (normalizeBaseUrl(item.url) !== normalizedCurrent) continue
      if (!map.has(item.page)) {
        map.set(item.page, item)
      }
    }
    return map
  }, [citations, currentDocBaseUrl, numPages])

  // 计算最终显示的刻度页码序列（<= 35 页全量展示，> 35 页等比采样并强制保留首尾/当前/引用页）
  const visiblePages = useMemo(() => {
    if (numPages <= 0) return []
    if (numPages <= MAX_FULL_TICKS) {
      return Array.from({ length: numPages }, (_, i) => i + 1)
    }

    const picked = new Set<number>([1, numPages])
    if (currentPage >= 1 && currentPage <= numPages) {
      picked.add(currentPage)
    }
    for (const page of citedPageMap.keys()) {
      picked.add(page)
    }

    const step = (numPages - 1) / (SAMPLED_BASE_SLOTS - 1)
    for (let i = 0; i < SAMPLED_BASE_SLOTS; i += 1) {
      picked.add(Math.max(1, Math.min(numPages, Math.round(1 + i * step))))
    }

    return Array.from(picked).sort((a, b) => a - b)
  }, [numPages, currentPage, citedPageMap])

  /** 根据指针纵坐标映射到当前刻度索引 */
  const resolveIndexFromClientY = useCallback(
    (clientY: number) => {
      const nav = navRef.current
      if (!nav || visiblePages.length === 0) return null
      const rect = nav.getBoundingClientRect()
      if (rect.height <= 0) return null
      const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
      return Math.min(
        visiblePages.length - 1,
        Math.floor(ratio * visiblePages.length)
      )
    },
    [visiblePages.length]
  )

  const handlePointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const idx = resolveIndexFromClientY(e.clientY)
    if (idx === null) return

    e.currentTarget.setPointerCapture(e.pointerId)
    isScrubbingRef.current = true
    setIsScrubbing(true)
    setHoveredIdx(idx)

    const page = visiblePages[idx]
    lastScrubbedPageRef.current = page
    const citation = citedPageMap.get(page)
    if (citation && onSelectCitation) {
      onSelectCitation(citation)
    } else {
      onJumpToPage(page, "smooth")
    }
  }

  const handlePointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const idx = resolveIndexFromClientY(e.clientY)
    if (idx === null) return
    setHoveredIdx(idx)

    if (!isScrubbingRef.current) return
    const page = visiblePages[idx]
    if (page !== lastScrubbedPageRef.current) {
      lastScrubbedPageRef.current = page
      onJumpToPage(page, "instant")
    }
  }

  const endScrubbing = (e: ReactPointerEvent<HTMLElement>) => {
    if (!isScrubbingRef.current) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    isScrubbingRef.current = false
    lastScrubbedPageRef.current = null
    setIsScrubbing(false)
  }

  if (numPages <= 1 || visiblePages.length === 0) return null

  const tickRowHeightClass =
    visiblePages.length > 26 ? "h-[12px]" : "h-[15px]"

  return (
    <nav
      ref={navRef}
      aria-label="文档页码与引用刻度尺"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endScrubbing}
      onPointerCancel={endScrubbing}
      onPointerLeave={() => {
        if (!isScrubbingRef.current) setHoveredIdx(null)
      }}
      className={cn(
        "pointer-events-auto absolute top-1/2 right-3 z-20 flex max-h-[calc(100%-136px)] -translate-y-1/2 touch-none flex-col items-end justify-center py-2 select-none",
        isScrubbing ? "cursor-grabbing" : "cursor-pointer"
      )}
    >
      {visiblePages.map((page, index) => {
        const isCurrent = page === currentPage
        const citation = citedPageMap.get(page)
        const isCited = Boolean(citation)
        const isHovered = hoveredIdx === index

        // 高斯磁吸权重：悬停或拖动时邻近刻度平滑伸长
        const dist = hoveredIdx === null ? 99 : Math.abs(index - hoveredIdx)
        const magnetic =
          hoveredIdx === null ? 0 : Math.exp(-(dist * dist) / 2.8)

        // 严格对齐规范：普通页 10px (w-2.5)，引用页 16px (w-4)，当前页 20px (w-5)
        const baseWidth = isCurrent ? 20 : isCited ? 16 : 10
        const tickWidth = Math.round(baseWidth + magnetic * 10)
        const tickHeight = isCurrent || isHovered ? 2 : isCited ? 2 : 1.5

        const previewDetail = citation?.sectionPath || citation?.meta || ""

        return (
          <div
            key={page}
            role="button"
            tabIndex={0}
            aria-label={
              isCited
                ? `跳转到第 ${page} 页（AI 引用）`
                : `跳转到第 ${page} 页`
            }
            aria-current={isCurrent ? "page" : undefined}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                if (citation && onSelectCitation) {
                  onSelectCitation(citation)
                } else {
                  onJumpToPage(page, "smooth")
                }
              }
            }}
            className={cn(
              "relative flex w-9 items-center justify-end pr-0.5 focus:outline-none",
              tickRowHeightClass
            )}
          >
            {/* 左侧微型镜面玻璃预览气泡 */}
            <AnimatePresence>
              {isHovered && (
                <motion.div
                  initial={{ opacity: 0, x: 6, scale: 0.96 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, x: 4, scale: 0.97 }}
                  transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
                  className={cn(
                    "pointer-events-none absolute right-10 z-30 max-w-[220px] rounded-xl px-2.5 py-1.5 text-left",
                    SCRUBBER_BUBBLE_GLASS_CLASS
                  )}
                >
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                    {isCited && (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.55)]" />
                    )}
                    <span className="font-mono text-[11.5px] font-semibold tabular-nums">
                      第 {page} 页
                    </span>
                    <span className="font-mono text-[10.5px] text-neutral-400 tabular-nums">
                      / {numPages}
                    </span>
                  </div>
                  {previewDetail && (
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-amber-700/95 dark:text-amber-300/90">
                      {previewDetail}
                    </p>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {/* AI 引用页左侧柔和琥珀色微光圆点 */}
            {isCited && (
              <span
                className={cn(
                  "mr-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.55)] transition-transform duration-150",
                  isHovered && "scale-125"
                )}
              />
            )}

            {/* 水平页码刻度短线 */}
            <motion.span
              animate={{ width: tickWidth, height: tickHeight }}
              transition={{ type: "spring", stiffness: 520, damping: 34 }}
              className={cn(
                "block rounded-full transition-colors duration-150",
                isCurrent
                  ? "bg-neutral-900 dark:bg-neutral-100"
                  : isCited
                    ? "bg-amber-500/90 dark:bg-amber-400/90"
                    : isHovered
                      ? "bg-neutral-700 dark:bg-neutral-200"
                      : "bg-neutral-400/45 dark:bg-neutral-500/45"
              )}
            />
          </div>
        )
      })}
    </nav>
  )
}
