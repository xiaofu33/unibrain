import { useEffect, useRef, useState } from "react"
import { AnimatePresence, motion } from "motion/react"
import type { StickToBottomContext } from "use-stick-to-bottom"
import {
  ArrowDown01Icon,
  Award01Icon,
  Calendar03Icon,
  Copy01Icon,
  Delete02Icon,
  File02Icon,
  PencilEdit02Icon,
  RefreshIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Tick02Icon,
  UserCheck01Icon,
  Wifi01Icon,
} from "@hugeicons/core-free-icons"
import { AppIcon } from "@/components/ui/app-icon"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  ChatContainerContent,
  ChatContainerRoot,
  ChatContainerScrollAnchor,
} from "@/components/ui/chat-container"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Loader } from "@/components/ui/loader"
import {
  Message,
  MessageAction,
  MessageActions,
} from "@/components/ui/message"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { PromptSuggestion } from "@/components/ui/prompt-suggestion"
import { ScrollButton } from "@/components/ui/scroll-button"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import { SystemMessage } from "@/components/ui/system-message"
import { Textarea } from "@/components/ui/textarea"
import { MarkdownContent } from "@/components/chat/MarkdownContent"
import { PdfPreviewPanel } from "@/components/chat/PdfPreviewPanel"
import { PromptBar } from "@/components/chat/PromptBar"
import { useSmoothStream } from "@/hooks/use-smooth-stream"
import { cn } from "@/lib/utils"
import type {
  ChatMessage,
  DocumentInfo,
  FeedbackRating,
  PreviewTarget,
} from "@/types/api"

interface ChatViewProps {
  sessionTitle: string | null
  /** 主动切换历史会话的序号，用于重置滚动位置到顶部而非自动滚底 */
  sessionSwitchKey: number
  messages: ChatMessage[]
  documents: DocumentInfo[]
  isLoadingMessages: boolean
  isStreaming: boolean
  previewTarget: PreviewTarget | null
  onSendMessage: (question: string) => void
  onStopStreaming: () => void
  onRegenerate: (aiMessageId: string) => void
  onUploadFiles: (files: File[]) => Promise<void>
  onFeedback: (
    aiMessageId: string,
    rating: FeedbackRating,
    reason?: string,
    expectedNotes?: string
  ) => Promise<void> | void
  onOpenPreview: (target: PreviewTarget) => void
  onClosePreview: () => void
  onRenameSession?: () => void
  onDeleteSession?: () => void
}

const QUICK_PROMPTS = [
  {
    title: "年休假天数与结转规定",
    icon: Calendar03Icon,
    question: "工作满5年有多少天年假？当年没休完可以跨年结转吗？",
  },
  {
    title: "WiFi 考勤打卡指引",
    icon: Wifi01Icon,
    question: "公司 WiFi 打卡具体怎么操作？连不上怎么办？",
  },
  {
    title: "2024版员工职级晋升标准",
    icon: Award01Icon,
    question: "2024版员工职级体系里，晋升需要满足哪些条件？",
  },
  {
    title: "新员工试用期与转正流程",
    icon: UserCheck01Icon,
    question: "新员工试用期多久？转正需要准备哪些材料和流程？",
  },
]

/** 点踩时的结构化 Badcase 归因快捷标签，便于后期评测闭环分析 */
const BADCASE_REASONS = [
  "检索遗漏",
  "引用不准",
  "回答幻觉",
  "制度已过时",
  "表述不清",
] as const

interface AssistantMessageItemProps {
  msg: ChatMessage
  documents: DocumentInfo[]
  isLastAi: boolean
  isStreamingGlobal: boolean
  copiedId: string | null
  expandedBadcaseId: string | null
  activePreviewTarget: PreviewTarget | null
  onCopy: (id: string, text: string) => void
  onRegenerate: (aiMessageId: string) => void
  onRate: (msg: ChatMessage, rating: FeedbackRating) => void
  onSubmitBadcase: (
    msgId: string,
    reason: string,
    expectedNotes: string
  ) => Promise<void> | void
  onExpandBadcase: (msgId: string | null) => void
  onOpenPreview: (target: PreviewTarget) => void
}

/** 单条 AI 消息渲染单元：内置 rAF 平滑吐字缓冲队列，互不干扰历史消息 */
function AssistantMessageItem({
  msg,
  documents,
  isLastAi,
  isStreamingGlobal,
  copiedId,
  expandedBadcaseId,
  activePreviewTarget,
  onCopy,
  onRegenerate,
  onRate,
  onSubmitBadcase,
  onExpandBadcase,
  onOpenPreview,
}: AssistantMessageItemProps) {
  const { displayedText, isRevealing } = useSmoothStream(
    msg.content,
    Boolean(msg.isStreaming)
  )
  const [selectedReason, setSelectedReason] = useState<string>(
    msg.feedback?.reason ?? BADCASE_REASONS[0]
  )
  const [noteInput, setNoteInput] = useState("")
  const [isSubmittingFeedback, setIsSubmittingFeedback] = useState(false)

  const showActions = !isRevealing && !msg.error && Boolean(msg.content)
  const isDown = msg.feedback?.rating === "down"
  const isUp = msg.feedback?.rating === "up"
  const popoverOpen = expandedBadcaseId === msg.id

  const handleConfirmBadcase = async () => {
    setIsSubmittingFeedback(true)
    try {
      await onSubmitBadcase(msg.id, selectedReason, noteInput.trim())
      setNoteInput("")
      onExpandBadcase(null)
    } finally {
      setIsSubmittingFeedback(false)
    }
  }

  return (
    <Message className="group flex-col">
      <div className="flex w-full min-w-0 flex-col gap-2">
        {msg.error ? (
          <SystemMessage
            variant="error"
            fill
            cta={{
              label: "重新生成",
              variant: "outline",
              onClick: () => onRegenerate(msg.id),
            }}
          >
            回答生成失败：{msg.error}
          </SystemMessage>
        ) : isRevealing && !displayedText ? (
          <div className="py-1.5">
            <Loader variant="typing" size="md" />
          </div>
        ) : (
          <MarkdownContent
            id={msg.id}
            content={displayedText}
            isStreaming={isRevealing}
            documents={documents}
            activePreviewTarget={activePreviewTarget}
            onOpenPreview={onOpenPreview}
          />
        )}

        {/* AI 回复底部操作栏：复制 / 重新生成 / 赞 / 踩（Badcase 闭环） */}
        {showActions && (
          <div className="flex flex-col gap-2 pt-0.5">
            <MessageActions
              className={cn(
                "transition-opacity duration-150",
                isLastAi || isUp || isDown
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100"
              )}
            >
              <MessageAction
                tooltip={copiedId === msg.id ? "已复制" : "复制回复"}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="复制回复"
                  onClick={() => onCopy(msg.id, msg.content)}
                  className={cn(
                    "rounded-lg text-muted-foreground hover:text-foreground",
                    copiedId === msg.id && "text-foreground"
                  )}
                >
                  <AppIcon
                    icon={Copy01Icon}
                    altIcon={Tick02Icon}
                    showAlt={copiedId === msg.id}
                    tone={copiedId === msg.id ? "strong" : "subtle"}
                    className="size-3.5"
                  />
                </Button>
              </MessageAction>

              <MessageAction tooltip="重新生成">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="重新生成"
                  disabled={isStreamingGlobal}
                  onClick={() => onRegenerate(msg.id)}
                  className="rounded-lg text-muted-foreground hover:text-foreground"
                >
                  <AppIcon
                    icon={RefreshIcon}
                    tone="subtle"
                    className="size-3.5"
                  />
                </Button>
              </MessageAction>

              <MessageAction tooltip="回答有帮助">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="回答有帮助"
                  aria-pressed={isUp}
                  onClick={() => onRate(msg, "up")}
                  className={cn(
                    "rounded-lg text-muted-foreground hover:text-foreground",
                    isUp && "bg-accent text-foreground"
                  )}
                >
                  <AppIcon
                    icon={ThumbsUpIcon}
                    tone={isUp ? "strong" : "subtle"}
                    className="size-3.5"
                  />
                </Button>
              </MessageAction>

              <Popover
                open={popoverOpen}
                onOpenChange={(open) => {
                  if (open) {
                    setSelectedReason(
                      msg.feedback?.reason ?? BADCASE_REASONS[0]
                    )
                    onExpandBadcase(msg.id)
                  } else {
                    onExpandBadcase(null)
                  }
                }}
              >
                <MessageAction
                  tooltip={
                    msg.feedback?.reason
                      ? `已上报 Bad Case：${msg.feedback.reason}`
                      : "反馈问题（上报 Bad Case）"
                  }
                >
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="反馈问题"
                      aria-pressed={isDown}
                      className={cn(
                        "rounded-lg text-muted-foreground hover:text-foreground",
                        isDown &&
                          "bg-destructive/10 text-destructive hover:text-destructive"
                      )}
                    >
                      <AppIcon
                        icon={ThumbsDownIcon}
                        tone={isDown ? "strong" : "subtle"}
                        className="size-3.5"
                      />
                    </Button>
                  </PopoverTrigger>
                </MessageAction>

                <PopoverContent
                  align="start"
                  side="top"
                  sideOffset={8}
                  className="w-80 gap-3 rounded-xl p-3.5 shadow-raised"
                >
                  <div className="text-xs font-medium text-foreground">
                    标记 Bad Case
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {BADCASE_REASONS.map((reason) => {
                      const active = selectedReason === reason
                      return (
                        <Button
                          key={reason}
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => setSelectedReason(reason)}
                          className={cn(
                            "h-6 rounded-full border px-2.5 text-xs font-normal",
                            active
                              ? "border-destructive/35 bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive"
                              : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                          )}
                        >
                          {reason}
                        </Button>
                      )
                    })}
                  </div>

                  <Textarea
                    value={noteInput}
                    onChange={(e) => setNoteInput(e.target.value)}
                    placeholder="可选：补充期望答案或错误点"
                    rows={2}
                    className="min-h-14 resize-none rounded-lg text-xs"
                  />

                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => onExpandBadcase(null)}
                      className="rounded-lg"
                    >
                      取消
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      disabled={isSubmittingFeedback}
                      onClick={() => void handleConfirmBadcase()}
                      className="rounded-lg"
                    >
                      {isSubmittingFeedback ? "提交中..." : "提交"}
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>

              {isDown && msg.feedback?.reason && (
                <Badge
                  variant="destructive"
                  className="ml-1 cursor-pointer font-normal"
                  onClick={() => onExpandBadcase(msg.id)}
                >
                  {msg.feedback.reason}
                </Badge>
              )}
            </MessageActions>
          </div>
        )}
      </div>
    </Message>
  )
}

/**
 * 基于 prompt-kit 全套原语构建的企业制度问答主画布：
 * - ChatContainer + ScrollButton：流式贴底跟随、上滑自由浏览、悬浮回到底部
 * - Message + MessageActions：统一气泡排版与复制/重新生成/赞踩 Badcase 反馈闭环
 * - Markdown + Source：分块流式渲染、代码高亮与制度原文悬浮预览胶囊
 * - PromptInput + PromptSuggestion：极简原生输入框（支持上传制度文件）与快捷提问
 */
export function ChatView({
  sessionTitle,
  sessionSwitchKey,
  messages,
  documents,
  isLoadingMessages,
  isStreaming,
  previewTarget,
  onSendMessage,
  onStopStreaming,
  onRegenerate,
  onUploadFiles,
  onFeedback,
  onOpenPreview,
  onClosePreview,
  onRenameSession,
  onDeleteSession,
}: ChatViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [expandedBadcaseId, setExpandedBadcaseId] = useState<string | null>(
    null
  )
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true
  )
  // 宽屏下右侧预览面板可微调宽度（百分比，避免生硬通顶分割线）
  const [previewWidthPct, setPreviewWidthPct] = useState<number>(46)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const isResizingRef = useRef(false)
  const stickToBottomRef = useRef<StickToBottomContext | null>(null)

  // 仅当用户主动发送新消息开始流式输出时才滚到底部，切换历史对话保持在顶部
  const handleSendAndScroll = (question: string) => {
    onSendMessage(question)
    requestAnimationFrame(() => {
      void stickToBottomRef.current?.scrollToBottom("smooth")
    })
  }

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)")
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])

  // 按 Escape 关闭右侧原文预览面板（不干扰输入框内快捷键）
  useEffect(() => {
    if (!previewTarget) return
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA") return
      onClosePreview()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [previewTarget, onClosePreview])

  // 宽屏无痕拖拽手柄：仅在拖拽时更新右侧卡片宽度
  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    isResizingRef.current = true
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (!isResizingRef.current || !containerRef.current) return
      const rect = containerRef.current.getBoundingClientRect()
      if (rect.width <= 0) return
      const rightPct = ((rect.right - moveEvent.clientX) / rect.width) * 100
      setPreviewWidthPct(Math.min(60, Math.max(32, rightPct)))
    }

    const onPointerUp = () => {
      isResizingRef.current = false
      document.body.style.cursor = ""
      document.body.style.userSelect = ""
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("pointerup", onPointerUp)
    }

    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("pointerup", onPointerUp)
  }

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      toast.success("已复制回复内容")
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800)
    } catch {
      toast.error("复制失败，请手动选择文本")
    }
  }

  const handleRate = (msg: ChatMessage, rating: FeedbackRating) => {
    void onFeedback(msg.id, rating, rating === "down" ? msg.feedback?.reason : undefined)
    if (rating === "up") {
      setExpandedBadcaseId((curr) => (curr === msg.id ? null : curr))
      toast.success("感谢反馈，已记录正向样本")
    }
  }

  const handleSubmitBadcase = async (
    msgId: string,
    reason: string,
    expectedNotes: string
  ) => {
    await onFeedback(msgId, "down", reason, expectedNotes)
  }

  /** 将当前多轮对话整理为 Markdown 文本，供复制或导出使用 */
  const buildConversationMarkdown = () => {
    const title = sessionTitle || "未命名对话"
    const sections = messages
      .filter((m) => m.sender === "user" || m.sender === "ai")
      .map((m) => {
        const role = m.sender === "user" ? "## 提问" : "## 回答"
        return `${role}\n\n${m.content.trim()}`
      })
    return `# ${title}\n\n${sections.join("\n\n---\n\n")}\n`
  }

  const handleCopyConversation = async () => {
    if (messages.length === 0) return
    try {
      await navigator.clipboard.writeText(buildConversationMarkdown())
      toast.success("已复制整段对话（Markdown）")
    } catch {
      toast.error("复制失败，请手动选择内容")
    }
  }

  const handleExportMarkdown = () => {
    if (messages.length === 0) return
    const safeName = (sessionTitle || "conversation")
      .replace(/[\\/:*?"<>|]+/g, "_")
      .slice(0, 60)
    const blob = new Blob([buildConversationMarkdown()], {
      type: "text/markdown;charset=utf-8",
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${safeName}.md`
    a.click()
    URL.revokeObjectURL(url)
    toast.success(`已导出 ${safeName}.md`)
  }

  const isEmptyState = !isLoadingMessages && messages.length === 0
  const lastAiMessageId = [...messages]
    .reverse()
    .find((m) => m.sender === "ai")?.id

  const chatPane = (
    <div className="relative flex h-full min-w-0 flex-col bg-background">
      {/* 悬浮无边框顶栏 + 顶部背景色柔和渐隐遮罩（ChatGPT macOS 风格） */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20">
        {!isEmptyState && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-[84px] bg-[linear-gradient(to_bottom,var(--background)_0%,color-mix(in_oklch,var(--background)_92%,transparent)_48%,color-mix(in_oklch,var(--background)_55%,transparent)_74%,transparent_100%)]"
          />
        )}

        <div className="relative flex h-12 items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-1.5">
            <SidebarTrigger className="pointer-events-auto size-8 rounded-lg text-muted-foreground hover:text-foreground md:hidden" />

            {sessionTitle && !isEmptyState && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    title={sessionTitle}
                    className="pointer-events-auto inline-flex max-w-[min(68vw,420px)] min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-accent/70"
                  >
                    <span className="truncate text-[15.5px] leading-tight font-semibold tracking-[-0.015em] text-foreground">
                      {sessionTitle}
                    </span>
                    <AppIcon
                      icon={ArrowDown01Icon}
                      tone="subtle"
                      className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/75"
                    />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" sideOffset={6} className="w-44">
                  <DropdownMenuGroup>
                    {onRenameSession && (
                      <DropdownMenuItem onClick={onRenameSession}>
                        <AppIcon icon={PencilEdit02Icon} />
                        <span>重命名</span>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      disabled={messages.length === 0}
                      onClick={() => void handleCopyConversation()}
                    >
                      <AppIcon icon={Copy01Icon} />
                      <span>复制整段对话</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={messages.length === 0}
                      onClick={handleExportMarkdown}
                    >
                      <AppIcon icon={File02Icon} />
                      <span>导出 Markdown</span>
                    </DropdownMenuItem>
                  </DropdownMenuGroup>

                  {onDeleteSession && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={onDeleteSession}
                        >
                          <AppIcon icon={Delete02Icon} />
                          <span>删除对话</span>
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </header>

      {isEmptyState ? (
        /* 新对话居中态：欢迎语 → 极简原生 PromptInput → PromptSuggestion 快捷建议 → 底部免责提示 */
        <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-4 pb-[12vh] sm:px-6">
          <div className="w-full max-w-3xl">
            <h2 className="mb-7 text-center text-[28px] leading-[36px] font-normal tracking-normal text-foreground">
              Xiaofu，我能帮你做些什么？
            </h2>

            <PromptBar
              isStreaming={isStreaming}
              onSend={handleSendAndScroll}
              onStopStreaming={onStopStreaming}
              onUploadFiles={onUploadFiles}
            />

            <div className="mt-4 flex flex-col gap-1 px-1">
              {QUICK_PROMPTS.map((item) => (
                <PromptSuggestion
                  key={item.title}
                  variant="ghost"
                  size="sm"
                  onClick={() => handleSendAndScroll(item.question)}
                  className="h-10 justify-start gap-3 rounded-xl px-3 text-[14.5px] font-normal text-foreground/45 hover:bg-accent/60 hover:text-foreground"
                >
                  <AppIcon
                    icon={item.icon}
                    tone="subtle"
                    className="size-[17px] text-foreground/30"
                  />
                  <span className="truncate">{item.title}</span>
                </PromptSuggestion>
              ))}
            </div>
          </div>

          <p className="pointer-events-none absolute inset-x-0 bottom-4 text-center text-[11px] text-muted-foreground/55">
            回答依据企业制度原文生成，建议点击来源卡片核对条款
          </p>
        </div>
      ) : (
        /* 对话态：全高滚动消息流 + 顶部渐隐悬浮顶栏 + 底部渐变模糊悬浮输入框 */
        <div className="relative min-h-0 flex-1">
          <ChatContainerRoot
            key={sessionSwitchKey}
            initial={false}
            contextRef={stickToBottomRef}
            className="relative h-full w-full"
          >
            <ChatContainerContent className="mx-auto w-full max-w-3xl gap-6 px-4 pt-16 pb-36 sm:px-6">
                {isLoadingMessages ? (
                  <div className="flex flex-col gap-4 pt-4">
                    <div className="flex justify-end">
                      <Skeleton className="h-10 w-56 rounded-2xl" />
                    </div>
                    <div className="flex flex-col gap-2">
                      <Skeleton className="h-4 w-3/4" />
                      <Skeleton className="h-4 w-5/6" />
                      <Skeleton className="h-4 w-1/2" />
                    </div>
                  </div>
                ) : (
                  messages.map((msg) => {
                    if (msg.sender === "system") {
                      return (
                        <SystemMessage
                          key={msg.id}
                          variant={msg.systemVariant ?? "action"}
                          fill
                        >
                          {msg.content}
                        </SystemMessage>
                      )
                    }

                    if (msg.sender === "user") {
                      return (
                        <Message key={msg.id} className="justify-end">
                          <div className="chat-user-bubble">{msg.content}</div>
                        </Message>
                      )
                    }

                    return (
                      <AssistantMessageItem
                        key={msg.id}
                        msg={msg}
                        documents={documents}
                        isLastAi={msg.id === lastAiMessageId}
                        isStreamingGlobal={isStreaming}
                        copiedId={copiedId}
                        expandedBadcaseId={expandedBadcaseId}
                        activePreviewTarget={previewTarget}
                        onCopy={(id, text) => void handleCopy(id, text)}
                        onRegenerate={onRegenerate}
                        onRate={handleRate}
                        onSubmitBadcase={handleSubmitBadcase}
                        onExpandBadcase={setExpandedBadcaseId}
                        onOpenPreview={onOpenPreview}
                      />
                    )
                  })
                )}
              <ChatContainerScrollAnchor />
            </ChatContainerContent>

            {/* 离开底部时固定在聊天区右下角（输入框上方右侧）的滚动回底按钮 */}
            <div className="absolute right-6 bottom-32 z-20">
              <ScrollButton className="shadow-sm" />
            </div>
          </ChatContainerRoot>

          {/* 底部悬浮输入框 + 上边缘强毛玻璃渐变模糊遮罩 */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 px-4 pt-14 pb-4 sm:px-6">
            {/* 渐进式强毛玻璃模糊层（顶部透明，快速过渡至高强度虚化） */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 backdrop-blur-xl [mask-image:linear-gradient(to_bottom,transparent_0%,black_32%,black_100%)]"
            />
            {/* 轻度底色渐变托底，保留底层文字被强虚化后的通透悬浮质感 */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-background/85 via-background/40 to-transparent"
            />

            <div className="pointer-events-auto relative mx-auto w-full max-w-3xl">
              {/* 输入框容器外侧顶部极薄纯色渐隐缓冲条（28px），与顶部栏淡出过渡上下呼应且无断层 */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-full h-7 bg-gradient-to-t from-background via-background/90 to-transparent"
              />
              <PromptBar
                isStreaming={isStreaming}
                onSend={handleSendAndScroll}
                onStopStreaming={onStopStreaming}
                onUploadFiles={onUploadFiles}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full min-w-0 overflow-hidden bg-background"
    >
      {/* 左侧主对话区：保持稳定挂载，切换预览态时不卸载、不丢失滚动位置 */}
      <div className="min-w-0 flex-1">{chatPane}</div>

      {/* 宽屏（>= 1024px）：通顶通底平铺分屏 + 纯横向轻微滑入/淡出动效 */}
      <AnimatePresence initial={false}>
        {isDesktop && previewTarget && (
          <motion.aside
            key="desktop-pdf-preview"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 20 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            style={{ width: `${previewWidthPct}%` }}
            className="relative h-full min-w-[360px] shrink-0"
          >
            {/* 无痕边缘拖拽调宽区（hover 时显现极简短把手） */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="调整原文预览宽度"
              onPointerDown={handleResizeStart}
              className="group absolute inset-y-4 -left-1.5 z-30 flex w-3 cursor-col-resize items-center justify-center"
            >
              <div className="h-10 w-1 rounded-full bg-foreground/0 transition-colors duration-150 group-hover:bg-foreground/20 group-active:bg-foreground/35" />
            </div>

            <PdfPreviewPanel
              target={previewTarget}
              onSelectTarget={onOpenPreview}
              onClose={onClosePreview}
            />
          </motion.aside>
        )}
      </AnimatePresence>

      {/* 中等及以下视口（< 1024px）：全高覆盖抽屉，完全不挤压左侧对话排版 */}
      <AnimatePresence>
        {!isDesktop && previewTarget && (
          <>
            <motion.div
              key="drawer-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={onClosePreview}
              aria-hidden="true"
              className="fixed inset-0 z-30 bg-black/20 backdrop-blur-[1px] dark:bg-black/45"
            />
            <motion.aside
              key="drawer-pdf-preview"
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 18 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="fixed inset-y-0 right-0 z-40 w-[min(92vw,560px)] shadow-[0_12px_40px_rgba(0,0,0,0.14)] dark:shadow-[0_16px_48px_rgba(0,0,0,0.5)]"
            >
              <PdfPreviewPanel
                target={previewTarget}
                onSelectTarget={onOpenPreview}
                onClose={onClosePreview}
              />
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </div>
  )
}
