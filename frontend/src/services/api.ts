import {
  MOCK_CONVERSATIONS,
  MOCK_DOCUMENTS,
  MOCK_MESSAGES,
} from "@/services/mockData"
import type {
  AsyncPublishResponse,
  BadCaseCreateRequest,
  BadCaseDetailResponse,
  BadCaseExportJsonlResponse,
  BadCaseListResponse,
  BadCaseSource,
  BadCaseStatus,
  BadCaseUpdateRequest,
  ChatMessage,
  ConversationItem,
  DiffStatus,
  DocumentListResponse,
  DocumentVersionsResponse,
  EvalCaseDetailResponse,
  EvalDiffResponse,
  EvalRunListResponse,
  IngestionTaskInfo,
} from "@/types/api"

const API_BASE = "/api/v1"
const EVAL_API_BASE = "/api/eval"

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

// ------------------------------------------------------------------
// 评测大盘、Run Diff 与 Bad Case 闭环真实 API 客户端
// ------------------------------------------------------------------

async function parseEvalError(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { detail?: string }
    if (data.detail) return data.detail
  } catch {
    // 忽略非 JSON 错误体
  }
  return `${fallback} (${res.status})`
}

export interface ListEvalRunsParams {
  dataset_name?: string
  profile?: string
  gate_passed?: boolean
  limit?: number
  offset?: number
}

/** 获取历史评测跑批列表及趋势图核心指标摘要 */
export async function listEvalRuns(
  params: ListEvalRunsParams = {}
): Promise<EvalRunListResponse> {
  const qs = new URLSearchParams()
  if (params.dataset_name) qs.set("dataset_name", params.dataset_name)
  if (params.profile) qs.set("profile", params.profile)
  if (typeof params.gate_passed === "boolean") {
    qs.set("gate_passed", String(params.gate_passed))
  }
  if (params.limit !== undefined) qs.set("limit", String(params.limit))
  if (params.offset !== undefined) qs.set("offset", String(params.offset))

  const query = qs.toString()
  const res = await fetch(`${EVAL_API_BASE}/runs${query ? `?${query}` : ""}`)
  if (!res.ok) {
    throw new Error(await parseEvalError(res, "获取评测跑批列表失败"))
  }
  return (await res.json()) as EvalRunListResponse
}

export interface DiffEvalRunsParams {
  base_run_id: string
  target_run_id: string
  only_changed?: boolean
  diff_status?: DiffStatus
}

/** 对比两次实验跑批的核心指标 Delta 与逐题 Diff 明细 */
export async function diffEvalRuns(
  params: DiffEvalRunsParams
): Promise<EvalDiffResponse> {
  const qs = new URLSearchParams({
    base_run_id: params.base_run_id,
    target_run_id: params.target_run_id,
  })
  if (params.only_changed) qs.set("only_changed", "true")
  if (params.diff_status) qs.set("diff_status", params.diff_status)

  const res = await fetch(`${EVAL_API_BASE}/diff?${qs.toString()}`)
  if (!res.ok) {
    throw new Error(await parseEvalError(res, "获取实验对比失败"))
  }
  return (await res.json()) as EvalDiffResponse
}

/** 按需懒加载指定跑批下单条用例的完整 scores 与 trace_payload */
export async function getEvalCaseDetail(
  runId: string,
  caseId: string
): Promise<EvalCaseDetailResponse> {
  const res = await fetch(
    `${EVAL_API_BASE}/runs/${encodeURIComponent(runId)}/cases/${encodeURIComponent(caseId)}`
  )
  if (!res.ok) {
    throw new Error(await parseEvalError(res, "获取用例详情失败"))
  }
  return (await res.json()) as EvalCaseDetailResponse
}

/** 提交线上点踩/纠错或人工录入的 Bad Case */
export async function createBadCase(
  payload: BadCaseCreateRequest
): Promise<BadCaseDetailResponse> {
  const res = await fetch(`${EVAL_API_BASE}/bad-cases`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    throw new Error(await parseEvalError(res, "提交 Bad Case 失败"))
  }
  return (await res.json()) as BadCaseDetailResponse
}

export interface ListBadCasesParams {
  status?: BadCaseStatus
  reason_category?: string
  source?: BadCaseSource
  limit?: number
  offset?: number
}

/** 分页查询 Bad Case 收件箱列表 */
export async function listBadCases(
  params: ListBadCasesParams = {}
): Promise<BadCaseListResponse> {
  const qs = new URLSearchParams()
  if (params.status) qs.set("status", params.status)
  if (params.reason_category) qs.set("reason_category", params.reason_category)
  if (params.source) qs.set("source", params.source)
  if (params.limit !== undefined) qs.set("limit", String(params.limit))
  if (params.offset !== undefined) qs.set("offset", String(params.offset))

  const query = qs.toString()
  const res = await fetch(
    `${EVAL_API_BASE}/bad-cases${query ? `?${query}` : ""}`
  )
  if (!res.ok) {
    throw new Error(await parseEvalError(res, "获取 Bad Case 列表失败"))
  }
  return (await res.json()) as BadCaseListResponse
}

/** 获取单条 Bad Case 完整详情（含完整 trace_snapshot） */
export async function getBadCaseDetail(
  badCaseId: number
): Promise<BadCaseDetailResponse> {
  const res = await fetch(`${EVAL_API_BASE}/bad-cases/${badCaseId}`)
  if (!res.ok) {
    throw new Error(await parseEvalError(res, "获取 Bad Case 详情失败"))
  }
  return (await res.json()) as BadCaseDetailResponse
}

/** 更新 Bad Case 状态、归因备注与 promoted_case_id */
export async function updateBadCase(
  badCaseId: number,
  payload: BadCaseUpdateRequest
): Promise<BadCaseDetailResponse> {
  const res = await fetch(`${EVAL_API_BASE}/bad-cases/${badCaseId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    throw new Error(await parseEvalError(res, "更新 Bad Case 失败"))
  }
  return (await res.json()) as BadCaseDetailResponse
}

/** 将 Bad Case 导出为标准 golden_v1.jsonl 单行文本 */
export async function exportBadCaseJsonl(
  badCaseId: number
): Promise<BadCaseExportJsonlResponse> {
  const res = await fetch(
    `${EVAL_API_BASE}/bad-cases/${badCaseId}/export-jsonl`
  )
  if (!res.ok) {
    throw new Error(await parseEvalError(res, "导出 JSONL 失败"))
  }
  return (await res.json()) as BadCaseExportJsonlResponse
}
