import {
  HugeiconsIcon,
  type HugeiconsIconProps,
  type IconSvgElement,
} from "@hugeicons/react"
import { cn } from "@/lib/utils"

/**
 * 图标视觉重量层级（不引入杂色，仅通过线条粗细与灰度浓度区分主次）：
 * - subtle：弱辅助/装饰（空状态快捷建议、输入框前缀、引用小图标）
 * - default：常规导航与工具栏按钮
 * - active：选中态 / 聚焦态（比 default 更扎实，形成清晰状态对比）
 * - strong：强操作 CTA 与成功反馈（发送、停止、确认勾选）
 */
export type IconTone = "subtle" | "default" | "active" | "strong"

const TONE_STROKE_WIDTH: Record<IconTone, number> = {
  subtle: 1.5,
  default: 1.75,
  active: 2.0,
  strong: 2.2,
}

export interface AppIconProps
  extends Omit<HugeiconsIconProps, "icon" | "strokeWidth"> {
  /** Hugeicons 图标数据 */
  icon: IconSvgElement
  /** 视觉重量层级，默认 default */
  tone?: IconTone
  /** 快捷激活态：为 true 时自动提升为 active 线条重量并触发 altIcon 切换 */
  active?: boolean
  /** 手动覆盖线条粗细（仅在特殊场景使用） */
  strokeWidth?: number
}

/** 统一封装的 Hugeicons 圆角图标组件，集中管理全站图标层级与双态反馈 */
export function AppIcon({
  icon,
  altIcon,
  showAlt,
  tone = "default",
  active = false,
  strokeWidth,
  size,
  className,
  ...props
}: AppIconProps) {
  const resolvedTone: IconTone = active ? "active" : tone
  const resolvedStroke = strokeWidth ?? TONE_STROKE_WIDTH[resolvedTone]

  return (
    <HugeiconsIcon
      icon={icon}
      altIcon={altIcon}
      showAlt={showAlt ?? (Boolean(altIcon) && active)}
      strokeWidth={resolvedStroke}
      size={size ?? "1em"}
      className={cn("shrink-0 transition-[color,opacity,transform] duration-150", className)}
      {...props}
    />
  )
}

export type { IconSvgElement }
