import { createContext, useContext, useState } from "react"
import { motion } from "motion/react"
import { File02Icon, LinkSquare02Icon } from "@hugeicons/core-free-icons"
import { AppIcon } from "@/components/ui/app-icon"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import { cn } from "@/lib/utils"

interface SourceContextValue {
  href: string
  domain: string
  isInternal: boolean
  active: boolean
  onSelect?: () => void
  closeHoverCard: () => void
}

const SourceContext = createContext<SourceContextValue | null>(null)

function useSourceContext() {
  const ctx = useContext(SourceContext)
  if (!ctx) throw new Error("Source.* must be used inside <Source>")
  return ctx
}

export type SourceProps = {
  href: string
  /** 当前来源是否正在右侧预览面板中查看 */
  active?: boolean
  /** 点击来源时的自定义拦截回调（例如在右侧分屏打开企业制度 PDF 原文） */
  onSelect?: () => void
  children: React.ReactNode
}

export function Source({
  href,
  active = false,
  onSelect,
  children,
}: SourceProps) {
  // 受控 HoverCard 状态：点击引用后立即强制关闭，防止悬浮卡片残留遮挡输入框
  const [open, setOpen] = useState(false)

  const isInternal = href.startsWith("/") || href.includes("/static/uploads/")
  let domain: string

  if (isInternal) {
    domain = "企业制度原文"
  } else {
    try {
      domain = new URL(href).hostname
    } catch {
      domain = href.split("/").pop() || href
    }
  }

  const closeHoverCard = () => setOpen(false)

  return (
    <SourceContext.Provider
      value={{ href, domain, isInternal, active, onSelect, closeHoverCard }}
    >
      <HoverCard
        open={open}
        onOpenChange={setOpen}
        openDelay={160}
        closeDelay={80}
      >
        {children}
      </HoverCard>
    </SourceContext.Provider>
  )
}

export type SourceTriggerProps = {
  label?: string | number
  badge?: string
  showFavicon?: boolean
  className?: string
}

export function SourceTrigger({
  label,
  badge,
  showFavicon = false,
  className,
}: SourceTriggerProps) {
  const { href, domain, isInternal, active, onSelect, closeHoverCard } =
    useSourceContext()
  const labelToShow = label ?? domain.replace("www.", "")

  const triggerClassName = cn(
    "inline-flex h-7 max-w-[260px] cursor-pointer items-center gap-1.5 overflow-hidden rounded-full border px-2.5 text-xs no-underline transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
    active
      ? "border-foreground/25 bg-foreground/[0.08] text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:border-foreground/30 dark:bg-foreground/[0.13]"
      : "border-border bg-muted/60 text-muted-foreground hover:border-foreground/15 hover:bg-accent hover:text-foreground",
    className
  )

  const innerContent = (
    <>
      {isInternal ? (
        <AppIcon
          icon={File02Icon}
          tone={active ? "active" : "subtle"}
          className={cn(
            "size-3.5 shrink-0",
            active ? "text-foreground" : "text-muted-foreground"
          )}
        />
      ) : showFavicon ? (
        <img
          src={`https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(
            href
          )}`}
          alt="favicon"
          width={14}
          height={14}
          className="size-3.5 shrink-0 rounded-full"
        />
      ) : null}
      <span
        className={cn("truncate", active ? "font-medium" : "font-normal")}
      >
        {labelToShow}
      </span>
      {badge && (
        <span
          className={cn(
            "shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] leading-none tabular-nums transition-colors",
            active
              ? "bg-foreground/10 text-foreground font-medium dark:bg-foreground/15"
              : "bg-background/80 text-muted-foreground"
          )}
        >
          {badge}
        </span>
      )}
    </>
  )

  // 内部引用或存在 onSelect 时使用 <button type="button">，彻底消除浏览器左下角 URL 预览条
  if (onSelect || isInternal) {
    return (
      <HoverCardTrigger asChild>
        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          transition={{ duration: 0.12 }}
          aria-pressed={active}
          onClick={() => {
            closeHoverCard()
            onSelect?.()
          }}
          className={triggerClassName}
        >
          {innerContent}
        </motion.button>
      </HoverCardTrigger>
    )
  }

  return (
    <HoverCardTrigger asChild>
      <motion.a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        whileTap={{ scale: 0.97 }}
        transition={{ duration: 0.12 }}
        onClick={closeHoverCard}
        className={triggerClassName}
      >
        {innerContent}
      </motion.a>
    </HoverCardTrigger>
  )
}

export type SourceContentProps = {
  title: string
  description?: string
  meta?: string
  actionHint?: string
  className?: string
}

export function SourceContent({
  title,
  description,
  meta,
  actionHint = "点击在右侧对照原文",
  className,
}: SourceContentProps) {
  const { href, domain, isInternal, onSelect, closeHoverCard } =
    useSourceContext()

  const cardInner = (
    <>
      <div className="flex w-full items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {isInternal ? (
            <AppIcon
              icon={File02Icon}
              tone="subtle"
              className="size-3.5 text-muted-foreground"
            />
          ) : (
            <img
              src={`https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(
                href
              )}`}
              alt="favicon"
              className="size-4 rounded-full"
              width={16}
              height={16}
            />
          )}
          <span className="truncate text-xs text-muted-foreground">
            {meta || domain.replace("www.", "")}
          </span>
        </div>
        <AppIcon
          icon={LinkSquare02Icon}
          tone="subtle"
          className="size-3.5 text-muted-foreground/70"
        />
      </div>

      <div className="line-clamp-2 text-sm leading-snug font-medium text-foreground">
        {title}
      </div>

      {description && (
        <div className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {description}
        </div>
      )}

      {isInternal && (
        <div className="pt-0.5 text-[11px] text-muted-foreground/75">
          {actionHint}
        </div>
      )}
    </>
  )

  return (
    <HoverCardContent
      align="start"
      className={cn("w-80 overflow-hidden rounded-xl p-0 shadow-raised", className)}
    >
      {onSelect || isInternal ? (
        <button
          type="button"
          onClick={() => {
            closeHoverCard()
            onSelect?.()
          }}
          className="flex w-full cursor-pointer flex-col items-start gap-2 p-3.5 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none"
        >
          {cardInner}
        </button>
      ) : (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={closeHoverCard}
          className="flex flex-col gap-2 p-3.5 transition-colors hover:bg-accent/40"
        >
          {cardInner}
        </a>
      )}
    </HoverCardContent>
  )
}
