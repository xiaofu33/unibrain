import { Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button } from "@/components/ui/button"
import { marked } from "marked"
import {
  Children,
  isValidElement,
  memo,
  type ReactNode,
  useId,
  useMemo,
  useState,
} from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkBreaks from "remark-breaks"
import remarkCjkFriendly from "remark-cjk-friendly"
import remarkGfm from "remark-gfm"
import { CodeBlock, CodeBlockCode, CodeBlockGroup } from "./code-block"

// remark-cjk-friendly 必须置于 remark-gfm 之后，原生解决中文标点紧贴 ** / * / ~~ 的解析边界
const REMARK_PLUGINS = [remarkGfm, remarkCjkFriendly, remarkBreaks]

export type MarkdownProps = {
  children: string
  id?: string
  className?: string
  components?: Partial<Components>
  /** 是否处于流式吐字阶段：仅对最后一个活跃区块的新增文本片段触发 Gemini 柔和淡入 */
  isStreaming?: boolean
}

function parseMarkdownIntoBlocks(markdown: string): string[] {
  const tokens = marked.lexer(markdown)
  return tokens.map((token) => token.raw)
}

function extractLanguage(className?: string): string {
  if (!className) return "plaintext"
  const match = className.match(/language-([\w-]+)/)
  return match ? match[1] : "plaintext"
}

/**
 * 将字符串切分为稳定边界的最小语义单元：
 * - 中文/全角标点按单字切分，保证每个新吐出的汉字都是独立新挂载节点
 * - 英文/数字按词或短段切分，空白独立保留
 * 依托稳定的数组索引 key，已渲染的旧节点在 React 协调时保持原 DOM 不动，绝不重播动画
 */
const TOKEN_REGEX =
  /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]|[^\u4e00-\u9fff\u3000-\u303f\uff00-\uffef\s]+|\s+/g

function renderRevealChildren(children: ReactNode): ReactNode {
  return Children.map(children, (child, childIndex) => {
    if (typeof child === "string") {
      const tokens = child.match(TOKEN_REGEX)
      if (!tokens) return child
      return tokens.map((token, tokenIndex) => (
        <span
          key={`${childIndex}-${tokenIndex}`}
          className="gemini-reveal-token"
        >
          {token}
        </span>
      ))
    }
    if (isValidElement(child)) {
      return child
    }
    return child
  })
}

/** 带语言标签与一键复制能力的代码块容器 */
function CodeBlockWithHeader({
  code,
  language,
  className,
}: {
  code: string
  language: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      // 忽略剪贴板权限异常
    }
  }

  return (
    <CodeBlock className={className}>
      <CodeBlockGroup className="border-b border-(--chat-border) bg-(--chat-code-header-bg) px-3.5 py-1.5">
        <span className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
          {language}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => void handleCopy()}
          className="h-6 gap-1 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground"
        >
          <AppIcon
            icon={Copy01Icon}
            altIcon={Tick02Icon}
            showAlt={copied}
            tone={copied ? "strong" : "subtle"}
            className="size-3.5"
          />
          {copied ? "已复制" : "复制"}
        </Button>
      </CodeBlockGroup>
      <CodeBlockCode code={code} language={language} />
    </CodeBlock>
  )
}

const INITIAL_COMPONENTS: Partial<Components> = {
  code: function CodeComponent({ className, children, ...props }) {
    const isInline =
      !props.node?.position?.start.line ||
      props.node?.position?.start.line === props.node?.position?.end.line

    if (isInline) {
      return (
        <code className={className} {...props}>
          {children}
        </code>
      )
    }

    const language = extractLanguage(className)
    const codeText = String(children).replace(/\n$/, "")

    return (
      <CodeBlockWithHeader
        code={codeText}
        language={language}
        className={className}
      />
    )
  },
  pre: function PreComponent({ children }) {
    return <>{children}</>
  },
  table: function TableComponent({ children, ...props }) {
    return (
      <div className="w-full overflow-x-auto">
        <table {...props}>{children}</table>
      </div>
    )
  },
}

/** 仅用于末尾正在流式增长的活跃区块：对文本叶子节点启用渐显，不破坏任何 Markdown 排版 */
const STREAMING_TEXT_COMPONENTS: Partial<Components> = {
  p: ({ children, ...props }) => (
    <p {...props}>{renderRevealChildren(children)}</p>
  ),
  li: ({ children, ...props }) => (
    <li {...props}>{renderRevealChildren(children)}</li>
  ),
  h1: ({ children, ...props }) => (
    <h1 {...props}>{renderRevealChildren(children)}</h1>
  ),
  h2: ({ children, ...props }) => (
    <h2 {...props}>{renderRevealChildren(children)}</h2>
  ),
  h3: ({ children, ...props }) => (
    <h3 {...props}>{renderRevealChildren(children)}</h3>
  ),
  h4: ({ children, ...props }) => (
    <h4 {...props}>{renderRevealChildren(children)}</h4>
  ),
  strong: ({ children, ...props }) => (
    <strong {...props}>{renderRevealChildren(children)}</strong>
  ),
  em: ({ children, ...props }) => (
    <em {...props}>{renderRevealChildren(children)}</em>
  ),
  blockquote: ({ children, ...props }) => (
    <blockquote {...props}>{renderRevealChildren(children)}</blockquote>
  ),
  td: ({ children, ...props }) => (
    <td {...props}>{renderRevealChildren(children)}</td>
  ),
  th: ({ children, ...props }) => (
    <th {...props}>{renderRevealChildren(children)}</th>
  ),
}

const MemoizedMarkdownBlock = memo(
  function MarkdownBlock({
    content,
    components = INITIAL_COMPONENTS,
  }: {
    content: string
    components?: Partial<Components>
    animateTokens?: boolean
  }) {
    return (
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        components={components}
      >
        {content}
      </ReactMarkdown>
    )
  },
  function propsAreEqual(prevProps, nextProps) {
    return (
      prevProps.content === nextProps.content &&
      prevProps.components === nextProps.components &&
      prevProps.animateTokens === nextProps.animateTokens
    )
  }
)

MemoizedMarkdownBlock.displayName = "MemoizedMarkdownBlock"

function MarkdownComponent({
  children,
  id,
  className,
  components,
  isStreaming = false,
}: MarkdownProps) {
  const generatedId = useId()
  const blockId = id ?? generatedId
  const blocks = useMemo(() => parseMarkdownIntoBlocks(children), [children])

  const staticComponents = useMemo(
    () =>
      components
        ? { ...INITIAL_COMPONENTS, ...components }
        : INITIAL_COMPONENTS,
    [components]
  )

  const streamingComponents = useMemo(
    () => ({
      ...INITIAL_COMPONENTS,
      ...STREAMING_TEXT_COMPONENTS,
      ...components,
    }),
    [components]
  )

  return (
    <div className={className}>
      {blocks.map((block, index) => {
        const isActiveBlock = isStreaming && index === blocks.length - 1
        return (
          <MemoizedMarkdownBlock
            key={`${blockId}-block-${index}`}
            content={block}
            components={isActiveBlock ? streamingComponents : staticComponents}
            animateTokens={isActiveBlock}
          />
        )
      })}
    </div>
  )
}

const Markdown = memo(MarkdownComponent)
Markdown.displayName = "Markdown"

export { Markdown }
