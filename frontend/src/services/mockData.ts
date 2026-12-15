import type { ChatMessage, ConversationItem, DocumentInfo } from "@/types/api"

const now = Date.now()
const hoursAgo = (h: number) => new Date(now - h * 3600 * 1000).toISOString()
const daysAgo = (d: number) => new Date(now - d * 24 * 3600 * 1000).toISOString()

/** 伪造的历史会话列表（覆盖「今天」「最近 7 天」「更早」三个分组） */
export const MOCK_CONVERSATIONS: ConversationItem[] = [
  {
    id: "demo-conv-1",
    title: "工作满5年年假天数与跨年结转规定",
    created_at: hoursAgo(1),
  },
  {
    id: "demo-conv-2",
    title: "WiFi 考勤打卡连不上怎么处理？",
    created_at: hoursAgo(4),
  },
  {
    id: "demo-conv-3",
    title: "2024版员工职级晋升需要什么绩效要求",
    created_at: daysAgo(2),
  },
  {
    id: "demo-conv-4",
    title: "新员工试用期时长与转正述职流程",
    created_at: daysAgo(5),
  },
  {
    id: "demo-conv-5",
    title: "年度绩效等级划分与考核周期说明",
    created_at: daysAgo(12),
  },
]

/** 伪造的多轮对话消息（引用项目 static/uploads 中真实存在的 PDF 文件名） */
export const MOCK_MESSAGES: Record<string, ChatMessage[]> = {
  "demo-conv-1": [
    {
      id: "m1-1",
      sender: "user",
      content: "工作满 5 年的话，公司年假有多少天？如果今年没休完能结转到明年吗？",
      created_at: hoursAgo(1),
    },
    {
      id: "m1-2",
      sender: "ai",
      content: `根据公司现行《休假管理办法》，累计工作满 **5 年**（属于“满 1 年不满 10 年”档位）可享受 **5 天**带薪年休假：

| 累计工作年限 | 年度带薪年休假天数 |
| :--- | :--- |
| 满 1 年不满 10 年 | 5 天 |
| 满 10 年不满 20 年 | 10 天 |
| 满 20 年及以上 | 15 天 |

### 关于跨年结转
- 年休假在 1 个年度内可以集中安排，也可以分段安排，**原则上不跨年度安排**。
- 确因工作需要无法在当年安排的，经直属部门负责人审批备案后，可按规定顺延至次年指定期限内休完。

[来源: 6&7.关于印发《招商局金融科技有限公司休假管理办法》和《招商局金融科技有限公司内部（兼职）讲师管理办法》的通知-招商金科字﹝2020﹞18号.pdf]`,
      created_at: hoursAgo(1),
    },
    {
      id: "m1-3",
      sender: "user",
      content: "请年假需要提前几天在系统里提申请？",
      created_at: hoursAgo(0.9),
    },
    {
      id: "m1-4",
      sender: "ai",
      content: `请年休假需提前通过 OA / 考勤系统提交审批：
1. **3 天及以内**：建议至少提前 **1 个工作日**提交，由直属上级审批。
2. **连续超过 3 天**：建议至少提前 **3 个工作日**提交，以便部门协调工作交接。

> 温馨提示：如遇紧急情况未能提前申请，需先口头报备直属上级，并在返岗后 2 个工作日内补齐审批流程。

[来源: 6&7.关于印发《招商局金融科技有限公司休假管理办法》和《招商局金融科技有限公司内部（兼职）讲师管理办法》的通知-招商金科字﹝2020﹞18号.pdf] [来源: 新员工入职指引手册2025.pdf]`,
      created_at: hoursAgo(0.9),
    },
  ],
  "demo-conv-2": [
    {
      id: "m2-1",
      sender: "user",
      content: "公司 WiFi 打卡具体怎么操作？如果手机连不上办公 WiFi 怎么补卡？",
      created_at: hoursAgo(4),
    },
    {
      id: "m2-2",
      sender: "ai",
      content: `### WiFi 打卡操作步骤
1. 进入办公区后，连接公司指定的办公无线网络。
2. 打开企业微信 / 移动办公工作台，进入 **「考勤打卡」**。
3. 页面识别到办公区 WiFi 节点后，点击 **「上班/下班打卡」** 即可完成签入。

### 异常处理与补卡方式
- 若因终端适配或临时网络波动导致无法识别 WiFi，可切换至 **GPS 定位打卡**（需开启手机定位权限）。
- 如已产生漏打卡记录，请在考勤系统提交 **「补卡申请」** 并说明原因，由直属领导审批通过后生效。

[来源: 关于考勤优化事宜-WiFi打卡指引.pdf]`,
      created_at: hoursAgo(4),
    },
  ],
  "demo-conv-3": [
    {
      id: "m3-1",
      sender: "user",
      content: "2024版员工职级体系里，晋升需要满足哪些核心条件？",
      created_at: daysAgo(2),
    },
    {
      id: "m3-2",
      sender: "ai",
      content: `根据《员工职级体系管理办法（2024版）》，员工晋升主要围绕 **任职年限、绩效表现、能力评审** 三个维度综合评定：

| 评估维度 | 基本要求 |
| :--- | :--- |
| 通道划分 | 分为专业序列（P）与管理序列（M），支持双通道发展 |
| 任职年限 | 需满足当前职级最低在岗年限要求 |
| 绩效门槛 | 近两次年度绩效结果需达到规定等级及以上，且无违纪记录 |
| 评审机制 | 每年集中组织一次职级评定，通过答辩与评审委员会终审 |

[来源: 14.关于印发《招商金科员工职级体系管理办法（2024版）》的通知-招商金科字﹝2024﹞21 号.pdf]`,
      created_at: daysAgo(2),
    },
  ],
  "demo-conv-4": [
    {
      id: "m4-1",
      sender: "user",
      content: "新员工试用期一般多久？转正需要准备哪些材料？",
      created_at: daysAgo(5),
    },
    {
      id: "m4-2",
      sender: "ai",
      content: `根据《新员工入职指引手册 2025》：
- **试用期时长**：通常为 **3 至 6 个月**（以劳动合同约定为准）。
- **转正流程**：
  1. 试用期满前约 **15 个工作日**，系统触发转正提醒。
  2. 新员工整理 **《试用期工作总结 / 转正述职报告》**。
  3. 由导师与直属上级组织转正评审，通过后流转 HR 完成转正定薪手续。

[来源: 新员工入职指引手册2025.pdf]`,
      created_at: daysAgo(5),
    },
  ],
  "demo-conv-5": [
    {
      id: "m5-1",
      sender: "user",
      content: "公司年度绩效考核等级怎么划分的？",
      created_at: daysAgo(12),
    },
    {
      id: "m5-2",
      sender: "ai",
      content: `公司绩效管理遵循目标设定、过程辅导、期末评估与结果应用闭环：
- 考核周期涵盖 **年度绩效** 与阶段性目标回顾。
- 绩效结果直接应用于 **年度奖金分配、薪酬调整、职级晋升及人才盘点**。

[来源: 5.关于印发《招商局金融科技有限公司绩效管理规定》的通知-招商金科字﹝2020﹞13号.pdf]`,
      created_at: daysAgo(12),
    },
  ],
}

/** 后端未启动时的演示制度库列表 */
export const MOCK_DOCUMENTS: DocumentInfo[] = [
  {
    doc_id: "demo-doc-1",
    org_id: "default",
    title: "休假管理办法与内部讲师管理办法",
    filename:
      "6&7.关于印发《招商局金融科技有限公司休假管理办法》和《招商局金融科技有限公司内部（兼职）讲师管理办法》的通知-招商金科字﹝2020﹞18号.pdf",
    version: "2020",
    effective_date: "2020-05-01",
    status: "active",
    summary: "涵盖年休假天数标准、事假病假审批流程及内部兼职讲师激励规定",
    keywords: ["年休假", "请假", "讲师"],
    parent_count: 14,
    child_count: 68,
  },
  {
    doc_id: "demo-doc-2",
    org_id: "default",
    title: "关于考勤优化事宜-WiFi打卡指引",
    filename: "关于考勤优化事宜-WiFi打卡指引.pdf",
    version: "v1",
    effective_date: "2023-09-01",
    status: "active",
    summary: "说明办公区 WiFi 考勤打卡配置步骤、常见异常排查及补卡说明",
    keywords: ["WiFi", "考勤", "打卡"],
    parent_count: 5,
    child_count: 21,
  },
  {
    doc_id: "demo-doc-3",
    org_id: "default",
    title: "员工职级体系管理办法（2024版）",
    filename:
      "14.关于印发《招商金科员工职级体系管理办法（2024版）》的通知-招商金科字﹝2024﹞21 号.pdf",
    version: "2024",
    effective_date: "2024-06-01",
    status: "active",
    summary: "明确专业与管理双通道职级定义、任职年限及年度晋升评审机制",
    keywords: ["职级", "晋升", "评审"],
    parent_count: 22,
    child_count: 96,
  },
  {
    doc_id: "demo-doc-4",
    org_id: "default",
    title: "新员工入职指引手册2025",
    filename: "新员工入职指引手册2025.pdf",
    version: "2025",
    effective_date: "2025-01-01",
    status: "active",
    summary: "覆盖入职报到、办公环境、IT账号、试用期与转正全流程指引",
    keywords: ["入职", "试用期", "转正"],
    parent_count: 31,
    child_count: 124,
  },
]
