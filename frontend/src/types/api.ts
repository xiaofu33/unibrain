/** 一级导航模块标识 */
export type ActiveModule = "chat" | "documents" | "eval" | "badcases"

/** 历史会话条目 */
export interface ConversationItem {
  id: string
  title: string
  created_at: string
}

/** 回答质量反馈类型（用于后期评测闭环与 Badcase 收集） */
export type FeedbackRating = "up" | "down"

/** 单条消息的评测反馈记录 */
export interface MessageFeedback {
  messageId: string
  sessionId: string | null
  question: string
  answer: string
  rating: FeedbackRating
  /** 点踩时的结构化 Badcase 原因标签 */
  reason?: string
  createdAt: string
}

/** 对话消息条目 */
export interface ChatMessage {
  id: string
  sender: "user" | "ai" | "system"
  content: string
  created_at?: string
  /** 是否处于流式输出中 */
  isStreaming?: boolean
  /** 请求异常信息 */
  error?: string
  /** 系统消息语义类型 */
  systemVariant?: "action" | "warning" | "error"
  /** 当前会话内记录的用户反馈态 */
  feedback?: {
    rating: FeedbackRating
    reason?: string
  }
}

/** 制度库文档元数据（含版本链与热更新状态） */
export interface DocumentInfo {
  doc_id: string
  doc_group_id?: string
  org_id: string
  title: string
  filename: string
  version: string
  revision_seq?: number
  effective_date: string
  status: string
  content_hash?: string
  supersedes_doc_id?: string | null
  storage_path?: string
  summary: string
  keywords: string[]
  parent_count: number
  child_count: number
  version_count?: number
  created_at?: string
  updated_at?: string
}

/** 文档列表接口响应 */
export interface DocumentListResponse {
  documents: string[]
  items: DocumentInfo[]
}

/** 异步文档热更新任务进度 */
export interface IngestionTaskInfo {
  task_id: string
  event_id: string
  event_type: "DOC_PUBLISHED" | "DOC_ROLLBACK" | "DOC_DEPRECATED" | string
  doc_group_id: string
  doc_id: string
  filename: string
  version: string
  status:
    | "pending"
    | "parsing"
    | "embedding"
    | "indexing"
    | "switching"
    | "completed"
    | "failed"
    | string
  message_id: string
  retry_count: number
  error_message: string
  parent_count: number
  child_count: number
  created_at: string
  updated_at: string
}

/** 异步发布 / 回滚 / 废止响应 */
export interface AsyncPublishResponse {
  message: string
  task_id: string
  event_id: string
  message_id?: string
  doc_group_id: string
  doc_id: string
  revision_seq: number
  status: string
  deduplicated?: boolean
}

/** 同制度系列的历史版本列表响应 */
export interface DocumentVersionsResponse {
  doc_group_id: string
  total: number
  versions: DocumentInfo[]
}

/** 兼容旧类型名称 */
export type UploadDocumentResponse = AsyncPublishResponse

/** 单条回答关联的制度引用来源条目（用于右侧 PDF 顶部下拉切换） */
export interface PreviewCitationItem {
  /** 唯一引用标识，用于同步左侧引用胶囊的激活态 */
  key: string
  /** 文档完整标题或展示名称 */
  filename: string
  /** 胶囊内展示的精简标题 */
  shortLabel: string
  /** 纯 PDF 资源路径（不含 #page= 锚点） */
  url: string
  /** 目标跳转页码（从 1 开始） */
  page?: number
  /** 命中的章节/条款路径 */
  sectionPath?: string
  /** 副标题或版本/章节摘要 */
  meta?: string
}

/** 右侧 PDF 原文预览目标 */
export interface PreviewTarget {
  /** 文档标题或展示名称 */
  filename: string
  /** PDF 资源地址（不含或含 #page=，预览器内部会提取纯资源路径） */
  url: string
  /** 目标跳转页码（从 1 开始） */
  page?: number
  /** 命中的章节/条款路径（用于尝试在 PDF TextLayer 中定位高亮） */
  sectionPath?: string
  /** 命中的原文切片内容（若后端提供足够可读文本，则支持切换精排原文） */
  snippet?: string
  /** 唯一引用标识，用于同步左侧引用胶囊的激活态 */
  citationKey?: string
  /** 触发该预览的回答所关联的全部参考来源（用于顶部引用下拉快速切换） */
  citations?: PreviewCitationItem[]
}

// ------------------------------------------------------------------
// 评测大盘、Run Diff 与 Bad Case 闭环类型（严格对齐 app/schemas/eval_api.py）
// ------------------------------------------------------------------

export type DiffStatus =
  | "regressed"
  | "fixed"
  | "unchanged"
  | "added"
  | "removed"

export type BadCaseStatus = "pending" | "triaged" | "promoted" | "ignored"
export type BadCaseSource = "chat_feedback" | "manual"

export interface EvalGateViolation {
  gate_name: string
  expected: string
  actual: string
}

export interface EvalRunSummaryItem {
  id: number
  run_id: string
  profile: string
  dataset_name: string
  dataset_path: string
  dataset_hash: string
  git_commit: string
  config_snapshot: Record<string, unknown>
  metrics_summary: Record<string, number>
  breakdown_by_category: Record<string, Record<string, number>>
  root_cause_counts: Record<string, number>
  gate_violations: EvalGateViolation[]
  gate_passed: boolean
  total_cases: number
  passed_cases: number
  high_risk_failed_count: number
  duration_ms: number
  created_at: string
}

export interface EvalRunListResponse {
  items: EvalRunSummaryItem[]
  total: number
  limit: number
  offset: number
}

export interface MetricDeltaItem {
  base: number | null
  target: number | null
  delta: number | null
}

export interface DiffCaseItem {
  case_id: string
  category: string
  is_high_risk: boolean
  diff_status: DiffStatus
  base_passed: boolean | null
  target_passed: boolean | null
  base_failure_stage: string | null
  target_failure_stage: string | null
  base_latency_ms: number | null
  target_latency_ms: number | null
  latency_delta_ms: number | null
  base_scores: Record<string, unknown> | null
  target_scores: Record<string, unknown> | null
}

export interface EvalDiffSummary {
  regressed: number
  fixed: number
  unchanged: number
  added: number
  removed: number
}

export interface EvalDiffResponse {
  base_run: EvalRunSummaryItem
  target_run: EvalRunSummaryItem
  dataset_hash_matched: boolean
  dataset_hash_warning: string | null
  metrics_delta: Record<string, MetricDeltaItem>
  summary: EvalDiffSummary
  cases: DiffCaseItem[]
}

export interface EvalCaseDetailResponse {
  run_id: string
  case_id: string
  category: string
  is_high_risk: boolean
  passed: boolean
  failure_stage: string
  latency_ms: number
  scores: Record<string, unknown>
  trace_payload: Record<string, unknown>
  created_at: string
}

export interface BadCaseCreateRequest {
  query: string
  answer?: string
  expected_notes?: string
  reason_category?: string
  source?: BadCaseSource
  session_id?: string | null
  message_id?: string | null
  trace_snapshot?: Record<string, unknown>
}

export interface BadCaseUpdateRequest {
  status?: BadCaseStatus
  expected_notes?: string
  reason_category?: string
  promoted_case_id?: string
}

export interface BadCaseListItem {
  id: number
  query: string
  answer: string
  expected_notes: string
  reason_category: string
  source: BadCaseSource | string
  status: BadCaseStatus
  session_id: string | null
  message_id: string | null
  promoted_case_id: string | null
  has_trace: boolean
  created_at: string
  updated_at: string
}

export interface BadCaseDetailResponse extends BadCaseListItem {
  trace_snapshot: Record<string, unknown>
}

export interface BadCaseListResponse {
  items: BadCaseListItem[]
  total: number
  limit: number
  offset: number
}

export interface BadCaseExportJsonlResponse {
  id: number
  case_id: string
  jsonl: string
  case: Record<string, unknown>
}
