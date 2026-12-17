import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  ArrowUp02Icon,
  BookOpen02Icon,
  Cancel01Icon,
  CheckListIcon,
  File02Icon,
  GitCompareIcon,
  PlusSignIcon,
  Search01Icon,
  SparklesIcon,
  StopIcon,
} from "@hugeicons/core-free-icons"
import { AppIcon, type IconSvgElement } from "@/components/ui/app-icon"
import type { DocumentInfo } from "@/types/api"

/**
 * 基于 beautifului.dev 的 PromptBar 原语适配的企业知识库对话输入框：
 * - 单行紧凑态 -> 输入换行或超宽时自动扩展为“输入框在上、控制条在下”的多行态
 * - 支持 `+` / `@` 唤起制度文档引用菜单、`/` 唤起快捷指令菜单
 * - 菜单内置顺滑高亮滑块（gliding highlight）与完整键盘导航（↑↓ / Enter / Tab / Esc）
 * - 完整对接项目现有 oklch 语义变量与深浅色主题，无多余第三方依赖
 */

export interface PromptBarProps {
  /** 输入框形态：pill 为胶囊圆角，rounded 为卡片圆角 */
  variant?: "pill" | "rounded"
  /** 是否使用大号多行高度（适用于空白新对话居中态） */
  tall?: boolean
  /** 占位提示文案 */
  placeholder?: string
  /** 是否正在流式生成回答 */
  isStreaming?: boolean
  /** 制度知识库文档列表，用于 @ 提及与 + 添加参考文档 */
  documents?: DocumentInfo[]
  /** 发送消息回调 */
  onSend: (question: string) => void
  /** 停止流式生成回调 */
  onStopStreaming?: () => void
}

interface SlashCommand {
  key: string
  name: string
  desc: string
  prefix: string
  icon: IconSvgElement
}

const SLASH_COMMANDS: SlashCommand[] = [
  {
    key: "summary",
    name: "/总结条款",
    desc: "提炼相关制度的核心规定与要点",
    prefix: "请帮我总结以下制度的核心规定和关键条款：",
    icon: SparklesIcon,
  },
  {
    key: "compare",
    name: "/对比差异",
    desc: "对比不同版本或两份制度的条款变化",
    prefix: "请对比以下两项制度或条款的具体差异：",
    icon: GitCompareIcon,
  },
  {
    key: "steps",
    name: "/办理流程",
    desc: "按步骤梳理申请条件、所需材料与审批链",
    prefix: "请按步骤梳理以下事项的办理条件、所需材料和审批流程：",
    icon: CheckListIcon,
  },
  {
    key: "check",
    name: "/合规核查",
    desc: "核对具体场景是否符合公司现行制度",
    prefix: "请根据公司现行制度核查以下情况是否合规并给出依据：",
    icon: Search01Icon,
  },
]

/** 解析输入框末尾正在键入的 @ 或 / 触发词（支持中英文） */
function parseToken(
  draft: string
): { kind: "at" | "slash"; query: string; start: number } | null {
  const match = /(^|\s)([@/])([^\s@/]*)$/.exec(draft)
  if (!match) return null
  return {
    kind: match[2] === "@" ? "at" : "slash",
    query: match[3].toLowerCase(),
    start: match.index + match[1].length,
  }
}

export function PromptBar({
  variant = "pill",
  tall = false,
  placeholder = "问点关于公司制度的问题…",
  isStreaming = false,
  documents = [],
  onSend,
  onStopStreaming,
}: PromptBarProps) {
  const pill = variant === "pill"
  const [draft, setDraft] = useState("")
  const [dismissed, setDismissed] = useState(false)
  const [plusOpen, setPlusOpen] = useState(false)
  const [selectedDocs, setSelectedDocs] = useState<DocumentInfo[]>([])
  const [active, setActive] = useState(0)
  const [engaged, setEngaged] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [rowBox, setRowBox] = useState<{ top: number; height: number } | null>(
    null
  )

  const wide = expanded || tall
  const controlsRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const measureRef = useRef<HTMLSpanElement>(null)
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([])

  const token = dismissed ? null : parseToken(draft)
  const menu: "at" | "slash" | null = plusOpen ? "at" : (token?.kind ?? null)
  const query = plusOpen ? "" : (token?.query ?? "")

  // 按输入关键词过滤菜单项
  const docRows = useMemo(() => {
    if (menu !== "at") return []
    return documents.filter((doc) => {
      if (!query) return true
      return (
        doc.title.toLowerCase().includes(query) ||
        doc.filename.toLowerCase().includes(query) ||
        doc.keywords.some((kw) => kw.toLowerCase().includes(query))
      )
    })
  }, [menu, documents, query])

  const commandRows = useMemo(() => {
    if (menu !== "slash") return []
    return SLASH_COMMANDS.filter((cmd) => {
      if (!query) return true
      return (
        cmd.name.slice(1).toLowerCase().includes(query) ||
        cmd.key.includes(query) ||
        cmd.desc.toLowerCase().includes(query)
      )
    })
  }, [menu, query])

  const rowCount = menu === "at" ? docRows.length : commandRows.length

  // 菜单切换或过滤词变化时重置高亮项
  useEffect(() => {
    setActive(0)
    setEngaged(false)
  }, [menu, query])

  // 计算当前激活项位置，驱动高亮滑块平滑移动
  useLayoutEffect(() => {
    const target = rowRefs.current[active]
    if (target) {
      setRowBox({ top: target.offsetTop, height: target.offsetHeight })
    }
  }, [menu, query, active, rowCount])

  // 监测文本宽度与换行：单行放不下时自动展开为多行布局，并动态计算 textarea 高度
  useLayoutEffect(() => {
    const input = inputRef.current
    const controls = controlsRef.current
    const measure = measureRef.current
    if (!input || !controls || !measure) return

    // 预留左右按钮（+ 按钮 36px + 发送按钮 36px + 间距）
    const inlineInputWidth = controls.clientWidth - 96
    const needsFullWidth =
      draft.includes("\n") || measure.offsetWidth + 12 > inlineInputWidth
    if (needsFullWidth !== expanded) {
      setExpanded(needsFullWidth)
    }

    const minHeight = tall ? 52 : 36
    const maxHeight = 140
    input.style.height = "0px"
    const contentHeight = input.scrollHeight
    input.style.height = `${Math.min(Math.max(contentHeight, minHeight), maxHeight)}px`
    input.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden"
  }, [draft, expanded, tall])

  // 点击外部关闭菜单
  useEffect(() => {
    if (!plusOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (!(event.target as Element).closest("[data-promptbar]")) {
        setPlusOpen(false)
      }
    }
    document.addEventListener("pointerdown", handlePointerDown)
    return () => document.removeEventListener("pointerdown", handlePointerDown)
  }, [plusOpen])

  const pickDoc = (doc: DocumentInfo) => {
    setSelectedDocs((curr) =>
      curr.some((item) => item.doc_id === doc.doc_id) ? curr : [...curr, doc]
    )
    if (token) {
      setDraft(draft.slice(0, token.start))
    }
    setPlusOpen(false)
    setDismissed(false)
    inputRef.current?.focus()
  }

  const pickCommand = (cmd: SlashCommand) => {
    const nextDraft = token
      ? `${draft.slice(0, token.start)}${cmd.prefix}`
      : `${draft}${cmd.prefix}`
    setDraft(nextDraft)
    setPlusOpen(false)
    setDismissed(true)
    inputRef.current?.focus()
  }

  const handlePickActive = () => {
    if (menu === "at" && docRows[active]) {
      pickDoc(docRows[active])
    } else if (menu === "slash" && commandRows[active]) {
      pickCommand(commandRows[active])
    }
  }

  const canSend = draft.trim().length > 0 && !isStreaming

  const handleSend = () => {
    const trimmed = draft.trim()
    if (!trimmed || isStreaming) return

    // 若用户通过 @ 或 + 指定了参考制度文档，将其作为前置范围提示拼入提问
    const finalQuestion =
      selectedDocs.length > 0
        ? `请重点参考《${selectedDocs.map((d) => d.title).join("》《")}》回答：${trimmed}`
        : trimmed

    onSend(finalQuestion)
    setDraft("")
    setSelectedDocs([])
    setPlusOpen(false)
    setDismissed(false)
  }

  return (
    <div data-promptbar className="w-full">
      <div className="relative">
        {/* ── @ 文档引用 / / 快捷指令 悬浮上弹菜单 ── */}
        {menu && (
          <div
            onMouseLeave={() => setEngaged(false)}
            className="absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-xl bg-popover p-1 shadow-raised"
            style={{
              animation: "prompt-pop-in 180ms cubic-bezier(0.23,1,0.32,1) both",
              transformOrigin: "bottom center",
            }}
          >
            {/* 顺滑高亮滑块 */}
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-1 rounded-lg bg-accent"
              style={{
                top: rowBox?.top ?? 0,
                height: rowBox?.height ?? 0,
                opacity: rowBox && engaged && rowCount > 0 ? 1 : 0,
                transition:
                  "top 200ms cubic-bezier(0.23,1,0.32,1), height 200ms cubic-bezier(0.23,1,0.32,1), opacity 140ms ease",
              }}
            />

            <div className="max-h-56 overflow-y-auto">
              {menu === "at" &&
                docRows.map((doc, i) => {
                  const isSelected = selectedDocs.some(
                    (d) => d.doc_id === doc.doc_id
                  )
                  return (
                    <button
                      key={doc.doc_id}
                      type="button"
                      ref={(el) => {
                        rowRefs.current[i] = el
                      }}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => {
                        setActive(i)
                        setEngaged(true)
                      }}
                      onClick={() => pickDoc(doc)}
                      className="relative z-10 flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left"
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                        <AppIcon icon={File02Icon} tone="subtle" className="size-3.5" />
                      </span>
                      <span className="shrink-0 text-[13px] font-medium text-foreground">
                        {doc.title}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground/80">
                        {doc.summary || doc.filename}
                      </span>
                      {isSelected && (
                        <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10.5px] font-medium text-primary">
                          已选
                        </span>
                      )}
                    </button>
                  )
                })}

              {menu === "slash" &&
                commandRows.map((cmd, i) => (
                  <button
                    key={cmd.key}
                    type="button"
                    ref={(el) => {
                      rowRefs.current[i] = el
                    }}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => {
                      setActive(i)
                      setEngaged(true)
                    }}
                    onClick={() => pickCommand(cmd)}
                    className="relative z-10 flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left"
                  >
                    <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                      <AppIcon icon={cmd.icon} tone="subtle" className="size-3.5" />
                    </span>
                    <span className="shrink-0 text-[13px] font-medium text-foreground">
                      {cmd.name}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground/80">
                      {cmd.desc}
                    </span>
                  </button>
                ))}

              {rowCount === 0 && (
                <div className="flex h-9 items-center px-2.5 text-xs text-muted-foreground">
                  {menu === "at" && documents.length === 0
                    ? "当前制度库暂无可引用的文档"
                    : `未找到匹配“${query}”的${menu === "at" ? "制度文档" : "指令"}`}
                </div>
              )}
            </div>

            <div className="mt-1 flex items-center justify-between border-t border-border px-2.5 pt-1.5 pb-1 text-[11px] text-muted-foreground/75">
              <span>
                {menu === "at"
                  ? "选择要限定参考的制度文档"
                  : "选择快捷提问模板"}
              </span>
              <span className="hidden sm:inline">↑↓ 选择 · Enter 确认 · Esc 关闭</span>
            </div>
          </div>
        )}

        {/* ── 主输入容器 ── */}
        <div
          className={`relative flex flex-col overflow-hidden border border-border bg-card shadow-card transition-[border-radius] duration-150 ${
            tall ? "gap-2 px-3.5 py-3" : "gap-1.5 px-3 py-2.5"
          } ${
            pill
              ? selectedDocs.length > 0 || wide
                ? "rounded-[24px]"
                : "rounded-full"
              : tall
                ? "rounded-[22px]"
                : "rounded-[16px]"
          }`}
        >
          {/* 隐藏测量尺：用于精确判断单行文本是否超出内联宽度 */}
          <span
            ref={measureRef}
            aria-hidden="true"
            className="pointer-events-none invisible absolute text-[15.5px] leading-6 whitespace-pre"
          >
            {draft}
          </span>

          {/* 已选参考文档 Chips */}
          {selectedDocs.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-1 pt-0.5">
              {selectedDocs.map((doc) => (
                <span
                  key={doc.doc_id}
                  className="inline-flex h-6.5 items-center gap-1.5 rounded-full bg-muted/70 py-0.5 pr-1 pl-2 text-xs text-foreground/85 shadow-hairline"
                  style={{
                    animation:
                      "prompt-pop-in 180ms cubic-bezier(0.23,1,0.32,1) both",
                  }}
                >
                  <AppIcon
                    icon={BookOpen02Icon}
                    tone="subtle"
                    className="size-3 text-muted-foreground"
                  />
                  <span className="max-w-44 truncate">{doc.title}</span>
                  <button
                    type="button"
                    aria-label={`移除引用 ${doc.title}`}
                    onClick={() =>
                      setSelectedDocs((curr) =>
                        curr.filter((d) => d.doc_id !== doc.doc_id)
                      )
                    }
                    className="flex size-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <AppIcon icon={Cancel01Icon} tone="subtle" className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* 自适应 Grid：单行时 [+] [textarea] [send]，多行/高态时 textarea 独占首行 */}
          <div
            ref={controlsRef}
            className={`grid items-end gap-x-2 gap-y-1.5 ${
              wide
                ? "grid-cols-[36px_minmax(0,1fr)_36px]"
                : "grid-cols-[36px_minmax(0,1fr)_36px]"
            }`}
          >
            {/* 左侧 + 按钮：唤起制度文档引用菜单 */}
            <button
              type="button"
              aria-label="引用制度文档"
              aria-expanded={plusOpen}
              title="引用制度文档 (@)"
              onClick={() => {
                setPlusOpen((curr) => !curr)
                inputRef.current?.focus()
              }}
              className={`flex size-9 shrink-0 items-center justify-center text-muted-foreground transition-all duration-150 hover:bg-accent hover:text-foreground active:scale-95 ${
                pill ? "rounded-full" : "rounded-lg"
              } ${plusOpen ? "bg-accent text-foreground" : ""} ${
                wide ? "col-start-1 row-start-2" : "col-start-1 row-start-1"
              }`}
            >
              <AppIcon
                icon={PlusSignIcon}
                active={plusOpen}
                className={`size-[18px] transition-transform duration-150 ${
                  plusOpen ? "rotate-45" : ""
                }`}
              />
            </button>

            {/* 自适应多行输入区 */}
            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value)
                setDismissed(false)
                setPlusOpen(false)
              }}
              onKeyDown={(e) => {
                if (menu && rowCount > 0) {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault()
                    setEngaged(true)
                    setActive(
                      (curr) =>
                        (curr + (e.key === "ArrowDown" ? 1 : rowCount - 1)) %
                        rowCount
                    )
                    return
                  }
                  if (
                    (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) ||
                    e.key === "Tab"
                  ) {
                    e.preventDefault()
                    handlePickActive()
                    return
                  }
                }
                if (e.key === "Escape") {
                  setDismissed(true)
                  setPlusOpen(false)
                  return
                }
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault()
                  handleSend()
                }
              }}
              placeholder={placeholder}
              aria-label="输入问题"
              className={`min-w-0 w-full resize-none bg-transparent text-[15.5px] leading-6 font-normal tracking-normal text-foreground outline-none [overflow-wrap:anywhere] placeholder:text-muted-foreground/65 ${
                tall ? "px-1.5 py-1.5" : "px-0.5 py-1.5"
              } ${
                wide
                  ? "col-span-full col-start-1 row-start-1"
                  : "col-start-2 row-start-1"
              }`}
            />

            {/* 右侧 发送 / 停止生成 按钮 */}
            {isStreaming ? (
              <button
                type="button"
                aria-label="停止生成"
                onClick={onStopStreaming}
                className={`flex size-9 shrink-0 cursor-pointer items-center justify-center bg-secondary text-secondary-foreground transition-all duration-150 hover:bg-secondary/80 active:scale-95 ${
                  pill ? "rounded-full" : "rounded-lg"
                } ${wide ? "col-start-3 row-start-2" : "col-start-3 row-start-1"}`}
              >
                <AppIcon
                  icon={StopIcon}
                  tone="strong"
                  className="size-4 fill-current"
                />
              </button>
            ) : (
              <button
                type="button"
                aria-label="发送"
                disabled={!canSend}
                onClick={handleSend}
                className={`flex size-9 shrink-0 items-center justify-center transition-all duration-150 ${
                  pill ? "rounded-full" : "rounded-lg"
                } ${wide ? "col-start-3 row-start-2" : "col-start-3 row-start-1"} ${
                  canSend
                    ? "cursor-pointer bg-[#2C67C5] text-white shadow-xs hover:bg-[#2457AB] active:scale-95"
                    : "cursor-default bg-muted text-muted-foreground/55"
                }`}
              >
                <AppIcon
                  icon={ArrowUp02Icon}
                  tone={canSend ? "strong" : "default"}
                  className="size-[18px]"
                />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
