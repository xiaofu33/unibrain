import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ChatView } from "@/components/chat/ChatView"
import { DocumentsView } from "@/components/documents/DocumentsView"
import { AppSidebar } from "@/components/layout/AppSidebar"
import { ThemeProvider } from "@/components/theme-provider"
import {
  getConversationMessages,
  listConversations,
  listDocuments,
  streamChat,
} from "@/services/api"
import type {
  ActiveModule,
  ChatMessage,
  ConversationItem,
  DocumentInfo,
  PreviewTarget,
} from "@/types/api"

/** 主工作台壳子（基于 shadcn/ui 原生 SidebarProvider + Sidebar collapsible="icon" + SidebarInset） */
function AppShell() {
  const [activeModule, setActiveModule] = useState<ActiveModule>("chat")

  // 会话与消息状态
  const [conversations, setConversations] = useState<ConversationItem[]>([])
  const [isLoadingConvs, setIsLoadingConvs] = useState(true)
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [isLoadingMessages, setIsLoadingMessages] = useState(false)
  const [isStreaming, setIsStreaming] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  // 右侧 PDF 原文预览状态
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)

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

  // 空对话态不显示重复的「开启新对话」标题，仅在已有会话时展示标题
  const currentSessionTitle = useMemo(() => {
    if (!activeSessionId) return null
    const found = conversations.find((c) => c.id === activeSessionId)
    return found?.title ?? null
  }, [activeSessionId, conversations])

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
      />

      <SidebarInset className="h-full min-w-0 overflow-hidden bg-background">
        {activeModule === "chat" ? (
          <ChatView
            sessionTitle={currentSessionTitle}
            messages={messages}
            documents={documents}
            isLoadingMessages={isLoadingMessages}
            isStreaming={isStreaming}
            previewTarget={previewTarget}
            onSendMessage={(q) => void handleSendMessage(q)}
            onStopStreaming={handleStopStreaming}
            onOpenPreview={setPreviewTarget}
            onClosePreview={() => setPreviewTarget(null)}
          />
        ) : (
          <DocumentsView
            documents={documents}
            isLoading={isLoadingDocs}
            onRefresh={refreshDocuments}
          />
        )}
      </SidebarInset>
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
