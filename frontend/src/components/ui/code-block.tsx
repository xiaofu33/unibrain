import { useTheme } from "@/components/theme-provider"
import { cn } from "@/lib/utils"
import React, { useEffect, useState } from "react"
import { codeToHtml } from "shiki"

export type CodeBlockProps = {
  children?: React.ReactNode
  className?: string
} & React.HTMLProps<HTMLDivElement>

function CodeBlock({ children, className, ...props }: CodeBlockProps) {
  return (
    <div
      className={cn(
        "chat-code-block my-[1.25em] flex w-full flex-col overflow-clip rounded-[12px] border border-(--chat-border) bg-(--chat-code-block-bg) text-card-foreground",
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
}

export type CodeBlockCodeProps = {
  code: string
  language?: string
  theme?: string
  className?: string
} & React.HTMLProps<HTMLDivElement>

function CodeBlockCode({
  code,
  language = "plaintext",
  theme,
  className,
  ...props
}: CodeBlockCodeProps) {
  const { resolvedTheme } = useTheme()
  const activeTheme =
    theme ?? (resolvedTheme === "dark" ? "github-dark" : "github-light")
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    async function highlight() {
      if (!code) {
        if (!cancelled) setHighlightedHtml("<pre><code></code></pre>")
        return
      }

      try {
        const html = await codeToHtml(code, {
          lang: language,
          theme: activeTheme,
        })
        if (!cancelled) setHighlightedHtml(html)
      } catch {
        // 遇到未知语言标识时安全降级为 plaintext，避免高亮失败导致报错
        try {
          const fallback = await codeToHtml(code, {
            lang: "plaintext",
            theme: activeTheme,
          })
          if (!cancelled) setHighlightedHtml(fallback)
        } catch {
          if (!cancelled) setHighlightedHtml(null)
        }
      }
    }

    void highlight()
    return () => {
      cancelled = true
    }
  }, [code, language, activeTheme])

  const classNames = cn(
    "w-full overflow-x-auto text-[0.875rem] leading-[1.6]",
    className
  )

  return highlightedHtml ? (
    <div
      className={classNames}
      dangerouslySetInnerHTML={{ __html: highlightedHtml }}
      {...props}
    />
  ) : (
    <div className={classNames} {...props}>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  )
}

export type CodeBlockGroupProps = React.HTMLAttributes<HTMLDivElement>

function CodeBlockGroup({
  children,
  className,
  ...props
}: CodeBlockGroupProps) {
  return (
    <div
      className={cn("flex items-center justify-between", className)}
      {...props}
    >
      {children}
    </div>
  )
}

export { CodeBlockGroup, CodeBlockCode, CodeBlock }
