import { useEffect, useRef, useState } from "react"
import {
  AlertCircle,
  ArrowUp,
  Award,
  CalendarDays,
  Check,
  Copy,
  PanelRight,
  Sparkles,
  Square,
  UserCheck,
  Wifi,
} from "lucide-react"
import { toast } from "sonner"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { MarkdownContent } from "@/components/chat/MarkdownContent"
import { PdfPreviewPanel } from "@/components/chat/PdfPreviewPanel"
import type { ChatMessage, PreviewTarget } from "@/types/api"

interface ChatViewProps {
  sessionTitle: string | null
  messages: ChatMessage[]
  isLoadingMessages: boolean
  isStreaming: boolean
  previewTarget: PreviewTarget | null
  onSendMessage: (question: string) => void
  onStopStreaming: () => void
  onOpenPreview: (target: PreviewTarget) => void
  onClosePreview: () => void
}

const QUICK_PROMPTS = [
  {
    title: "年休假天数与结转规定",
    icon: CalendarDays,
    question: "工作满5年有多少天年假？当年没休完可以跨年结转吗？",
  },
  {
    title: "WiFi 考勤打卡指引",
    icon: Wifi,
    question: "公司 WiFi 打卡具体怎么操作？连不上怎么办？",
  },
  {
    title: "2024版员工职级晋升标准",
    icon: Award,
    question: "2024版员工职级体系里，晋升需要满足哪些条件？",
  },
  {
    title: "新员工试用期与转正流程",
    icon: UserCheck,
    question: "新员工试用期多久？转正需要准备哪些材料和流程？",
  },
]

/** 极简无框通透聊天主画布（零冗余标签与硬横线，柔和浅灰用户气泡，紧凑底部悬浮输入框） */
export function ChatView({
  sessionTitle,
  messages,
  isLoadingMessages,
  isStreaming,
  previewTarget,
  onSendMessage,
  onStopStreaming,
  onOpenPreview,
  onClosePreview,
}: ChatViewProps) {
  const [input, setInput] = useState("")
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true
  )
  const bottomRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)")
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches)
    setIsDesktop(mq.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])

  // 消息更新或流式输出时平滑滚动到底部
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [messages])

  const handleSubmit = () => {
    const trimmed = input.trim()
    if (!trimmed || isStreaming) return
    setInput("")
    onSendMessage(trimmed)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      handleSubmit()
    }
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

  const isEmptyState = !isLoadingMessages && messages.length === 0
  const hasInput = input.trim().length > 0

  // 复用的极简胶囊输入框：空输入时灰态禁用，有输入时切换为参考图同款 #2C67C5 蓝色圆形发送键
  const composerBox = (
    <div className="flex items-end gap-2 rounded-[28px] border border-border bg-card py-2.5 pr-2.5 pl-5 shadow-[0_4px_24px_rgba(0,0,0,0.04)] transition-all focus-within:border-foreground/15 focus-within:shadow-[0_6px_28px_rgba(0,0,0,0.06)]">
      <Textarea
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="问点关于公司制度的问题…"
        rows={1}
        className="max-h-36 min-h-8 flex-1 resize-none border-0 bg-transparent px-0 py-1 text-[14.5px] leading-6 font-normal tracking-normal shadow-none placeholder:text-muted-foreground/70 focus-visible:ring-0"
      />

      {isStreaming ? (
        <Button
          type="button"
          variant="secondary"
          size="icon"
          aria-label="停止生成"
          onClick={onStopStreaming}
          className="size-8 shrink-0 rounded-full"
        >
          <Square className="size-3.5 fill-current" />
        </Button>
      ) : (
        <button
          type="button"
          aria-label="发送"
          disabled={!hasInput}
          onClick={handleSubmit}
          className={
            hasInput
              ? "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#2C67C5] text-white shadow-xs transition-all duration-150 hover:bg-[#2457AB] active:scale-95"
              : "flex size-8 shrink-0 cursor-default items-center justify-center rounded-full bg-muted text-muted-foreground/60 transition-all duration-150"
          }
        >
          <ArrowUp className="size-4 stroke-[2.25]" />
        </button>
      )}
    </div>
  )

  const chatPane = (
    <div className="flex h-full min-w-0 flex-col bg-background">
      {/* 极简通透顶栏：无重复面包屑、无右侧 Badge、无底部全宽分割横线 */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <SidebarTrigger className="size-8 rounded-lg text-muted-foreground hover:text-foreground md:hidden" />
          {sessionTitle && (
            <h1 className="truncate text-sm font-normal tracking-normal text-foreground">
              {sessionTitle}
            </h1>
          )}
        </div>

        {previewTarget && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClosePreview}
            className="rounded-lg text-muted-foreground hover:text-foreground"
          >
            <PanelRight data-icon="inline-start" />
            收起原文
          </Button>
        )}
      </header>

      {isEmptyState ? (
        /* 新对话居中态：标题 → 悬浮胶囊输入框 → 极简无框纵向快捷建议 */
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-4 pb-16 sm:px-6">
          <div className="w-full max-w-2xl">
            <h2 className="mb-7 text-center text-[28px] leading-snug font-normal tracking-normal text-foreground">
              Xiaofu，我能帮你做些什么？
            </h2>

            {composerBox}

            <div className="mt-4 flex flex-col gap-0.5 px-2.5">
              {QUICK_PROMPTS.map((item) => {
                const Icon = item.icon
                return (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => onSendMessage(item.question)}
                    className="group flex items-center gap-3 rounded-xl px-2.5 py-2 text-left text-sm font-normal tracking-normal text-muted-foreground/85 transition-colors hover:bg-accent/60 hover:text-foreground"
                  >
                    <Icon
                      strokeWidth={1.75}
                      className="size-4 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground/85"
                    />
                    <span className="truncate">{item.title}</span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* 对话消息滚动流 */}
          <div className="min-h-0 flex-1 overflow-y-auto px-4 sm:px-6">
            <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-6 py-4">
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
                <div className="flex flex-col gap-6 pt-1">
                  {messages.map((msg) => {
                    if (msg.sender === "user") {
                      return (
                        <div key={msg.id} className="flex justify-end">
                          {/* 柔和浅灰底 + 深色文字用户气泡，自然轻盈 */}
                          <div className="max-w-[78%] rounded-2xl bg-muted px-4 py-2.5 text-[14.5px] leading-[1.7] font-normal tracking-normal text-foreground">
                            {msg.content}
                          </div>
                        </div>
                      )
                    }

                    return (
                      <div key={msg.id} className="group flex items-start gap-3">
                        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
                          <Sparkles className="size-3.5" />
                        </div>

                        <div className="flex min-w-0 flex-1 flex-col gap-2">
                          {msg.error ? (
                            <Alert variant="destructive">
                              <AlertCircle />
                              <AlertTitle>回答生成失败</AlertTitle>
                              <AlertDescription>{msg.error}</AlertDescription>
                            </Alert>
                          ) : msg.isStreaming && !msg.content ? (
                            <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
                              <Spinner />
                              <span>正在检索制度库…</span>
                            </div>
                          ) : (
                            <MarkdownContent
                              content={msg.content}
                              onOpenPreview={onOpenPreview}
                            />
                          )}

                          {!msg.isStreaming && !msg.error && msg.content && (
                            <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => handleCopy(msg.id, msg.content)}
                                className="rounded-lg text-muted-foreground hover:text-foreground"
                              >
                                {copiedId === msg.id ? (
                                  <Check data-icon="inline-start" />
                                ) : (
                                  <Copy data-icon="inline-start" />
                                )}
                                {copiedId === msg.id ? "已复制" : "复制"}
                              </Button>
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          </div>

          {/* 底部悬浮胶囊输入框 */}
          <div className="shrink-0 px-4 pt-1 pb-3 sm:px-6">
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-1.5">
              {composerBox}

              <p className="text-center text-[11px] text-muted-foreground/55">
                回答依据企业制度原文生成，建议点击引用核对条款
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  )

  // 桌面端且有预览目标时启用左右可拖拽 Resizable 分屏
  if (isDesktop && previewTarget) {
    return (
      <ResizablePanelGroup orientation="horizontal" className="h-full">
        <ResizablePanel defaultSize={58} minSize={36}>
          {chatPane}
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize={42} minSize={28}>
          <PdfPreviewPanel target={previewTarget} onClose={onClosePreview} />
        </ResizablePanel>
      </ResizablePanelGroup>
    )
  }

  return (
    <>
      {chatPane}
      {!isDesktop && (
        <Sheet
          open={Boolean(previewTarget)}
          onOpenChange={(open) => {
            if (!open) onClosePreview()
          }}
        >
          <SheetContent side="right" className="w-full p-0 sm:max-w-lg">
            <SheetHeader className="sr-only">
              <SheetTitle>{previewTarget?.filename ?? "原文预览"}</SheetTitle>
            </SheetHeader>
            <PdfPreviewPanel target={previewTarget} onClose={onClosePreview} />
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}
