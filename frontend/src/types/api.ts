/** 一级导航模块标识 */
export type ActiveModule = "chat" | "documents"

/** 历史会话条目 */
export interface ConversationItem {
  id: string
  title: string
  created_at: string
}

/** 对话消息条目 */
export interface ChatMessage {
  id: string
  sender: "user" | "ai"
  content: string
  created_at?: string
  /** 是否处于流式输出中 */
  isStreaming?: boolean
  /** 请求异常信息 */
  error?: string
}

/** 制度库文档元数据 */
export interface DocumentInfo {
  doc_id: string
  org_id: string
  title: string
  filename: string
  version: string
  effective_date: string
  status: string
  summary: string
  keywords: string[]
  parent_count: number
  child_count: number
}

/** 文档列表接口响应 */
export interface DocumentListResponse {
  documents: string[]
  items: DocumentInfo[]
}

/** 文档上传接口响应 */
export interface UploadDocumentResponse {
  message: string
  chunks_processed: number
  doc_id?: string
}

/** 右侧 PDF 原文预览目标 */
export interface PreviewTarget {
  filename: string
  url: string
}
