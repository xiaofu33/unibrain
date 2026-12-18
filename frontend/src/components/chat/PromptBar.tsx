import { useRef, useState } from "react"
import {
  ArrowUp02Icon,
  Cancel01Icon,
  File02Icon,
  PaperclipIcon,
  StopIcon,
} from "@hugeicons/core-free-icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Button } from "@/components/ui/button"
import {
  PromptInput,
  PromptInputAction,
  PromptInputActions,
  PromptInputTextarea,
} from "@/components/ui/prompt-input"

export interface PromptBarProps {
  /** 占位提示文案 */
  placeholder?: string
  /** 是否正在流式生成回答 */
  isStreaming?: boolean
  /** 发送消息回调 */
  onSend: (question: string) => void
  /** 停止流式生成回调 */
  onStopStreaming?: () => void
  /** 上传制度文档回调（对接后端异步发布入库） */
  onUploadFiles?: (files: File[]) => Promise<void> | void
}

/**
 * 基于 prompt-kit 原生 PromptInput 的极简对话输入框：
 * - 上方为自动增高的多行文本输入区，支持附带待上传制度文档 Chips
 * - 下方左侧为回形针附件上传按钮，右侧为实心圆形发送 / 停止按钮
 */
export function PromptBar({
  placeholder = "询问 UniBrain",
  isStreaming = false,
  onSend,
  onStopStreaming,
  onUploadFiles,
}: PromptBarProps) {
  const [input, setInput] = useState("")
  const [files, setFiles] = useState<File[]>([])
  const [isUploading, setIsUploading] = useState(false)
  const uploadInputRef = useRef<HTMLInputElement>(null)

  const isBusy = isStreaming || isUploading

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files
    if (!selected || selected.length === 0) return

    const nextFiles = Array.from(selected)
    setFiles((prev) => {
      const existingNames = new Set(prev.map((f) => `${f.name}-${f.size}`))
      const deduped = nextFiles.filter(
        (f) => !existingNames.has(`${f.name}-${f.size}`)
      )
      return [...prev, ...deduped]
    })

    // 清空 input 值，支持重复选择同名文件
    event.target.value = ""
  }

  const handleRemoveFile = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index))
  }

  const handleSubmit = async () => {
    const trimmed = input.trim()
    if ((!trimmed && files.length === 0) || isBusy) return

    const pendingFiles = [...files]
    setInput("")
    setFiles([])

    // 若附带了制度文档，先触发异步上传入库
    if (pendingFiles.length > 0 && onUploadFiles) {
      setIsUploading(true)
      try {
        await onUploadFiles(pendingFiles)
      } finally {
        setIsUploading(false)
      }
    }

    if (trimmed) {
      onSend(trimmed)
    }
  }

  return (
    <PromptInput
      value={input}
      onValueChange={setInput}
      isLoading={isBusy}
      onSubmit={() => void handleSubmit()}
      maxHeight={200}
      className="w-full"
    >
      {/* 已选择的待上传制度文件列表 */}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 pb-2">
          {files.map((file, index) => (
            <div
              key={`${file.name}-${file.size}-${index}`}
              className="bg-secondary flex items-center gap-2 rounded-lg px-3 py-2 text-sm"
              onClick={(e) => e.stopPropagation()}
            >
              <AppIcon
                icon={File02Icon}
                tone="subtle"
                className="size-4 text-muted-foreground"
              />
              <span className="max-w-[160px] truncate">{file.name}</span>
              <button
                type="button"
                aria-label={`移除文件 ${file.name}`}
                onClick={() => handleRemoveFile(index)}
                className="hover:bg-secondary/50 rounded-full p-1 text-muted-foreground hover:text-foreground"
              >
                <AppIcon icon={Cancel01Icon} tone="subtle" className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <PromptInputTextarea
        placeholder={placeholder}
        aria-label="输入问题"
      />

      <PromptInputActions className="flex items-center justify-between gap-2 pt-2">
        {/* 左侧：回形针上传制度文件（还原官网原版样式） */}
        <PromptInputAction tooltip="上传制度文档（PDF / Word / Markdown）">
          <label
            htmlFor="chat-file-upload"
            className="hover:bg-secondary-foreground/10 flex size-8 cursor-pointer items-center justify-center rounded-2xl text-primary transition-colors"
          >
            <input
              ref={uploadInputRef}
              id="chat-file-upload"
              type="file"
              multiple
              accept=".pdf,.doc,.docx,.md,.txt"
              onChange={handleFileChange}
              className="hidden"
            />
            <AppIcon icon={PaperclipIcon} className="size-5" />
          </label>
        </PromptInputAction>

        {/* 右侧：发送 / 停止生成（还原官网实心深色圆形按钮） */}
        <PromptInputAction tooltip={isStreaming ? "停止生成" : "发送消息"}>
          {isStreaming ? (
            <Button
              type="button"
              variant="default"
              size="icon"
              aria-label="停止生成"
              onClick={onStopStreaming}
              className="size-8 rounded-full"
            >
              <AppIcon
                icon={StopIcon}
                tone="strong"
                className="size-4 fill-current"
              />
            </Button>
          ) : (
            <Button
              type="button"
              variant="default"
              size="icon"
              aria-label="发送"
              disabled={isUploading}
              onClick={() => void handleSubmit()}
              className="size-8 rounded-full"
            >
              <AppIcon
                icon={ArrowUp02Icon}
                tone="strong"
                className="size-5"
              />
            </Button>
          )}
        </PromptInputAction>
      </PromptInputActions>
    </PromptInput>
  )
}
