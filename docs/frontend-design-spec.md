# UniBrain 前端设计规范（Frontend Design Specification）

> 本文档定义 UniBrain 企业制度 RAG 系统的前端视觉语言、布局骨架、组件规范与工程约束。所有前端页面与后续新增功能模块均须严格遵循本规范，彻底废弃旧版 `static/style.css` 样式体系。

---

## 1. 核心设计原则

1. **100% 原生 shadcn/ui 设计语言**：不引入第三方花哨主题、渐变背景或旧版风格残留，所有业务组件（对话气泡、引用徽章、制度表格、PDF 预览、空状态）均以 shadcn/ui 原生语义变量和基础组件组装。
2. **克制与高可读性**：以纯净中性灰（Neutral）+ 细腻 `1px` 边框构建层次，阴影极度克制，将视觉焦点留给制度问答内容与原文对照。
3. **硬朗克制的极简圆角**：采用 `--radius: 0.375rem`（6px）~ `0.5rem`（8px）的干练圆角阶梯，拒绝大圆角（`rounded-3xl`）带来的松散感，凸显专业工具的锋利质感。
4. **ChatGPT 无缝一体化布局 + 原生 shadcn 组件**：采用官方 `<SidebarProvider>` + `<Sidebar collapsible="icon">` + `<SidebarInset>`，侧边栏与主画布无缝衔接，无外层多余灰边和圆角套盒。

---

## 2. 视觉基础（Design Tokens）

### 2.1 色板体系（shadcn Neutral）
- 初始化配置：`baseColor: "neutral"`，开启 CSS Variables（`cssVariables: true`），支持浅色 / 深色一键切换。
- **强制约束**：业务代码中**严禁**写死十六进制色值（如 `#ffffff`、`#111827`）或非语义色类（如 `bg-gray-900`、`text-slate-500`），必须统一使用语义 Token：

| 语义变量 / Tailwind 类 | 用途 |
| :--- | :--- |
| `bg-background` / `text-foreground` | 主页面底色与主文字 |
| `bg-sidebar` / `border-sidebar-border` | 一级图标轨与二层边栏底色及分割线 |
| `bg-card` / `border-border` | Inset 主内容卡片、对话框、表单卡片 |
| `bg-muted` / `text-muted-foreground` | 次级背景、时间戳、辅助说明、占位符 |
| `bg-primary` / `text-primary-foreground` | 主操作按钮（新建对话、发送、上传）、用户消息气泡 |
| `bg-secondary` / `text-secondary-foreground` | 次级按钮、文档标签、来源引用底色 |
| `bg-accent` / `text-accent-foreground` | 列表 Hover / Active 选中态 |
| `bg-destructive` / `text-destructive` | 删除文档、清空记录等危险操作 |

### 2.2 圆角阶梯（硬朗极简 · `--radius: 0.375rem` ~ `0.5rem`）
- **卡片 / Dialog / 底部输入框**：`rounded-lg`（`8px`）或 `rounded-xl`（`10px~12px`），禁用 `rounded-2xl` / `rounded-3xl` 大圆角
- **按钮 / 输入控件 / 侧边栏菜单项 / 图标容器**：`rounded-md`（`6px`）
- **徽章 / `Kbd` / 来源引用标签**：`rounded-sm`（`4px`）或 `rounded-md`（`6px`）

### 2.3 字体与排版
- **无衬线字体栈**：`'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif`
- **等宽字体**：用于代码块、页码、文档大小、API 指标，配合 `tabular-nums` 保证数字垂直对齐。
- **字号层级**：
  - 页面主标题：`text-base font-semibold`（`16px`）
  - 区块/卡片标题：`text-sm font-semibold`（`14px`）
  - 正文 / 对话内容：`text-sm leading-relaxed`（`14px` / 行高 `1.625`）
  - 辅助文字 / 时间戳 / 徽章：`text-xs text-muted-foreground`（`12px`，全站最小字号）

### 2.4 图标规范
- 全站统一使用 `lucide-react` 线性图标，默认 `className="size-4"`（16px），常规 `strokeWidth={1.75}`。
- **禁止**在界面功能按钮、导航栏、状态提示中使用 Emoji（如 🧠、✨、✅、❌）。

---

## 3. 布局与空间规范（ChatGPT 无缝布局 + 原生 `Sidebar collapsible="icon"`）

### 3.1 全局应用壳子（AppShell）
- **侧边栏（`<Sidebar collapsible="icon">`）**：展开宽 `16rem`（256px），通过顶部 `<SidebarTrigger>` 或快捷键 `⌘B` 折叠为 `3rem`（48px）纯图标栏，附带 `<SidebarRail>` 边缘折叠轨。
  - 顶部：`UniBrain` 品牌名 + 按需展开搜索图标 + `<SidebarTrigger>`。
  - 主菜单：扁平原生 `<SidebarMenuButton>`（「新对话」「制度库」+ `<SidebarMenuBadge>`「检索统计」）。
  - 历史会话：单组「最近」+ `<SidebarMenuAction showOnHover>` 接入 `<DropdownMenu>`。
  - 底部：单行用户栏，左侧原生 `<Avatar>` + 用户名，右侧明暗模式切换与系统设置纯图标按钮（带 `<Tooltip>`）。
- **无缝主画布（`<SidebarInset>`）**：
  - 与侧边栏自然贴边衔接，无外层灰边与圆角盒子。
  - 顶栏高度 `h-13`，左侧原生 `<Breadcrumb>` 面包屑，右侧制度数量 `<Badge variant="outline">`，底部配极细 `border-b border-border/60`。

### 3.2 左右可拖拽分屏（`Resizable`）
- 用于「智能问答」模块的 **AI 对话流 | PDF 原文对照**：
  - 默认状态：仅展示对话区（对话内容居中限宽 `max-w-3xl`，避免超宽屏长文难读）。
  - 点击任意 `[来源: xxx]` 徽章后：右侧平滑展开 `ResizablePanel`（默认占比 `42%`，最小 `28%`，最大 `60%`），中间带 `ResizableHandle withHandle`，支持鼠标自由拖拽调整比例。
  - 移动端（`< 768px`）：自动降级为 `Sheet` 抽屉，避免挤压对话区域。

---

## 4. 核心业务组件与状态规范

### 4.1 智能问答（Chat）
- **空状态（New Chat）**：居中展示品牌图标、简短欢迎语 + 2×2 快捷制度提问 `Card` 网格，点击即发起提问。
- **用户消息**：右对齐紧凑圆角气泡（`bg-primary text-primary-foreground rounded-2xl rounded-tr-sm`）。
- **AI 回复**：左对齐无重框排版，使用 `react-markdown` + `remark-gfm` 渲染（规范表格、有序/无序列表、引用块、代码块）；流式输出中显示细腻的呼吸脉冲指示器。
- **来源引用（Citation）**：自动解析回复中的 `[来源: 文件名]`，在正文或回复底部渲染为可点击的 `Badge`（`variant="secondary"` + `FileText` 图标 + 超长截断 + `Tooltip` 完整文件名）。
- **消息操作栏**：Hover 时显现「复制全文」按钮（复制后短暂变为 `Check` 图标 + Toast 提示）。
- **底部输入区**：居中悬浮圆角输入框（`rounded-2xl border bg-background`），`Textarea` 自适应高度，`Enter` 发送 / `Shift+Enter` 换行；流式生成期间发送按钮切换为「停止生成」（绑定 `AbortController`）。

### 4.2 制度知识库（Documents）
- 顶部区域：紧凑型拖拽上传区（支持 PDF / Word / TXT）+ 搜索输入框。
- 文档列表：基于 shadcn `Table`（参考 `dashboard-01`），展示文件名、格式/分类 `Badge`、状态、操作列（预览、删除）。
- 危险操作：点击删除必须弹出 `AlertDialog` 二次确认，成功后通过 `Sonner` Toast 反馈。

### 4.3 全状态覆盖
- **Loading**：历史会话、消息记录、文档列表加载时统一使用 `Skeleton` 骨架屏。
- **Error**：接口失败或 SSE 中断时，在对应区域展示带边框的 `Alert` 提示并提供「重试」按钮。
- **Toast**：文件上传进度/成功、删除成功、复制成功等轻量反馈统一走 `Sonner`。

---

## 5. 模块路由与扩展规划

所有一级模块均注册在左侧图标轨，复用同一套 `AppShell`：

| 模块 | 路由 | 图标 (`lucide-react`) | 二层边栏 | 阶段 |
| :--- | :--- | :--- | :--- | :--- |
| 智能问答 | `/chat` | `MessageSquare` | 显示（历史会话） | 第一期 |
| 制度知识库 | `/documents` | `FolderOpen` | 自动收起（宽屏） | 第一期 |
| RAG 评测看板 | `/eval` | `BarChart3` | 自动收起（宽屏） | 预留扩展 |
| 系统设置 | `/settings` | `Settings` | 自动收起 | 预留扩展 |

---

## 6. 前端工程与目录规范

- **技术栈**：React 19 + TypeScript + Vite + Tailwind CSS v4 + shadcn/ui + `pnpm`
- **目录结构**：
  ```text
  frontend/
  ├── src/
  │   ├── components/
  │   │   ├── ui/          # 严格保留 shadcn MCP 安装的原生组件，不混入业务逻辑
  │   │   ├── layout/      # AppShell、IconRail、ContextSidebar、ThemeToggle
  │   │   ├── chat/        # ChatView、MessageItem、CitationBadge、PromptInput、PdfPreviewPanel
  │   │   └── documents/   # DocumentsView、UploadDropzone、DocumentTable
  │   ├── hooks/           # useChatStream、useConversations、useDocuments
  │   ├── services/        # 封装 /api/v1/* 请求与 SSE 解析
  │   ├── types/           # 前后端接口 TypeScript 类型定义
  │   └── lib/             # utils.ts (cn)、markdown.ts
  └── components.json      # shadcn/ui 配置（baseColor: neutral）
  ```
- **前后端联调与部署**：
  - 开发期：Vite `server.proxy` 将 `/api` 与 `/static/uploads` 转发至 FastAPI（`http://127.0.0.1:8000`）。
  - 生产期：`pnpm build` 产出至 `frontend/dist`，由 FastAPI `app/main.py` 托管静态资源，`/static/uploads` 保持独立挂载。
