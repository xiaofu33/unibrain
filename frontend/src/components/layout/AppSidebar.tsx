import { useMemo, useRef, useState } from "react"
import {
  BarChartIcon,
  Copy01Icon,
  Delete02Icon,
  Folder02Icon,
  InboxIcon,
  Moon02Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  Search01Icon,
  Settings01Icon,
  Sun02Icon,
} from "@hugeicons/core-free-icons"
import { AppIcon } from "@/components/ui/app-icon"
import { toast } from "sonner"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useTheme } from "@/components/theme-provider"
import type { ActiveModule, ConversationItem } from "@/types/api"

interface AppSidebarProps {
  activeModule: ActiveModule
  onSelectModule: (module: ActiveModule) => void
  conversations: ConversationItem[]
  activeSessionId: string | null
  isLoadingConvs: boolean
  onSelectSession: (sessionId: string) => void
  onNewChat: () => void
  onRenameSession?: (conv: ConversationItem) => void
  onDeleteSession?: (conv: ConversationItem) => void
}

/** 极简克制单层侧边栏（原生 shadcn Sidebar collapsible="icon"，无冗余分割线与数字徽章） */
export function AppSidebar({
  activeModule,
  onSelectModule,
  conversations,
  activeSessionId,
  isLoadingConvs,
  onSelectSession,
  onNewChat,
  onRenameSession,
  onDeleteSession,
}: AppSidebarProps) {
  const { resolvedTheme, toggleTheme } = useTheme()
  const { state, setOpen } = useSidebar()
  const [searchOpen, setSearchOpen] = useState(false)
  const [keyword, setKeyword] = useState("")
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  const filteredConversations = useMemo(() => {
    const trimmed = keyword.trim().toLowerCase()
    if (!trimmed) return conversations
    return conversations.filter((c) => c.title.toLowerCase().includes(trimmed))
  }, [conversations, keyword])

  const handleToggleSearch = () => {
    if (state === "collapsed") {
      setOpen(true)
      setSearchOpen(true)
      setTimeout(() => searchInputRef.current?.focus(), 160)
      return
    }
    const next = !searchOpen
    setSearchOpen(next)
    if (next) {
      setTimeout(() => searchInputRef.current?.focus(), 50)
    } else {
      setKeyword("")
    }
  }

  return (
    <Sidebar collapsible="icon" className="border-sidebar-border">
      {/* 顶栏：品牌名 + 按需搜索 + 原生折叠按钮（折叠按钮锚定 right-0，随宽度收缩自然滑至 56px 正中） */}
      <SidebarHeader className="gap-2 overflow-hidden px-3 pt-3 pb-1.5">
        <div className="relative flex h-8 items-center">
          <button
            type="button"
            onClick={() => onSelectModule("chat")}
            className="min-w-0 truncate pr-16 pl-1.5 text-[18px] font-semibold tracking-tight whitespace-nowrap text-sidebar-foreground transition-opacity duration-200 group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:opacity-0"
          >
            UniBrain
          </button>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="搜索历史会话"
            onClick={handleToggleSearch}
            className="absolute right-8.5 size-8 rounded-lg text-muted-foreground transition-opacity duration-200 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:opacity-0 [&_svg]:size-[18px]"
          >
            <AppIcon icon={Search01Icon} active={searchOpen} />
          </Button>
          <SidebarTrigger className="absolute right-0 size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground [&_svg]:size-[18px]" />
        </div>

        {searchOpen && (
          <div className="px-0.5 transition-opacity duration-200 group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:h-0 group-data-[collapsible=icon]:overflow-hidden group-data-[collapsible=icon]:opacity-0">
            <SidebarInput
              ref={searchInputRef}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索历史会话…"
              className="h-8 rounded-lg text-xs"
            />
          </div>
        )}
      </SidebarHeader>

      <SidebarContent>
        {/* 主导航分组（展开与折叠态图标左边距对齐，收起时仅平滑淡出文字） */}
        <SidebarGroup className="px-2.5 py-2">
          <SidebarGroupContent>
            <SidebarMenu className="gap-0.5">
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="新对话"
                  onClick={onNewChat}
                  className="h-9 gap-1.5 rounded-lg px-2.5 text-[14px] font-normal tracking-normal text-sidebar-foreground/80 hover:text-sidebar-foreground data-active:text-sidebar-foreground [&_svg]:size-[17px]"
                >
                  <AppIcon
                    icon={PencilEdit02Icon}
                    className="text-sidebar-foreground/60 group-hover/menu-button:text-sidebar-foreground/85"
                  />
                  <span>新对话</span>
                </SidebarMenuButton>
              </SidebarMenuItem>

              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="制度库"
                  isActive={activeModule === "documents"}
                  onClick={() => onSelectModule("documents")}
                  className="h-9 gap-1.5 rounded-lg px-2.5 text-[14px] font-normal tracking-normal text-sidebar-foreground/80 hover:text-sidebar-foreground data-active:text-sidebar-foreground [&_svg]:size-[17px]"
                >
                  <AppIcon
                    icon={Folder02Icon}
                    active={activeModule === "documents"}
                    className={
                      activeModule === "documents"
                        ? "text-sidebar-foreground"
                        : "text-sidebar-foreground/60 group-hover/menu-button:text-sidebar-foreground/85"
                    }
                  />
                  <span>制度库</span>
                </SidebarMenuButton>
              </SidebarMenuItem>

              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="实验对比"
                  isActive={activeModule === "eval"}
                  onClick={() => onSelectModule("eval")}
                  className="h-9 gap-1.5 rounded-lg px-2.5 text-[14px] font-normal tracking-normal text-sidebar-foreground/80 hover:text-sidebar-foreground data-active:text-sidebar-foreground [&_svg]:size-[17px]"
                >
                  <AppIcon
                    icon={BarChartIcon}
                    active={activeModule === "eval"}
                    className={
                      activeModule === "eval"
                        ? "text-sidebar-foreground"
                        : "text-sidebar-foreground/60 group-hover/menu-button:text-sidebar-foreground/85"
                    }
                  />
                  <span>实验对比</span>
                </SidebarMenuButton>
              </SidebarMenuItem>

              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="Bad Case"
                  isActive={activeModule === "badcases"}
                  onClick={() => onSelectModule("badcases")}
                  className="h-9 gap-1.5 rounded-lg px-2.5 text-[14px] font-normal tracking-normal text-sidebar-foreground/80 hover:text-sidebar-foreground data-active:text-sidebar-foreground [&_svg]:size-[17px]"
                >
                  <AppIcon
                    icon={InboxIcon}
                    active={activeModule === "badcases"}
                    className={
                      activeModule === "badcases"
                        ? "text-sidebar-foreground"
                        : "text-sidebar-foreground/60 group-hover/menu-button:text-sidebar-foreground/85"
                    }
                  />
                  <span>Bad Case</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {/* 历史会话分组（折叠时平滑淡出，避免 display:none 瞬间消失） */}
        <SidebarGroup className="mt-3 flex-1 overflow-hidden transition-opacity duration-200 group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:opacity-0">
          <SidebarGroupLabel className="h-7 text-xs font-normal tracking-normal text-muted-foreground/80">
            最近
          </SidebarGroupLabel>
          <SidebarGroupContent className="flex flex-1 flex-col">
            {isLoadingConvs ? (
              <SidebarMenu className="gap-0.5">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <SidebarMenuItem key={idx}>
                    <SidebarMenuSkeleton />
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            ) : filteredConversations.length === 0 ? (
              <div className="flex flex-1 items-center justify-center px-3 text-center">
                <span className="text-xs text-muted-foreground/75">
                  {keyword ? "无匹配会话" : "暂无历史会话"}
                </span>
              </div>
            ) : (
              <SidebarMenu className="gap-0.5">
                {filteredConversations.map((conv) => {
                  const isActive =
                    activeModule === "chat" && conv.id === activeSessionId
                  return (
                    <SidebarMenuItem key={conv.id}>
                      <SidebarMenuButton
                        isActive={isActive}
                        onClick={() => onSelectSession(conv.id)}
                        title={conv.title}
                        className="h-9 rounded-lg text-[14px] font-normal tracking-normal text-sidebar-foreground/75 hover:text-sidebar-foreground data-active:text-sidebar-foreground"
                      >
                        <span>{conv.title}</span>
                      </SidebarMenuButton>

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <SidebarMenuAction
                            showOnHover
                            aria-label="会话更多操作"
                          >
                            <AppIcon icon={MoreHorizontalIcon} />
                          </SidebarMenuAction>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent side="right" align="start">
                          <DropdownMenuGroup>
                            {onRenameSession && (
                              <DropdownMenuItem
                                onClick={() => onRenameSession(conv)}
                              >
                                <AppIcon icon={PencilEdit02Icon} />
                                <span>重命名</span>
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              onClick={() => {
                                void navigator.clipboard?.writeText(conv.title)
                                toast.success("已复制会话标题")
                              }}
                            >
                              <AppIcon icon={Copy01Icon} />
                              <span>复制标题</span>
                            </DropdownMenuItem>
                            {onDeleteSession && (
                              <DropdownMenuItem
                                variant="destructive"
                                onClick={() => onDeleteSession(conv)}
                              >
                                <AppIcon icon={Delete02Icon} />
                                <span>删除会话</span>
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            )}
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      {/* 无分割线极简单行底栏：头像固定左锚点零位移，用户名与图标按钮折叠时平滑淡出 */}
      <SidebarFooter className="overflow-hidden px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Avatar className="size-8 shrink-0 rounded-full">
              <AvatarFallback className="rounded-full bg-primary text-xs font-medium text-primary-foreground">
                XF
              </AvatarFallback>
            </Avatar>
            <span className="truncate text-[13.5px] font-normal whitespace-nowrap text-sidebar-foreground/80 transition-opacity duration-200 group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:opacity-0">
              Xiaofu
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-0.5 transition-opacity duration-200 group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:opacity-0">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={
                    resolvedTheme === "dark" ? "切换浅色模式" : "切换深色模式"
                  }
                  onClick={toggleTheme}
                  className="size-8 rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                >
                  <AppIcon
                    icon={Moon02Icon}
                    altIcon={Sun02Icon}
                    showAlt={resolvedTheme === "dark"}
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">
                {resolvedTheme === "dark" ? "切换浅色模式" : "切换深色模式"}
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="系统设置"
                  onClick={() => toast.info("系统设置即将开放")}
                  className="size-8 rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                >
                  <AppIcon icon={Settings01Icon} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">系统设置</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  )
}
