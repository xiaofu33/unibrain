import {
  MOCK_CONVERSATIONS,
  MOCK_DOCUMENTS,
  MOCK_MESSAGES,
} from "@/services/mockData"
import type {
  ChatMessage,
  ConversationItem,
  DocumentListResponse,
  UploadDocumentResponse,
} from "@/types/api"

const API_BASE = "/api/v1"

/** 判断是否通过 URL 参数 ?demo=1 强制开启演示数据 */
function isForceDemoMode(): boolean {
  if (typeof window === "undefined") return false
  return new URLSearchParams(window.location.search).get("demo") === "1"
}

/** 拼接文档原文件预览地址 */
export function getDocumentPreviewUrl(filename: string): string {
  const cleanName = filename.trim()
  return `/static/uploads/${encodeURIComponent(cleanName)}`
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

/** 上传新制度文档并触发解析入库 */
export async function uploadDocument(
  file: File
): Promise<UploadDocumentResponse> {
  const formData = new FormData()
  formData.append("file", file)

  const res = await fetch(`${API_BASE}/documents/upload`, {
    method: "POST",
    body: formData,
  })

  const data = (await res.json()) as UploadDocumentResponse & {
    detail?: string
  }
  if (!res.ok) {
    throw new Error(data.detail || `上传失败 (${res.status})`)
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
