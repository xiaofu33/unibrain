import { useEffect, useRef, useState } from "react"

export interface SmoothStreamOptions {
  /** 基础吐字速率（字符/秒），默认 44 字/秒，贴近 Gemini 的自然阅读手感 */
  baseCharsPerSecond?: number
  /** 触发动态提速的积压阈值（字符数），默认 24 */
  backlogThreshold?: number
  /** 最大瞬时追赶速率（字符/秒），防止积压过多产生明显延迟 */
  maxCharsPerSecond?: number
}

export interface SmoothStreamResult {
  /** 当前平滑推进后应渲染的文本 */
  displayedText: string
  /** 是否仍处于流式接收或缓冲追赶吐字中 */
  isRevealing: boolean
}

/**
 * 避免在代理对（Emoji 等非 BMP 字符）中间截断，同时尽量不把英文单词切得太碎
 */
function alignSliceEnd(text: string, rawEnd: number): number {
  const len = text.length
  if (rawEnd >= len) return len
  if (rawEnd <= 0) return 0

  let end = rawEnd
  // 防止截断 UTF-16 高代理项（如 Emoji）
  const prevCode = text.charCodeAt(end - 1)
  if (prevCode >= 0xd800 && prevCode <= 0xdbff && end < len) {
    end += 1
  }
  return end
}

/**
 * Google Gemini 风格的 rAF 平滑吐字缓冲队列 Hook：
 * - 非流式历史消息直接全量透传，零额外开销与动画
 * - 流式接收时将后端不均匀推送的 chunk 放入目标缓冲，通过 requestAnimationFrame 匀速推进
 * - 当缓冲区积压超过阈值时按比例平滑加速，避免明显延迟；流结束后平滑加速收尾
 */
export function useSmoothStream(
  targetText: string,
  isStreaming: boolean,
  options?: SmoothStreamOptions
): SmoothStreamResult {
  const baseSpeed = options?.baseCharsPerSecond ?? 44
  const backlogThreshold = options?.backlogThreshold ?? 24
  const maxSpeed = options?.maxCharsPerSecond ?? 360

  // 初始若为非流式（如历史消息），直接展示全量内容；若一开始就处于流式，则从 0 平滑吐字
  const [displayedLen, setDisplayedLen] = useState<number>(() =>
    isStreaming ? 0 : targetText.length
  )

  const targetRef = useRef(targetText)
  const streamingRef = useRef(isStreaming)
  const displayedLenRef = useRef(displayedLen)
  const carryRef = useRef(0)
  const rafIdRef = useRef<number | null>(null)
  const lastTimeRef = useRef<number | null>(null)

  useEffect(() => {
    targetRef.current = targetText
    streamingRef.current = isStreaming
  }, [targetText, isStreaming])

  useEffect(() => {
    displayedLenRef.current = displayedLen
  }, [displayedLen])

  useEffect(() => {
    // 非流式且没有待追赶缓冲时，直接同步长度（兼容历史消息加载或文本被清空重置）
    if (!isStreaming && displayedLenRef.current >= targetText.length) {
      if (displayedLenRef.current !== targetText.length) {
        displayedLenRef.current = targetText.length
        setDisplayedLen(targetText.length)
      }
      return
    }

    // 目标文本缩短（例如重新生成被清空）时立刻重置
    if (targetText.length < displayedLenRef.current) {
      displayedLenRef.current = targetText.length
      carryRef.current = 0
      setDisplayedLen(targetText.length)
      return
    }

    // 如果已经在运行 rAF 循环，无需重复启动
    if (rafIdRef.current !== null) return

    lastTimeRef.current = null

    const tick = (now: number) => {
      const target = targetRef.current
      const streaming = streamingRef.current
      const currentLen = displayedLenRef.current

      if (currentLen >= target.length) {
        rafIdRef.current = null
        lastTimeRef.current = null
        carryRef.current = 0
        return
      }

      const prev = lastTimeRef.current ?? now
      // 钳制单帧时间上限为 50ms，避免切标签页回来后瞬间跳吐一大段
      const dtSec = Math.min(Math.max((now - prev) / 1000, 0), 0.05)
      lastTimeRef.current = now

      const backlog = target.length - currentLen

      // 动态速率计算：基础匀速 + 超阈值平滑比例加速；流结束时温和加速收尾
      let speed = baseSpeed
      if (backlog > backlogThreshold) {
        speed += (backlog - backlogThreshold) * 2.4
      }
      if (!streaming) {
        speed = Math.max(speed, 95 + backlog * 3.2)
      }
      speed = Math.min(speed, maxSpeed)

      carryRef.current += speed * dtSec
      const step = Math.floor(carryRef.current)

      if (step >= 1) {
        carryRef.current -= step
        const nextLen = alignSliceEnd(target, Math.min(currentLen + step, target.length))
        displayedLenRef.current = nextLen
        setDisplayedLen(nextLen)
      }

      if (displayedLenRef.current < target.length || streamingRef.current) {
        rafIdRef.current = requestAnimationFrame(tick)
      } else {
        rafIdRef.current = null
        lastTimeRef.current = null
        carryRef.current = 0
      }
    }

    rafIdRef.current = requestAnimationFrame(tick)

    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
      lastTimeRef.current = null
    }
  }, [targetText, isStreaming, baseSpeed, backlogThreshold, maxSpeed])

  const safeEnd = Math.min(displayedLen, targetText.length)
  const displayedText =
    !isStreaming && safeEnd >= targetText.length
      ? targetText
      : targetText.slice(0, safeEnd)

  const isRevealing = isStreaming || safeEnd < targetText.length

  return { displayedText, isRevealing }
}

/**
 * 流式 Markdown 未闭合语法稳定化工具：
 * 仅在流式输出过程中临时补全未闭合的代码块、行内代码、加粗与链接，
 * 避免半截语法导致 Markdown 渲染抖动或退化为裸星号/裸链接。
 */
export function stabilizeStreamingMarkdown(raw: string): string {
  if (!raw) return raw
  let text = raw

  // 1. 检测围栏代码块（```）是否未闭合
  const fenceMatches = text.match(/```/g)
  const hasOpenFence = Boolean(fenceMatches && fenceMatches.length % 2 === 1)
  if (hasOpenFence) {
    return `${text}\n\`\`\``
  }

  // 2. 暂缓暴露末尾未闭合的 Markdown 链接结构，如 [标题](http... 或 [标题](
  text = text.replace(/\[([^\]]+)\]\([^)\n]*$/, "$1")

  // 3. 暂缓暴露末尾刚刚冒出的孤立符号（如单独的 *、**、`、#），等后续正文到达再完整渲染
  text = text.replace(/(\*{1,2}|`|~~)$/, "")

  // 4. 在最后一个段落中，如果存在未闭合的行内代码 `，临时补齐
  const lastParagraphStart = Math.max(text.lastIndexOf("\n\n"), 0)
  const tail = text.slice(lastParagraphStart)

  const inlineTicks = tail.match(/`/g)
  if (inlineTicks && inlineTicks.length % 2 === 1) {
    text = `${text}\``
  }

  // 5. 在最后一个段落中，如果存在未闭合的加粗 **，临时补齐
  const updatedTail = text.slice(lastParagraphStart)
  const boldMarkers = updatedTail.match(/\*\*/g)
  if (boldMarkers && boldMarkers.length % 2 === 1) {
    text = `${text}**`
  }

  return text
}
