import { useMemo, useRef, useState } from "react"
import {
  BarChart3,
  Copy,
  FolderOpen,
  Moon,
  MoreHorizontal,
  Search,
  Settings,
  SquarePen,
  Sun,
  Trash2,
} from "lucide-react"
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
      {/* 顶栏：品牌名 + 按需搜索 + 原生折叠按钮 */}
      <SidebarHeader className="gap-2 px-3 pt-3 pb-1.5">
        <div className="flex items-center justify-between gap-1 group-data-[collapsible=icon]:justify-center">
          <button
            type="button"
            onClick={() => onSelectModule("chat")}
            className="truncate px-1.5 text-[18px] font-semibold tracking-tight text-sidebar-foreground group-data-[collapsible=icon]:hidden"
          >
            UniBrain
          </button>

          <div className="flex items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="搜索历史会话"
              onClick={handleToggleSearch}
              className="size-8 rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground group-data-[collapsible=icon]:hidden [&_svg]:size-[18px]"
            >
              <Search />
            </Button>
            <SidebarTrigger className="size-8 rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground [&_svg]:size-[18px]" />
          </div>
        </div>

        {searchOpen && (
          <div className="px-0.5 group-data-[collapsible=icon]:hidden">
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
        {/* 主导航分组（统一 rounded-lg，严格唯一选中态） */}
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu className="gap-0.5">
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="新对话"
                  onClick={onNewChat}
                  className="h-9 gap-2.5 rounded-lg text-[14px] font-normal tracking-normal text-sidebar-foreground/85 hover:text-sidebar-foreground data-active:text-sidebar-foreground [&_svg]:size-[17px]"
                >
                  <SquarePen strokeWidth={1.75} className="text-muted-foreground" />
                  <span>新对话</span>
                </SidebarMenuButton>
              </SidebarMenuItem>

              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="制度库"
                  isActive={activeModule === "documents"}
                  onClick={() => onSelectModule("documents")}
                  className="h-9 gap-2.5 rounded-lg text-[14px] font-normal tracking-normal text-sidebar-foreground/85 hover:text-sidebar-foreground data-active:text-sidebar-foreground [&_svg]:size-[17px]"
                >
                  <FolderOpen strokeWidth={1.75} className="text-muted-foreground" />
                  <span>制度库</span>
                </SidebarMenuButton>
              </SidebarMenuItem>

              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="检索统计"
                  onClick={() => toast.info("检索统计看板即将接入")}
                  className="h-9 gap-2.5 rounded-lg text-[14px] font-normal tracking-normal text-sidebar-foreground/85 hover:text-sidebar-foreground data-active:text-sidebar-foreground [&_svg]:size-[17px]"
                >
                  <BarChart3 strokeWidth={1.75} className="text-muted-foreground" />
                  <span>检索统计</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {/* 历史会话分组（分组标签三级浅灰，未选中会话二级柔和深灰，hover/选中加深至一级主色） */}
        <SidebarGroup className="mt-3 flex-1 group-data-[collapsible=icon]:hidden">
          <SidebarGroupLabel className="h-7 text-xs font-normal tracking-normal text-muted-foreground/75">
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
                        className="h-9 rounded-lg text-[14px] font-normal tracking-normal text-sidebar-foreground/80 hover:text-sidebar-foreground data-active:text-sidebar-foreground"
                      >
                        <span>{conv.title}</span>
                      </SidebarMenuButton>

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <SidebarMenuAction
                            showOnHover
                            aria-label="会话更多操作"
                          >
                            <MoreHorizontal />
                          </SidebarMenuAction>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent side="right" align="start">
                          <DropdownMenuGroup>
                            <DropdownMenuItem
                              onClick={() => {
                                void navigator.clipboard?.writeText(conv.title)
                                toast.success("已复制会话标题")
                              }}
                            >
                              <Copy />
                              <span>复制标题</span>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() =>
                                toast.info("后端删除会话接口接入后即可删除")
                              }
                            >
                              <Trash2 />
                              <span>删除会话</span>
                            </DropdownMenuItem>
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

      {/* 无分割线极简单行底栏：圆形头像 + 用户名在左，明暗切换与设置纯图标在右 */}
      <SidebarFooter className="px-3 py-2.5">
        <div className="flex items-center justify-between gap-2 px-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
          <div className="flex min-w-0 items-center gap-2">
            <Avatar className="size-8 shrink-0 rounded-full">
              <AvatarFallback className="rounded-full bg-primary text-xs font-medium text-primary-foreground">
                XF
              </AvatarFallback>
            </Avatar>
            <span className="truncate text-[13.5px] font-normal text-sidebar-foreground/90 group-data-[collapsible=icon]:hidden">
              Xiaofu
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-0.5 group-data-[collapsible=icon]:hidden">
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
                  {resolvedTheme === "dark" ? <Sun /> : <Moon />}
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
                  <Settings />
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
