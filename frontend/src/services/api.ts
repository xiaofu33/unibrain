import {
  MOCK_CONVERSATIONS,
  MOCK_DOCUMENTS,
  MOCK_MESSAGES,
} from "@/services/mockData"
import type {
  AsyncPublishResponse,
  ChatMessage,
  ConversationItem,
  DocumentListResponse,
  DocumentVersionsResponse,
  IngestionTaskInfo,
} from "@/types/api"

const API_BASE = "/api/v1"

/** 判断是否通过 URL 参数 ?demo=1 强制开启演示数据 */
function isForceDemoMode(): boolean {
  if (typeof window === "undefined") return false
  return new URLSearchParams(window.location.search).get("demo") === "1"
}

/** 拼接文档原文件预览地址（兼容按 doc_id 隔离的子路径 storage_path） */
export function getDocumentPreviewUrl(filenameOrPath: string): string {
  const cleanPath = filenameOrPath.trim().replace(/^\/+/, "")
  const encoded = cleanPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/")
  return `/static/uploads/${encoded}`
}

/** 获取历史会话列表（支持 ?demo=1 或空数据/离线时回退示例会话） */
export async function listConversations(): Promise<ConversationItem[]> {
  if (isForceDemoMode()) return MOCK_CONVERSATIONS
  try {
    const res = await fetch(`${API_BASE}/conversations`)
    if (!res.ok) {
      return MOCK_CONVERSATIONS
    }
    const data = (await res.json()) as { conversations?: ConversationItem[] }
    const items = data.conversations ?? []
    return items.length > 0 ? items : MOCK_CONVERSATIONS
  } catch {
    return MOCK_CONVERSATIONS
  }
}

/** 获取指定会话的历史消息（演示会话直接返回本地模拟多轮对话） */
export async function getConversationMessages(
  sessionId: string
): Promise<ChatMessage[]> {
  if (sessionId.startsWith("demo-conv-") || isForceDemoMode()) {
    return MOCK_MESSAGES[sessionId] ?? []
  }
  const res = await fetch(`${API_BASE}/conversations/${sessionId}/messages`)
  if (!res.ok) {
    throw new Error(`获取历史消息失败 (${res.status})`)
  }
  const data = (await res.json()) as { messages?: ChatMessage[] }
  return data.messages ?? []
}

/** 重命名指定会话（演示会话仅本地生效） */
export async function renameConversation(
  sessionId: string,
  title: string
): Promise<ConversationItem> {
  const normalized = title.trim()
  if (sessionId.startsWith("demo-conv-") || isForceDemoMode()) {
    return {
      id: sessionId,
      title: normalized,
      created_at: new Date().toISOString(),
    }
  }
  const res = await fetch(`${API_BASE}/conversations/${sessionId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: normalized }),
  })
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { detail?: string }
    throw new Error(err.detail || `重命名会话失败 (${res.status})`)
  }
  const data = (await res.json()) as { conversation: ConversationItem }
  return data.conversation
}

/** 删除指定会话及其历史消息（演示会话仅本地生效） */
export async function deleteConversation(sessionId: string): Promise<void> {
  if (sessionId.startsWith("demo-conv-") || isForceDemoMode()) {
    return
  }
  const res = await fetch(`${API_BASE}/conversations/${sessionId}`, {
    method: "DELETE",
  })
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { detail?: string }
    throw new Error(err.detail || `删除会话失败 (${res.status})`)
  }
}

export interface StreamChatOptions {
  question: string
  sessionId: string | null
  signal?: AbortSignal
  onSessionId?: (sessionId: string) => void
  onDelta: (delta: string) => void
}

/** 发起 SSE 流式制度问答，支持 AbortSignal 中断生成 */
export async function streamChat({
  question,
  sessionId,
  signal,
  onSessionId,
  onDelta,
}: StreamChatOptions): Promise<void> {
  const res = await fetch(`${API_BASE}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question,
      session_id: sessionId,
    }),
    signal,
  })

  if (!res.ok) {
    let detail = `请求失败 (${res.status})`
    try {
      const errData = (await res.json()) as { detail?: string }
      if (errData.detail) detail = errData.detail
    } catch {
      // 忽略非 JSON 错误体
    }
    throw new Error(detail)
  }

  if (!res.body) {
    throw new Error("响应流不可用")
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder("utf-8")
  let buffer = ""
  let emittedSession = false

  while (true) {
    const { value, done } = await reader.read()
    if (done) break

    buffer += decoder.decode(value, { stream: true })
    const chunks = buffer.split("\n\n")
    buffer = chunks.pop() ?? ""

    for (const block of chunks) {
      for (const line of block.split("\n")) {
        if (!line.startsWith("data: ")) continue
        const payloadStr = line.slice(6).trim()
        if (!payloadStr) continue
        try {
          const parsed = JSON.parse(payloadStr) as {
            delta?: string
            session_id?: string
          }
          if (parsed.session_id && !emittedSession) {
            emittedSession = true
            onSessionId?.(parsed.session_id)
          }
          if (typeof parsed.delta === "string" && parsed.delta.length > 0) {
            onDelta(parsed.delta)
          }
        } catch {
          // 跳过无法解析的碎片行
        }
      }
    }
  }
}

/** 获取制度知识库文档列表（离线或 ?demo=1 时回退示例文档） */
export async function listDocuments(): Promise<DocumentListResponse> {
  if (isForceDemoMode()) {
    return {
      documents: MOCK_DOCUMENTS.map((d) => d.filename),
      items: MOCK_DOCUMENTS,
    }
  }
  try {
    const res = await fetch(`${API_BASE}/documents`)
    if (!res.ok) {
      throw new Error(`获取制度文档失败 (${res.status})`)
    }
    return (await res.json()) as DocumentListResponse
  } catch {
    return {
      documents: MOCK_DOCUMENTS.map((d) => d.filename),
      items: MOCK_DOCUMENTS,
    }
  }
}

export interface PublishDocumentOptions {
  docGroupId?: string
  version?: string
  effectiveDate?: string
  orgId?: string
}

/** 异步发布新制度文档或为已有制度发布新版本（投递 RocketMQ 顺序队列） */
export async function publishDocument(
  file: File,
  options?: PublishDocumentOptions
): Promise<AsyncPublishResponse> {
  const formData = new FormData()
  formData.append("file", file)
  if (options?.docGroupId) formData.append("doc_group_id", options.docGroupId)
  if (options?.version) formData.append("version", options.version)
  if (options?.effectiveDate) formData.append("effective_date", options.effectiveDate)
  if (options?.orgId) formData.append("org_id", options.orgId)

  const res = await fetch(`${API_BASE}/documents/publish`, {
    method: "POST",
    body: formData,
  })

  const data = (await res.json()) as AsyncPublishResponse & {
    detail?: string
  }
  if (!res.ok) {
    throw new Error(data.detail || `发布失败 (${res.status})`)
  }
  return data
}

/** 兼容旧函数名 */
export const uploadDocument = publishDocument

/** 查询近期异步热更新任务列表 */
export async function listIngestionTasks(
  limit = 15
): Promise<IngestionTaskInfo[]> {
  if (isForceDemoMode()) return []
  try {
    const res = await fetch(`${API_BASE}/documents/tasks?limit=${limit}`)
    if (!res.ok) return []
    const data = (await res.json()) as { tasks?: IngestionTaskInfo[] }
    return data.tasks ?? []
  } catch {
    return []
  }
}

/** 查询同一制度系列的完整历史版本线 */
export async function getDocumentVersions(
  docGroupId: string
): Promise<DocumentVersionsResponse> {
  const res = await fetch(
    `${API_BASE}/documents/groups/${encodeURIComponent(docGroupId)}/versions`
  )
  const data = (await res.json()) as DocumentVersionsResponse & {
    detail?: string
  }
  if (!res.ok) {
    throw new Error(data.detail || `获取版本历史失败 (${res.status})`)
  }
  return data
}

/** 投递秒级回滚事件，将指定历史版本切回生效状态 */
export async function rollbackDocumentVersion(
  docId: string
): Promise<AsyncPublishResponse> {
  const res = await fetch(
    `${API_BASE}/documents/${encodeURIComponent(docId)}/rollback`,
    { method: "POST" }
  )
  const data = (await res.json()) as AsyncPublishResponse & { detail?: string }
  if (!res.ok) {
    throw new Error(data.detail || `回滚失败 (${res.status})`)
  }
  return data
}

/** 投递废止事件，保留历史记录并从在线检索下架 */
export async function deprecateDocumentVersion(
  docId: string
): Promise<AsyncPublishResponse> {
  const res = await fetch(
    `${API_BASE}/documents/${encodeURIComponent(docId)}/deprecate`,
    { method: "POST" }
  )
  const data = (await res.json()) as AsyncPublishResponse & { detail?: string }
  if (!res.ok) {
    throw new Error(data.detail || `废止失败 (${res.status})`)
  }
  return data
}

/** 根据 doc_id 或文件名删除文档 */
export async function deleteDocument(docKey: string): Promise<void> {
  const res = await fetch(
    `${API_BASE}/documents/${encodeURIComponent(docKey)}`,
    { method: "DELETE" }
  )
  if (!res.ok) {
    let detail = `删除失败 (${res.status})`
    try {
      const data = (await res.json()) as { detail?: string }
      if (data.detail) detail = data.detail
    } catch {
      // 忽略解析异常
    }
    throw new Error(detail)
  }
}
