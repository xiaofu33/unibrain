import { File02Icon, LinkSquare02Icon } from "@hugeicons/core-free-icons"
import { AppIcon } from "@/components/ui/app-icon"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import { cn } from "@/lib/utils"
import { createContext, useContext } from "react"

const SourceContext = createContext<{
  href: string
  domain: string
  isInternal: boolean
  onSelect?: () => void
} | null>(null)

function useSourceContext() {
  const ctx = useContext(SourceContext)
  if (!ctx) throw new Error("Source.* must be used inside <Source>")
  return ctx
}

export type SourceProps = {
  href: string
  /** 点击来源时的自定义拦截回调（例如在右侧分屏打开企业制度 PDF 原文） */
  onSelect?: () => void
  children: React.ReactNode
}

export function Source({ href, onSelect, children }: SourceProps) {
  let domain = ""
  let isInternal = false

  if (href.startsWith("/") || href.includes("/static/uploads/")) {
    isInternal = true
    domain = "企业制度原文"
  } else {
    try {
      domain = new URL(href).hostname
    } catch {
      domain = href.split("/").pop() || href
    }
  }

  return (
    <SourceContext.Provider value={{ href, domain, isInternal, onSelect }}>
      <HoverCard openDelay={150} closeDelay={80}>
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
  const { href, domain, isInternal, onSelect } = useSourceContext()
  const labelToShow = label ?? domain.replace("www.", "")

  return (
    <HoverCardTrigger asChild>
      <a
        href={href}
        target={onSelect || isInternal ? undefined : "_blank"}
        rel={onSelect || isInternal ? undefined : "noopener noreferrer"}
        onClick={(e) => {
          if (onSelect) {
            e.preventDefault()
            onSelect()
          }
        }}
        className={cn(
          "inline-flex h-7 max-w-[260px] cursor-pointer items-center gap-1.5 overflow-hidden rounded-full border border-border bg-muted/60 px-2.5 text-xs text-muted-foreground no-underline transition-colors duration-150 hover:border-border/80 hover:bg-accent hover:text-foreground",
          className
        )}
      >
        {isInternal ? (
          <AppIcon
            icon={File02Icon}
            tone="subtle"
            className="size-3.5 shrink-0 text-muted-foreground"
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
        <span className="truncate font-normal">{labelToShow}</span>
        {badge && (
          <span className="shrink-0 rounded-full bg-background/80 px-1.5 py-0.5 text-[10.5px] leading-none text-muted-foreground tabular-nums">
            {badge}
          </span>
        )}
      </a>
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
  const { href, domain, isInternal, onSelect } = useSourceContext()

  return (
    <HoverCardContent
      align="start"
      className={cn("w-80 rounded-xl p-0 shadow-raised", className)}
    >
      <a
        href={href}
        target={onSelect || isInternal ? undefined : "_blank"}
        rel={onSelect || isInternal ? undefined : "noopener noreferrer"}
        onClick={(e) => {
          if (onSelect) {
            e.preventDefault()
            onSelect()
          }
        }}
        className="flex flex-col gap-2 p-3.5 transition-colors hover:bg-accent/40"
      >
        <div className="flex items-center justify-between gap-2">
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
      </a>
    </HoverCardContent>
  )
}
