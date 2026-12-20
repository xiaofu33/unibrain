import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Input } from "@/components/ui/input"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ChatView } from "@/components/chat/ChatView"
import { DocumentsView } from "@/components/documents/DocumentsView"
import { BadCasesView } from "@/components/eval/BadCasesView"
import { EvalDashboardView } from "@/components/eval/EvalDashboardView"
import { AppSidebar } from "@/components/layout/AppSidebar"
import { ThemeProvider } from "@/components/theme-provider"
import {
  createBadCase,
  deleteConversation,
  getConversationMessages,
  listConversations,
  listDocuments,
  publishDocument,
  renameConversation,
  streamChat,
} from "@/services/api"
import type {
  ActiveModule,
  ChatMessage,
  ConversationItem,
  DocumentInfo,
  FeedbackRating,
  MessageFeedback,
  PreviewTarget,
} from "@/types/api"

const FEEDBACK_STORAGE_KEY = "unibrain:feedback_records"

/** 主工作台壳子（基于 shadcn/ui 原生 SidebarProvider + Sidebar collapsible="icon" + SidebarInset） */
function AppShell() {
  const [activeModule, setActiveModule] = useState<ActiveModule>("chat")

  // 会话与消息状态
  const [conversations, setConversations] = useState<ConversationItem[]>([])
  const [isLoadingConvs, setIsLoadingConvs] = useState(true)
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  // 每次主动切换历史会话时递增，用于重置聊天滚动容器停留在顶部而非自动滚底
  const [sessionSwitchKey, setSessionSwitchKey] = useState(0)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [isLoadingMessages, setIsLoadingMessages] = useState(false)
  const [isStreaming, setIsStreaming] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  // 右侧 PDF 原文预览状态
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)

  // 会话重命名 / 删除弹窗状态（顶部下拉菜单与侧边栏共用）
  const [renamingConv, setRenamingConv] = useState<ConversationItem | null>(
    null
  )
  const [renameInput, setRenameInput] = useState("")
  const [deletingConv, setDeletingConv] = useState<ConversationItem | null>(
    null
  )
  const [isConvActionPending, setIsConvActionPending] = useState(false)

  // 制度知识库文档状态
  const [documents, setDocuments] = useState<DocumentInfo[]>([])
  const [isLoadingDocs, setIsLoadingDocs] = useState(true)

  const refreshConversations = useCallback(async () => {
    try {
      const list = await listConversations()
      setConversations(list)
    } catch (err) {
      const msg = err instanceof Error ? err.message : "加载历史会话失败"
      toast.error(msg)
    } finally {
      setIsLoadingConvs(false)
    }
  }, [])

  const refreshDocuments = useCallback(async () => {
    setIsLoadingDocs(true)
    try {
      const data = await listDocuments()
      if (data.items && data.items.length > 0) {
        setDocuments(data.items)
      } else if (data.documents && data.documents.length > 0) {
        setDocuments(
          data.documents.map((name) => ({
            doc_id: name,
            org_id: "",
            title: name,
            filename: name,
            version: "v1",
            effective_date: "",
            status: "active",
            summary: "",
            keywords: [],
            parent_count: 0,
            child_count: 0,
          }))
        )
      } else {
        setDocuments([])
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "加载制度文档失败"
      toast.error(msg)
    } finally {
      setIsLoadingDocs(false)
    }
  }, [])

  useEffect(() => {
    void refreshConversations()
    void refreshDocuments()
  }, [refreshConversations, refreshDocuments])

  // 切换历史会话
  const handleSelectSession = useCallback(async (sessionId: string) => {
    abortRef.current?.abort()
    setIsStreaming(false)
    setActiveSessionId(sessionId)
    setSessionSwitchKey((k) => k + 1)
    setActiveModule("chat")
    setIsLoadingMessages(true)
    try {
      const history = await getConversationMessages(sessionId)
      setMessages(history)
    } catch (err) {
      const msg = err instanceof Error ? err.message : "加载历史消息失败"
      toast.error(msg)
    } finally {
      setIsLoadingMessages(false)
    }
  }, [])

  // 开启新对话
  const handleNewChat = useCallback(() => {
    abortRef.current?.abort()
    setIsStreaming(false)
    setActiveSessionId(null)
    setMessages([])
    setActiveModule("chat")
  }, [])

  // 停止当前流式生成
  const handleStopStreaming = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setIsStreaming(false)
    setMessages((prev) =>
      prev.map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m))
    )
    toast.info("已停止生成")
  }, [])

  // 发送问题并流式接收 SSE 回答
  const handleSendMessage = useCallback(
    async (question: string) => {
      const userMsg: ChatMessage = {
        id: `user-${Date.now()}`,
        sender: "user",
        content: question,
      }
      const aiMsgId = `ai-${Date.now() + 1}`
      const aiPlaceholder: ChatMessage = {
        id: aiMsgId,
        sender: "ai",
        content: "",
        isStreaming: true,
      }

      setMessages((prev) => [...prev, userMsg, aiPlaceholder])
      setIsStreaming(true)

      const controller = new AbortController()
      abortRef.current = controller
      const isDemoSession = Boolean(activeSessionId?.startsWith("demo-conv-"))

      try {
        await streamChat({
          question,
          // 演示会话 ID 不存在于后端数据库，发送时置空让后端自动创建真实会话
          sessionId: isDemoSession ? null : activeSessionId,
          signal: controller.signal,
          onSessionId: (newSessionId) => {
            if (!activeSessionId || isDemoSession) {
              setActiveSessionId(newSessionId)
              void refreshConversations()
            }
          },
          onDelta: (delta) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === aiMsgId ? { ...m, content: m.content + delta } : m
              )
            )
          },
        })

        setMessages((prev) =>
          prev.map((m) =>
            m.id === aiMsgId ? { ...m, isStreaming: false } : m
          )
        )
        void refreshConversations()
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return
        }
        const message =
          err instanceof Error
            ? err.message
            : "接口请求异常，请检查后端服务状态"
        setMessages((prev) =>
          prev.map((m) =>
            m.id === aiMsgId
              ? { ...m, isStreaming: false, error: message }
              : m
          )
        )
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null
        }
        setIsStreaming(false)
      }
    },
    [activeSessionId, refreshConversations]
  )

  // 在聊天框中直接上传制度文档，触发后端异步解析入库
  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      let successCount = 0
      for (const file of files) {
        try {
          const res = await publishDocument(file)
          successCount += 1
          toast.success(
            res.deduplicated
              ? `《${file.name}》已在制度库中（版本无变更）`
              : `已提交《${file.name}》入库解析任务`
          )
        } catch (err) {
          const msg = err instanceof Error ? err.message : "上传失败"
          toast.error(`上传《${file.name}》失败：${msg}`)
        }
      }
      if (successCount > 0) {
        void refreshDocuments()
      }
    },
    [refreshDocuments]
  )

  // 重新生成指定 AI 回复（查找其前一条用户提问重新发起问答）
  const handleRegenerate = useCallback(
    (aiMessageId: string) => {
      if (isStreaming) return
      const aiIdx = messages.findIndex((m) => m.id === aiMessageId)
      if (aiIdx <= 0) return

      for (let i = aiIdx - 1; i >= 0; i -= 1) {
        if (messages[i].sender === "user" && messages[i].content.trim()) {
          void handleSendMessage(messages[i].content)
          return
        }
      }
    },
    [isStreaming, messages, handleSendMessage]
  )

  // 记录单条 AI 回复的赞 / 踩反馈，点踩时同步上报至后端 Bad Case 收件箱
  const handleFeedback = useCallback(
    async (
      aiMessageId: string,
      rating: FeedbackRating,
      reason?: string,
      expectedNotes?: string
    ) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === aiMessageId
            ? { ...m, feedback: { rating, reason } }
            : m
        )
      )

      const aiIdx = messages.findIndex((m) => m.id === aiMessageId)
      if (aiIdx === -1) return
      const aiMsg = messages[aiIdx]
      let question = ""
      for (let i = aiIdx - 1; i >= 0; i -= 1) {
        if (messages[i].sender === "user") {
          question = messages[i].content
          break
        }
      }

      const record: MessageFeedback = {
        messageId: aiMessageId,
        sessionId: activeSessionId,
        question,
        answer: aiMsg.content,
        rating,
        reason,
        createdAt: new Date().toISOString(),
      }

      try {
        const raw = localStorage.getItem(FEEDBACK_STORAGE_KEY)
        const list: MessageFeedback[] = raw ? JSON.parse(raw) : []
        const next = [
          ...list.filter((item) => item.messageId !== aiMessageId),
          record,
        ]
        localStorage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // 忽略本地存储空间受限等异常
      }

      // 点踩且有有效提问时，上报后端 POST /api/eval/bad-cases
      if (rating === "down" && question.trim()) {
        // 从回答文本中提取 Markdown 链接与《制度名》作为引用快照线索
        const citedTitles = Array.from(
          new Set(
            Array.from(aiMsg.content.matchAll(/《([^《》]{2,80})》/g)).map(
              (m) => m[1]
            )
          )
        )
        const traceSnapshot: Record<string, unknown> = {
          org_ids: ["default"],
          citations: citedTitles.map((title) => ({ title })),
          preview_target: previewTarget
            ? {
                filename: previewTarget.filename,
                page: previewTarget.page,
                section_path: previewTarget.sectionPath,
              }
            : null,
        }

        try {
          await createBadCase({
            query: question,
            answer: aiMsg.content,
            expected_notes: expectedNotes ?? "",
            reason_category: reason || "other",
            source: "chat_feedback",
            session_id: activeSessionId,
            message_id: aiMessageId,
            trace_snapshot: traceSnapshot,
          })
          toast.success(`已上报 Bad Case（${reason || "已记录"}）`)
        } catch (err) {
          const msg = err instanceof Error ? err.message : "上报失败"
          toast.error(`Bad Case 上报失败：${msg}`)
        }
      }
    },
    [activeSessionId, messages, previewTarget]
  )

  // 空对话态不显示重复的「开启新对话」标题，仅在已有会话时展示标题
  const activeConversation = useMemo(() => {
    if (!activeSessionId) return null
    return conversations.find((c) => c.id === activeSessionId) ?? null
  }, [activeSessionId, conversations])

  const currentSessionTitle = activeConversation?.title ?? null

  // 打开重命名弹窗
  const handleOpenRenameDialog = useCallback((conv: ConversationItem) => {
    setRenamingConv(conv)
    setRenameInput(conv.title)
  }, [])

  // 提交会话重命名
  const handleConfirmRename = useCallback(async () => {
    if (!renamingConv) return
    const trimmed = renameInput.trim()
    if (!trimmed) {
      toast.error("会话标题不能为空")
      return
    }
    if (trimmed === renamingConv.title) {
      setRenamingConv(null)
      return
    }

    setIsConvActionPending(true)
    try {
      const updated = await renameConversation(renamingConv.id, trimmed)
      setConversations((prev) =>
        prev.map((c) =>
          c.id === renamingConv.id ? { ...c, title: updated.title } : c
        )
      )
      toast.success("已重命名对话")
      setRenamingConv(null)
    } catch (err) {
      const msg = err instanceof Error ? err.message : "重命名失败"
      toast.error(msg)
    } finally {
      setIsConvActionPending(false)
    }
  }, [renamingConv, renameInput])

  // 确认删除会话
  const handleConfirmDelete = useCallback(async () => {
    if (!deletingConv) return
    setIsConvActionPending(true)
    try {
      await deleteConversation(deletingConv.id)
      setConversations((prev) => prev.filter((c) => c.id !== deletingConv.id))
      if (activeSessionId === deletingConv.id) {
        abortRef.current?.abort()
        abortRef.current = null
        setIsStreaming(false)
        setActiveSessionId(null)
        setMessages([])
      }
      toast.success("已删除对话")
      setDeletingConv(null)
    } catch (err) {
      const msg = err instanceof Error ? err.message : "删除失败"
      toast.error(msg)
    } finally {
      setIsConvActionPending(false)
    }
  }, [deletingConv, activeSessionId])

  return (
    <SidebarProvider className="h-dvh overflow-hidden">
      <AppSidebar
        activeModule={activeModule}
        onSelectModule={setActiveModule}
        conversations={conversations}
        activeSessionId={activeSessionId}
        isLoadingConvs={isLoadingConvs}
        onSelectSession={(id) => void handleSelectSession(id)}
        onNewChat={handleNewChat}
        onRenameSession={handleOpenRenameDialog}
        onDeleteSession={setDeletingConv}
      />

      <SidebarInset className="h-full min-w-0 overflow-hidden bg-background">
        {activeModule === "chat" ? (
          <ChatView
            sessionTitle={currentSessionTitle}
            sessionSwitchKey={sessionSwitchKey}
            messages={messages}
            documents={documents}
            isLoadingMessages={isLoadingMessages}
            isStreaming={isStreaming}
            previewTarget={previewTarget}
            onSendMessage={(q) => void handleSendMessage(q)}
            onStopStreaming={handleStopStreaming}
            onRegenerate={handleRegenerate}
            onUploadFiles={handleUploadFiles}
            onFeedback={handleFeedback}
            onOpenPreview={setPreviewTarget}
            onClosePreview={() => setPreviewTarget(null)}
            onRenameSession={
              activeConversation
                ? () => handleOpenRenameDialog(activeConversation)
                : undefined
            }
            onDeleteSession={
              activeConversation
                ? () => setDeletingConv(activeConversation)
                : undefined
            }
          />
        ) : activeModule === "documents" ? (
          <DocumentsView
            documents={documents}
            isLoading={isLoadingDocs}
            onRefresh={refreshDocuments}
          />
        ) : activeModule === "eval" ? (
          <EvalDashboardView />
        ) : (
          <BadCasesView />
        )}
      </SidebarInset>

      {/* 会话重命名弹窗 */}
      <AlertDialog
        open={Boolean(renamingConv)}
        onOpenChange={(open) => {
          if (!open && !isConvActionPending) {
            setRenamingConv(null)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>重命名对话</AlertDialogTitle>
            <AlertDialogDescription>
              为当前对话设置一个更清晰的名称，方便在侧边栏中检索。
            </AlertDialogDescription>
          </AlertDialogHeader>

          <form
            onSubmit={(e) => {
              e.preventDefault()
              void handleConfirmRename()
            }}
          >
            <Input
              autoFocus
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              placeholder="输入对话标题"
              maxLength={255}
              disabled={isConvActionPending}
            />
          </form>

          <AlertDialogFooter>
            <AlertDialogCancel disabled={isConvActionPending}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={isConvActionPending || !renameInput.trim()}
              onClick={(e) => {
                e.preventDefault()
                void handleConfirmRename()
              }}
            >
              {isConvActionPending ? "保存中..." : "保存"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 会话删除确认弹窗 */}
      <AlertDialog
        open={Boolean(deletingConv)}
        onOpenChange={(open) => {
          if (!open && !isConvActionPending) {
            setDeletingConv(null)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除对话？</AlertDialogTitle>
            <AlertDialogDescription>
              将永久删除「{deletingConv?.title}」及其全部问答记录，此操作无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isConvActionPending}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isConvActionPending}
              onClick={(e) => {
                e.preventDefault()
                void handleConfirmDelete()
              }}
            >
              {isConvActionPending ? "删除中..." : "删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SidebarProvider>
  )
}

export function App() {
  return (
    <ThemeProvider>
      <TooltipProvider delayDuration={200}>
        <AppShell />
        <Toaster position="bottom-right" />
      </TooltipProvider>
    </ThemeProvider>
  )
}

export default App
