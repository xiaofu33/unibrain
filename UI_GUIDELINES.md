# UniBrain UI 设计与开发规范（UI_GUIDELINES.md）

> 本文档提炼自当前仓库真实前端实现（基准：`src/index.css`、`src/chat-typography.css`、`src/App.tsx`、`src/components/layout/AppSidebar.tsx`、`src/components/chat/ChatView.tsx`、`src/components/documents/DocumentsView.tsx`），作为后续开发「实验大盘与对比页」「Bad Case 收件箱」等页面的强约束施工手册。

---

## 1. 核心审美基调与红线反模式（Do / Don't）

**视觉 DNA（提炼自聊天主页与全局侧边栏）**：
- **纯中性灰阶（Chroma = 0）**：明暗两套主题均收敛于纯中性灰度（`oklch(L 0 0)`），依靠明度差（而非彩色块）建立空间层次。
- **柔和表面过渡**：左侧栏（`bg-sidebar`）与主画布（`bg-background`）仅相差 1.5%–3.7% 明度，辅以极轻 6% 透明度边线（`border-sidebar-border`），杜绝硬切块。
- **高留白与细腻描边**：优先 1px 细边框（`border-border` / `ring-foreground/10`）与柔和多层阴影（`shadow-card` / `shadow-raised`），交互反馈仅通过轻底色填充与图标线条粗细变化表达。

| 规范要求（Do） | 严禁反模式（Don't） |
| --- | --- |
| 全量使用 `index.css` 定义的语义 Token（`bg-background`、`bg-card`、`text-muted-foreground` 等） | 禁止使用高饱和渐变、荧光色、纯黑 `#000` / 纯白 `#fff` 硬编码或传统刺眼后台配色（如大面积蓝/紫/绿实心卡片） |
| 所有新页面挂载在 `SidebarInset` 内，保持 `bg-sidebar` → `bg-background` 柔和过渡 | 禁止在页面内自建二级左侧导航、修改侧边栏宽度或用重色顶栏破坏壳层过渡层次 |
| 标题、指标标签、空状态保持一语中的，用数字和状态徽章说话 | 禁止在页面顶部、筛选栏或卡片内堆砌冗余的“小字解释文案”（如“本页面用于展示……”） |
| 优先复用 `src/components/ui/` 已有组件原语（`shadcn/ui` + `prompt-kit`） | 禁止绕过已有基础组件库用原生 `<table>`/`<button>`/`<dialog>` 硬拼伪装样式 |
| 统一使用 `@hugeicons/core-free-icons` + `<AppIcon />` 单线条圆角图标 | 禁止混入 Lucide、Heroicons、手写 SVG 或填充风格图标 |
| 所有指标、百分比、Delta、页码与时间戳强制添加 `tabular-nums` | 禁止在表格或 KPI 卡片中混排非等宽数字导致列宽抖动与视觉错位 |

---

## 2. 精确 Design Token 契约

### 2.1 表面与色彩层级（提取自 `src/index.css`）

| 视觉角色 | CSS 变量 | Tailwind 类名 | 浅色实测值（`:root`） | 深色实测值（`.dark`） |
| --- | --- | --- | --- | --- |
| 侧边栏背景 | `--sidebar` | `bg-sidebar` | `oklch(0.985 0 0)` | `oklch(0.138 0 0)` |
| 侧边栏边线 | `--sidebar-border` | `border-sidebar-border` | `oklch(0 0 0 / 6%)` | `oklch(1 0 0 / 6%)` |
| 侧边栏悬停/选中 | `--sidebar-accent` | `bg-sidebar-accent` | `oklch(0.9521 0 0)` | `oklch(0.235 0 0)` |
| 主画布背景 | `--background` | `bg-background` | `oklch(1 0 0)` | `oklch(0.175 0 0)` |
| 卡片表面 | `--card` | `bg-card` | `oklch(1 0 0)` | `oklch(0.175 0 0)` |
| 浮层/抽屉/菜单 | `--popover` | `bg-popover` | `oklch(1 0 0)` | `oklch(0.2 0 0)` |
| 辅助容器/表头底 | `--muted` / `--secondary` | `bg-muted` / `bg-secondary` | `oklch(0.967 0 0)` | `oklch(0.255 0 0)` |
| 悬停态底色 | `--accent` | `hover:bg-accent` | `oklch(0.9521 0 0)` | `oklch(0.255 0 0)` |
| 主文字 / 强强调 | `--foreground` | `text-foreground` | `oklch(0.22 0 0)` | `oklch(0.985 0 0)` |
| 次级文字 / 辅助 | `--muted-foreground` | `text-muted-foreground` | `oklch(0.58 0 0)` | `oklch(0.705 0 0)` |
| 主操作按钮 | `--primary` | `bg-primary text-primary-foreground` | `oklch(0.22 0 0)` | `oklch(0.985 0 0)` |
| 危险/删除态 | `--destructive` | `bg-destructive/10 text-destructive` | `oklch(0.577 0.245 27.325)` | `oklch(0.704 0.191 22.216)` |
| 细边框 / 输入框 | `--border` / `--input` | `border-border` / `border-input` | `oklch(0.9461 0 0)` | `oklch(1 0 0 / 8%)` / `12%` |
| 焦点环 | `--ring` | `ring-ring/50` | `oklch(0.6698 0 0)` | `oklch(0.552 0 0)` |
| PDF/辅画布底 | `--pdf-canvas` | `bg-pdf-canvas` | `#f4f4f4` | `oklch(0.155 0 0)` |

### 2.2 评测数据态语义色 `[新增建议]`

> 现有仓库仅定义了 `--destructive`，尚未覆盖评测大盘与 Bad Case 状态。新增状态色**必须遵循「浅色半透明底（8%–12%）+ 清晰深/亮文字 + 细描边（20%–30%）」原则**，严禁大块高饱和纯色填充：

| 评测语义 | 适用场景 | 推荐类名组合 `[新增建议]`（明暗自适应） |
| --- | --- | --- |
| `passed` | 通过、门禁绿灯、正向提升 | `border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300` |
| `regressed` / `failed` | 退化、失败、门禁阻断 | `border-destructive/30 bg-destructive/10 text-destructive dark:border-destructive/35 dark:bg-destructive/15` |
| `fixed` | Bad Case 已修复、历史转绿 | `border-sky-500/25 bg-sky-500/10 text-sky-700 dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-300` |
| `high_risk` | 高风险、需人工复核、边缘告警 | `border-amber-500/30 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300` |
| `pending` | 待处理、排队中、未评测 | `border-border bg-muted/60 text-muted-foreground` |

### 2.3 几何、圆角阶梯与阴影栈

基准圆角 `--radius: 0.5rem`（`8px`），`@theme inline` 映射：`rounded-sm`（6px）、`rounded-md`（8px）、`rounded-lg`（10px）、`rounded-xl`（12px）、`rounded-2xl`（14px）。

| 容器层级 | 推荐圆角 | 边框与阴影规范 |
| --- | --- | --- |
| 对话主输入框 / 特殊大浮层 | `rounded-3xl` | `border border-input bg-background shadow-xs` |
| 卡片 / 指标卡 / 数据面板 | `rounded-xl` 或 `rounded-2xl`（`Card` 原语） | `border border-border bg-card`（或 `ring-1 ring-foreground/10`），浮起态用 `shadow-card` |
| 下拉菜单 / HoverCard / 弹出层 | `rounded-xl` | `bg-popover shadow-raised`（已定义于 `index.css`） |
| 导航项 / 图标按钮 / 搜索框 / 表格容器 | `rounded-lg` | 导航项无常驻边框；表格容器 `border border-border bg-card overflow-hidden` |
| 胶囊标签（Badge / Citation / 筛选 Pill） | `rounded-full`（或 `Badge` 默认 `rounded-4xl`） | `border border-border`（细描边）或无边框浅底 |

### 2.4 排版与数字规范

- **全局字体栈**：`--font-sans`（系统无衬线 + `PingFang SC` / `Microsoft YaHei`）、`--font-mono`（`SF Mono` / `Menlo` / `Consolas`），全局开启抗锯齿。
- **双排版体系**：
  - **对话阅读态（`.chat-prose`，`src/chat-typography.css`）**：正文 `16px`（移动端 `15px`）、行高 `1.75`、字重 `400`、强调上限 `600`（禁用 `700` 黑块）、最大列宽 `48rem`（`768px`）。
  - **界面控件/数据态**：页面顶栏标题 `text-sm font-medium`（或会话下拉 `text-[15.5px] font-semibold tracking-[-0.015em]`）；卡片/抽屉标题 `text-base font-medium`；表格正文与常规按钮 `text-sm`（`14px`）；表头/次级元信息/徽章 `text-xs`（`12px`）；KPI 核心数值 `text-2xl font-semibold tracking-tight tabular-nums`。
- **数字强约束**：所有指标卡数值、通过率、Diff 变化值（`+2.4%` / `-0.08`）、延迟、Token 数与表格数字列**必须**附加 `tabular-nums`，代码/ID/版本号/分数建议配合 `font-mono tabular-nums`。

---

## 3. 公共壳层与“双密度”布局规范

### 3.1 全局壳层无条件继承（`src/App.tsx` + `src/components/ui/sidebar.tsx`）

- 根节点固定锁定视口：`SidebarProvider className="h-dvh overflow-hidden"`，`body` 底色 `bg-sidebar`。
- 左侧边栏：`AppSidebar`（`collapsible="icon"`），展开宽 `16.25rem`（`260px`）、折叠宽 `3.5rem`（`56px`）、移动端抽屉 `18rem`，展开/折叠动效 `duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]`，快捷键 `Cmd/Ctrl + B`。
- 主工作区：`SidebarInset className="h-full min-w-0 overflow-hidden bg-background"`。所有新页面必须作为 `SidebarInset` 的直接子视图，采用 `flex h-full flex-col bg-background`：顶部固定 `h-12 shrink-0 px-4` 极简顶栏（移动端左侧放 `<SidebarTrigger className="size-8 rounded-lg md:hidden" />`），下方 `min-h-0 flex-1 overflow-y-auto` 独立滚动。

### 3.2 模式 A：对话/阅读态（基准：`ChatView.tsx`）

- 单栏聚焦：`mx-auto w-full max-w-3xl px-4 sm:px-6`（`768px` 阅读列宽），消息间距 `gap-6`，顶部悬浮无边框顶栏 + 渐隐遮罩，底部毛玻璃悬浮输入框。
- 宽屏（`>= 1024px`）查看原文时采用右侧平铺分屏（默认 `46%`，可拖拽 `32%–60%`，`min-w-[360px]`）；窄屏降级为全高覆盖抽屉。

### 3.3 模式 B：分析/数据态（面向「实验大盘与对比页」「Bad Case 收件箱」）

- **容器宽度与节奏**：内容区外边距 `p-5`，内层 `mx-auto flex w-full max-w-6xl flex-col gap-5`（文档管理页现用 `max-w-5xl`，宽表格/对比页可放宽至 `max-w-6xl` 或 `max-w-7xl`，禁止贴边满屏铺开）。
- **实验大盘与对比页（上下分区结构）**：
  - **上区（紧凑决策区）**：单行实验/Baseline 选择器 + 门禁状态 Badge + 3–5 张水平等宽核心 KPI 指标卡（仅展示指标名、主数值、Delta 变化，禁止堆砌说明文字）。
  - **下区（可筛选明细区）**：单行搜索/状态筛选条（胶囊按钮或轻边框筛选器）+ 逐题 Diff 数据表格。
- **单题详情承载（右侧滑出抽屉）**：
  - 点击任意题目行或 Bad Case 条目时，使用复用原语 `<Sheet>`（`side="right"`，覆盖宽度如 `sm:max-w-2xl` 或 `w-[min(92vw,720px)]`）从右侧滑出展示检索召回、重排分数、生成对比与 Judge Trace，**严禁整页路由跳转打断筛选与对比上下文**。
- **数据表格视觉约束（基于 `Table` 原语与 `DocumentsView.tsx`）**：
  - 仅保留极简横向细分割线（`border-b`），严禁纵向网格线与斑马纹。
  - 必须为 `<Table>` 设置 `table-fixed` 并给列分配比例宽度；长文本列必须配合 `min-w-0 truncate` + `title` 悬浮完整文案，或 `line-clamp-2` 控制行高。
  - **异常/退化默认高亮**：`regressed` / `failed` 行通过极浅左侧指示或 `bg-destructive/[0.04] hover:bg-destructive/[0.07]` 与状态 Badge 突出，其余通过项保持克制中性灰，降低视觉噪音。

---

## 4. 组件复用清单与图标/动效规范

### 4.1 已有基础组件清单（`src/components/ui/`）

当前仓库基于 **`shadcn/ui`（`radix-maia` 风格，Radix UI + Tailwind v4）** 与 **`prompt-kit`**，共已安装 35 个组件原语。新页面开发必须直接复用，缺失组件（如 `Tabs`、`Select`、`Checkbox`、`Dialog`、`Progress`）须通过 `npx shadcn@latest add <name>` 按同套规范引入：

| 分类 | 已安装组件文件（`@/components/ui/*`） |
| --- | --- |
| 布局与导航 | `sidebar`、`sheet`、`resizable`、`scroll-area`、`separator`、`breadcrumb` |
| 数据与展示 | `card`、`table`、`badge`、`avatar`、`kbd`、`empty`、`skeleton` |
| 交互与输入 | `button`、`input`、`textarea`、`dropdown-menu`、`tooltip`、`hover-card`、`alert-dialog` |
| 反馈与加载 | `sonner`（Toast）、`alert`、`system-message`、`spinner`、`loader`、`app-icon` |
| 对话专用（prompt-kit） | `chat-container`、`message`、`prompt-input`、`prompt-suggestion`、`scroll-button`、`markdown`、`code-block`、`source` |

### 4.2 通用模式样式基准

- **胶囊标签**：复用 `<Badge variant="secondary | outline | destructive">`（数据态语义色通过 `className` 叠加 2.2 节类名）；带数字的胶囊内数字加 `tabular-nums`。
- **筛选条**：左侧 `<Input>`（带左侧 `Search01Icon` `size-4`）+ 状态胶囊切换组（选中态 `bg-accent text-foreground border-foreground/20`，未选态 `bg-transparent text-muted-foreground hover:bg-accent/60`）+ 右侧总数统计 `text-xs text-muted-foreground`。
- **空状态**：统一复用 `Empty` + `EmptyHeader` + `EmptyMedia variant="icon"` + `EmptyTitle` + `EmptyDescription`，居中留白 `py-16`，仅一句话引导。
- **加载态**：列表与指标卡统一用 `<Skeleton className="rounded-lg" />` 占位；按钮内嵌加载用 `<Spinner data-icon="inline-start" />`；异步操作结果统一用 `sonner`（`toast.success` / `toast.error` / `toast.info`）。

### 4.3 图标与微动效规范

- **唯一图标入口**：所有图标必须从 `@hugeicons/core-free-icons` 引入，并通过 `<AppIcon />`（`src/components/ui/app-icon.tsx`）渲染，禁止裸用 `<HugeiconsIcon />`。
- **线宽层级（`tone`）**：`subtle`（`1.5`，辅助/输入框前缀/引用）、`default`（`1.75`，常规导航与工具栏）、`active`（`2.0`，选中/聚焦态，或传 `active={true}` 自动切换 `altIcon`）、`strong`（`2.2`，强 CTA 与成功勾选）。
- **尺寸阶梯**：行内小图标 `size-3.5`（14px）、按钮/表格操作 `size-4`（16px）、侧边栏主导航 `size-[17px]`、顶栏/折叠触发 `size-[18px]`。
- **克制微动效**：过渡曲线统一 `cubic-bezier(0.22, 1, 0.36, 1)`，常规交互 `duration-150`（150ms），抽屉/分屏/侧边栏 `duration-200`–`300`（200–300ms）；复杂挂载/退场使用 `motion/react`（`AnimatePresence`），所有自定义动画须尊重 `@media (prefers-reduced-motion: reduce)`。

---

## 5. AI 新页面开发自检清单

在提交新页面代码前，必须逐条核对以下 8 项（任一为「否」即不予通过）：

- [ ] **全量语义 Token**：页面与子组件是否零硬编码 hex/rgb 色彩（评测语义色除外，且均按 2.2 节半透明低饱和方案配齐 `dark:` 变体）？
- [ ] **壳层无损继承**：页面是否直接挂载于 `SidebarInset` 内、遵循 `h-12` 极简顶栏 + `min-h-0 flex-1 overflow-y-auto` 滚动边界，未破坏侧边栏过渡？
- [ ] **零冗余解释小字**：页面顶部、指标卡、筛选栏与空状态是否已清除所有“使用说明/功能介绍”式废话？
- [ ] **等宽数字对齐**：所有 KPI 数值、百分比、Delta、耗时、ID 与表格数字列是否全部启用 `tabular-nums`？
- [ ] **原语复用合规**：表格、抽屉、卡片、徽章、空状态、骨架屏、弹窗与 Toast 是否全部复用 `src/components/ui/` 原语，无手写伪装？
- [ ] **图标与动效统一**：是否全部使用 `@hugeicons/core-free-icons` + `<AppIcon />`，并正确设置 `tone` 与标准尺寸？
- [ ] **边界状态完备**：是否完整实现了 Loading（`Skeleton`）、Empty（`Empty`）、Error（`SystemMessage` / `toast.error`）以及长文本 `truncate` / `table-fixed` 防溢出？
- [ ] **明暗主题双验**：在浅色（`:root`）与深色（`.dark`）模式下，边框可见度、选中态层级、语义色对比度与焦点环是否均清晰自然？

---

## 6. 现状一致性待清理项（代码库只读扫描实录）

本次只读扫描发现现有前端代码存在以下 5 处局部不一致，建议后续择机统一清理，新页面开发时请勿效仿其旧写法：

1. **`cn` 工具函数导入路径分裂**：`src/components/ui/` 下共 20 个组件（含 `badge.tsx`、`card.tsx`、`sidebar.tsx`、`table.tsx`、`sheet.tsx`、`input.tsx` 等）从第三方包 `import { cn } from "cn"` 导入，而 `button.tsx`、`app-icon.tsx`、`DocumentsView.tsx` 从 `import { cn } from "@/lib/utils"`（含 `tailwind-merge`）导入；前者无法自动去重冲突的 Tailwind 类名。
2. **圆角规范存在双轨**：`button.tsx`、`badge.tsx`、`input.tsx` 因 `radix-maia` 预设默认带有 `rounded-4xl`（全胶囊），而 `AppSidebar.tsx`、`ChatView.tsx` 在调用处频繁手写 `rounded-lg` 覆盖；`DocumentsView.tsx` 内卡片容器用 `rounded-lg`，与 `Card` 原语的 `rounded-2xl` 不一致。
3. **局部硬编码色板绕过语义 Token**：`system-message.tsx` 使用硬编码 `zinc-* / red-* / amber-*`；`PdfCitationScrubber.tsx` 使用硬编码 `amber-500/700`；`chat-typography.css` 维护独立 HEX 变量（如 `--chat-text-primary: #404040`），未与 `index.css` 的 `oklch` 变量体系完全收敛。
4. **未消费的字体依赖**：`frontend/package.json` 已安装 `@fontsource-variable/figtree`，但全站源码与 `index.html` 均未导入，`index.css` 实际使用系统无衬线字体栈。
5. **聊天页局部未复用基础原语**：`ChatView.tsx` 中点踩后的 Badcase 归因标签与已选胶囊使用原生 `<button>` 手拼类名，后续可收敛为 `Badge` / `Button` 变体。
