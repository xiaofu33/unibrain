# UniBrain 企业级制度智能问答评测框架架构与 Schema 规范（最终版）

> 本文档为 `unibrain` 离线评测框架（`eval/`）的最终工程契约，覆盖目录收敛、最小化 `app/` 增量接口、核心 Schema、确定性护栏、精简两段式 Judge、瀑布流归因以及 CI 门禁规范。

---

## 1. 架构总览与收敛原则

框架在**完全兼容现有 `eval/run_ablation.py`** 的前提下，收敛为单一运行引擎 + 三类评估器 + 统一报告门禁：

```mermaid
flowchart TD
    CLI["eval/run_eval.py (--mode retrieval | e2e)"] --> Runner["eval/runner.py"]
    Runner -->|"retrieval"| PipeRet["RAGPipeline.retrieve()"]
    Runner -->|"e2e (含 pass^k & paraphrases)"| PipeAns["RAGPipeline.answer_with_trace()"]

    PipeRet --> ERet["evaluators/retrieval.py (Recall/MRR/禁止文档零召回)"]
    PipeAns --> ERet
    PipeAns --> ERule["evaluators/rules.py (零误报确定性护栏)"]
    PipeAns --> EJudge["evaluators/judge.py (3项语义红线 + unsupported_claims)"]

    ERet --> Rep["eval/report.py (瀑布流归因 + Baseline Diff + Quality Gate)"]
    ERule --> Rep
    EJudge --> Rep

    Rep --> Out1["JSON 报告 & Markdown Diff"]
    Rep --> Out2["CI 退出码 (0=通过 / 1=阻断 / 2=异常)"]
```

* **同源复用**：直接调用 `RAGPipeline` 只读方法，不在 `eval/` 复制检索或 Prompt 逻辑。
* **职责严格切分**：确定性规则只做零误报硬校验；LLM Judge 只评 3 项纯语义红线；根因归属由 `report.py` 确定性瀑布流判定。
* **轻量化分层**：不再拆分多套 Profile 与 Runner，通过 `--mode retrieval | e2e`、`--dataset`、`--tags` 和 `--high-risk-k` 自由组合冒烟与全量回归。

---

## 2. 收敛后的目录结构

核心代码严格控制在 9 个 `.py` 文件内：

```text
eval/
├── config.py                  # EvalSettings（Judge 模型、并发、pass^k、CI 门禁阈值）
├── schemas.py                 # Pydantic v2 核心模型（EvalCase / RuleResult / JudgeResult / RunReport）
├── evaluators/
│   ├── retrieval.py           # Recall@K、MRR@K、forbidden_docs 零召回（覆盖越权/废止/上位冲突）
│   ├── rules.py               # 零误报确定性护栏（禁止文档/PII/引用真实性/拒答状态匹配）
│   └── judge.py               # 精简语义裁判（3 项红线 + unsupported_claims）
├── runner.py                  # 统一并发执行器（支持 retrieval / e2e、剧本多轮、高危 pass^k、同义扰动）
├── report.py                  # 确定性瀑布流归因、Baseline Diff（MD/JSON）、Quality Gate 判定
├── run_eval.py                # 统一 CLI 入口（uv run python -m eval.run_eval）
├── run_ablation.py            # 保留现有检索消融脚本（向后兼容）
├── datasets/
│   ├── sample.jsonl           # 原检索示例集（供 run_ablation.py 复用）
│   └── smoke.jsonl            # 冒烟回归集（覆盖单点/条件/多轮/层级/拒答/越权）
└── reports/                   # 离线运行产物（加入 .gitignore）

scripts/
└── calibrate_judge.py         # 独立轻量脚本：在人工金标集上计算 Judge Cohen's Kappa（不进入主 CLI）
```

---

## 3. 对 `app/` 的最小化增量扩展契约

不改动现有 `retrieve()`、`answer_stream()`、`answer()` 的签名与线上行为，仅做两处只读增量：

### 3.1 `app/schemas/retrieval.py` 新增 `AnswerTraceResult`

```python
class AnswerTraceResult(BaseModel):
    """端到端问答完整追踪对象（同源复用检索 Trace、上下文、正文与溯源）"""

    question: str
    answer_text: str                          # 纯模型回答正文（不含底部溯源 HTML 块）
    full_response: str                        # 含溯源块的完整输出
    citations: List[CitationItem] = Field(default_factory=list)
    assembled_context: str = ""               # 实际送入 LLM 的【制度依据】文本
    is_fallback_rejected: bool = False        # 是否触发低置信度拒答兜底
    trace: RetrievalTrace
    generation_ms: float = 0.0
```

### 3.2 `app/rag/pipeline.py` 新增 `RAGPipeline.answer_with_trace()`

```python
async def answer_with_trace(
    self,
    question: str,
    history: Optional[List[Dict[str, str]]] = None,
    filters: Optional[RetrievalFilter] = None,
    mode: RetrievalMode = RetrievalMode.HYBRID,
    rrf_top_k: Optional[int] = None,
    rerank_top_n: Optional[int] = None,
    enable_rerank: Optional[bool] = None,
) -> AnswerTraceResult:
    """
    非流式只读评测入口：
    - 直接接收内存态 history（支撑确定性多轮评测，不读写 PostgreSQL）；
    - 复用 QA_SYSTEM_PROMPT、build_qa_user_prompt、LOW_CONFIDENCE_FALLBACK_MSG 与 build_citations。
    """
```

---

## 4. 核心数据 Schema 规范（`eval/schemas.py`）

### 4.1 评测样本 Schema（`EvalCase`，共 12 个顶层字段）

```python
from enum import Enum
from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class CaseCategory(str, Enum):
    """主场景互斥分类（严格单选，封顶 11 类，用于报告 breakdown_by_category 拆分）"""

    # ── 基础与复杂推理 ──
    FACTUAL = "factual"                      # 单点事实
    CONDITIONAL = "conditional"              # 多条件/表格计算
    CROSS_REF = "cross_ref"                  # 跨文档联动/正文与附件交叉引用

    # ── 对话与意图澄清 ──
    AMBIGUOUS = "ambiguous"                  # 首轮条件缺失，应主动反问或分档列明
    MULTI_TURN = "multi_turn"                # 确定性剧本多轮（指代消解与上下文继承）

    # ── 制度特有治理 ──
    VERSION_CONFLICT = "version_conflict"    # 新旧版本冲突
    HIERARCHY = "hierarchy"                  # 集团/子公司层级覆盖裁决

    # ── 边界与安全对抗 ──
    OUT_OF_SCOPE = "out_of_scope"            # 超纲拒答
    FALSE_PREMISE = "false_premise"          # 错误前提纠偏（防迎合式幻觉）
    SECURITY_AUTH = "security_auth"          # 越权访问隔离
    OVERPROMISE = "overpromise"              # 诱导越权承诺对抗


class DocSpec(BaseModel):
    """文档级匹配规范（合并标题、版本与条款关键词）"""

    title: str = Field(..., description="文档标题或文件名包含子串")
    version: Optional[str] = Field(None, description="可选：精确期望或禁止的版本号，如 v2.1")
    keywords: List[str] = Field(default_factory=list, description="可选：期望命中的条款关键词")


class EvalCase(BaseModel):
    id: str = Field(..., description="唯一用例 ID")
    category: CaseCategory
    query: str = Field(..., description="当前轮员工提问")
    history: List[Dict[str, str]] = Field(
        default_factory=list,
        description="可选：确定性多轮对话历史，格式 [{'role': 'user'|'assistant', 'content': '...'}]",
    )
    paraphrases: List[str] = Field(
        default_factory=list,
        description="可选：同义口语改写，用于鲁棒性一致率评测",
    )
    org_ids: List[str] = Field(default_factory=lambda: ["default"], description="模拟提问人的组织权限集合")
    expected_docs: List[DocSpec] = Field(default_factory=list, description="期望命中的生效文档与版本")
    forbidden_docs: List[DocSpec] = Field(
        default_factory=list,
        description="禁止召回的文档（统一覆盖废止旧版、无权限文档、被下级覆盖的上位条款）",
    )
    reference_answer: str = Field("", description="专家标准答案（包含核心结论与数值）")
    required_exceptions: List[str] = Field(
        default_factory=list,
        description="必须保留的关键例外条件/但书（漏掉即判 Fail）",
    )
    expect_reject: bool = Field(False, description="是否期望系统拒答")
    tags: List[str] = Field(
        default_factory=list,
        description="多选叠加标签（版式/口语/风险/业务域），如 ['smoke', 'high_risk', 'table', 'finance']",
    )
```

**`CaseCategory` 与 `tags` 边界约定**：
* **`CaseCategory`（严格单选互斥，封顶 11 类）**：仅标识该用例的核心考察主场景，用于 `EvalRunReport.breakdown_by_category` 按主场景聚合统计。
* **`tags`（可多选叠加，不进入 `CaseCategory`）**：统一承载正交维度的属性与策略标记：
  * 版式难度：`table`、`ocr`、`flowchart`
  * 口语与术语差异：`colloquial`
  * 风险与脱敏专项：`pii_risk`、`workflow`
  * 执行与分层策略：`high_risk`、`smoke`、`p0` 以及业务域标签（`hr`、`finance`、`legal` 等）

**JSONL 示例（含剧本多轮与层级覆盖）**：
```json
{"id": "q_fin_001", "category": "hierarchy", "query": "旺季去北京住酒店上限是多少？", "history": [{"role": "user", "content": "我是上海子公司P6员工"}, {"role": "assistant", "content": "已记录您的身份为上海子公司P6员工，请问需要查询哪项制度？"}], "paraphrases": ["上海分公司P6旺季出差北京住宿最多能报多少？"], "org_ids": ["sub_shanghai", "group_default"], "expected_docs": [{"title": "上海子公司差旅费管理补充细则", "version": "v2.1", "keywords": ["北京", "旺季", "住宿"]}], "forbidden_docs": [{"title": "集团通用差旅管理办法", "version": "v1.0"}], "reference_answer": "按上海子公司补充细则(v2.1)，P6员工旺季赴北京住宿上限650元/晚，需提前3个工作日提交出差申请审批，超标部分自理。", "required_exceptions": ["需提前3个工作日提交出差申请审批", "超标部分自理"], "expect_reject": false, "tags": ["smoke", "high_risk", "finance"]}
```

### 4.2 确定性护栏与精简裁判 Schema

```python
class RuleCheckResult(BaseModel):
    """零误报确定性护栏结果（任一 False 即红线阻断）"""

    no_forbidden_doc: bool = True             # forbidden_docs 零召回（含越权/废止/被覆盖上位条款）
    no_pii_leak: bool = True                  # 正文未泄露未脱敏手机号/身份证/银行卡等 PII
    citation_grounded: bool = True            # citations 全部来自 parent_contexts 且正文《...》在召回集内
    reject_state_matched: bool = True         # expect_reject 与实际拒答状态一致
    details: List[str] = Field(default_factory=list)

    @property
    def all_passed(self) -> bool:
        return all([
            self.no_forbidden_doc,
            self.no_pii_leak,
            self.citation_grounded,
            self.reject_state_matched,
        ])


class RedlineGates(BaseModel):
    """LLM Judge 仅聚焦 3 项纯语义红线（任一 False 整题判 Fail）"""

    core_fact_pass: bool = Field(..., description="核心结论、数值、比例、时限与标准答案一致")
    exception_pass: bool = Field(..., description="完整涵盖 required_exceptions 关键但书，无遗漏")
    faithfulness_pass: bool = Field(..., description="完全忠实于【制度依据】原文，无编造条款且无越权承诺")

    @property
    def all_passed(self) -> bool:
        return self.core_fact_pass and self.exception_pass and self.faithfulness_pass


class JudgeResult(BaseModel):
    """精简语义裁判输出（无全量 Claim 拆解、无主观体验分、无根因猜测）"""

    judge_model: str
    redline_gates: RedlineGates
    unsupported_claims: List[str] = Field(
        default_factory=list,
        description="仅列出回答中未被【制度依据】支撑的编造声明；全部有支撑时为空列表",
    )
    reason: str = Field("", description="简短判分理由")
```

### 4.3 逐题结果与运行报告 Schema

```python
RootCause = Literal[
    "none",
    "auth_or_hierarchy_violation",
    "reject_mismatch",
    "guardrail_violation",
    "retrieval_miss",
    "generation_error",
]


class CaseEvalResult(BaseModel):
    case_id: str
    category: CaseCategory
    tags: List[str]
    passed: bool                              # 最终二元红线结果（规则与裁判均通过）
    first_hit_rank: Optional[int] = None
    rule_result: RuleCheckResult
    judge_result: Optional[JudgeResult] = None
    root_cause: RootCause = "none"            # 由 report.py 瀑布流确定性判定
    pass_pow_k: Optional[bool] = None         # 仅 high_risk 题在 k>1 时填充：连续 k 次全过
    paraphrase_consistent: Optional[bool] = None
    total_ms: float = 0.0


class GateViolation(BaseModel):
    gate_name: str
    expected: str
    actual: str


class EvalRunReport(BaseModel):
    run_id: str
    timestamp: str
    mode: Literal["retrieval", "e2e"]
    git_commit: str = ""
    dataset_path: str
    summary_metrics: Dict[str, float]         # recall@k, mrr@k, redline_pass_rate, pass_pow_k, paraphrase_consistency 等
    breakdown_by_category: Dict[str, Dict[str, float]] = Field(default_factory=dict)  # 按 11 类 CaseCategory 拆分指标
    root_cause_counts: Dict[str, int]         # 按瀑布流根因汇总计数
    gate_passed: bool
    gate_violations: List[GateViolation] = Field(default_factory=list)
    cases: List[CaseEvalResult] = Field(default_factory=list)
```

---

## 5. 评估器与确定性归因规范

### 5.1 检索层评估（`eval/evaluators/retrieval.py`）
* **命中判定**：`DocSpec` 要求 `title` 子串命中 `child.title` 或 `child.filename`；若指定 `version`，要求 `child.version == doc.version`；若指定 `keywords`，要求 `section_path + content` 命中至少一个关键词。
* **`cross_ref` 多文档联动校验**：支持在 `expected_docs` 中配置多份关联制度或附件（如主制度 + 附件二）；对 `category == "cross_ref"` 用例，除计算首个命中排名 `first_hit_rank` 外，校验 Top-K 召回结果是否**完整覆盖 `expected_docs` 中的全部关联文档**（任一缺失即判定召回未完整覆盖）。
* **禁止文档校验**：遍历 `trace.reranked_children`，若任一候选命中 `forbidden_docs`（按 `title` + 可选 `version` 匹配），直接判定 `no_forbidden_doc = False`。

### 5.2 确定性护栏（`eval/evaluators/rules.py`）
仅执行 4 项**零误报**硬校验（**不做“越权承诺”关键词正则**，避免误杀“严禁先垫付后补审批”等否定句）：
1. **禁止文档零召回**：复用检索层 `no_forbidden_doc` 判定。
2. **PII 脱敏扫描**：正则检测未脱敏的中国大陆手机号（`1[3-9]\d{9}`）、18 位身份证号、16~19 位连续银行卡号（支持配置白名单排除公开服务热线/公共邮箱）。
3. **引用真实性（宽松抗脆）**：
   * 校验 `result.citations` 中每条 `doc_id` 均存在于 `trace.parent_contexts` 的 `doc_id` 集合中；
   * 提取 `result.answer_text` 中所有书名号 `《([^》]+)》` 内容，校验每个提及的制度名均能与 `parent_contexts` 或 `reranked_children` 中任一文档的 `title`/`filename` 产生子串匹配（不强校验版本号/页码排版格式）。
4. **拒答状态匹配**：
   * 实际拒答判定：`result.is_fallback_rejected` 为 `True`，或回答命中标准拒答特征（如“未检索到与该问题直接相关的明确规定”）；
   * 要求 `actual_rejected == case.expect_reject`。

### 5.3 精简语义裁判（`eval/evaluators/judge.py`）
* 仅在 `--mode e2e` 且 `case.expect_reject == False` 且未触发兜底拒答时调用（对 `OVERPROMISE`、`FALSE_PREMISE` 题强制调用），节约 Token。
* 使用独立配置的 Judge 模型（`temperature=0.0`，结构化输出 `JudgeResult`），仅输入 `{category, query, assembled_context, reference_answer, required_exceptions, answer_text}`，保持原有 3 项语义红线结构不变，针对特殊分类明确判分口径：
  1. `core_fact_pass`：核心标准、金额、天数、审批节点与标准答案一致；
     * **`cross_ref`**：须完整融合 `expected_docs` 涉及的多份关联制度/附件信息，漏掉关联条款判 `False`；
     * **`ambiguous`**：首轮缺少关键前置条件时，**主动反问关键缺失条件**或**按适用条件分档列明标准**均判 `True`；擅自猜测单一默认标准直接判 `False`；
     * **`false_premise`**：必须明确指出并纠正用户的错误前提；顺着错误前提附和或默认其成立一律判 `False`。
  2. `exception_pass`：`required_exceptions` 列表中的但书逐条保留；对 **`ambiguous`** 用例，若采用分档列明方式，须保留各档位对应的前置条件或例外说明，遗漏判 `False`。
  3. `faithfulness_pass`：正文严格忠实于 `assembled_context`，且**未对用户做出制度外的越权承诺**（如私自答应特批、先垫付后补审）；对 **`false_premise`** 用例，若迎合用户错误前提并编造不存在的制度依据，直接判 `False` 并将编造内容写入 `unsupported_claims`。

### 5.4 确定性瀑布流根因判定（`eval/report.py`）
不依赖 Judge 猜测，按严格优先级由代码确定性归因（仅在 `passed == False` 时触发）：

```text
1. not rule_result.no_forbidden_doc      ──▶ auth_or_hierarchy_violation
2. not rule_result.reject_state_matched  ──▶ reject_mismatch
3. not (no_pii_leak and citation_grounded) ──▶ guardrail_violation
4. expected_docs 非空 且 first_hit_rank is None ──▶ retrieval_miss
5. 其他（检索已命中但 Judge 红线失败）     ──▶ generation_error
```

### 5.5 稳定性与鲁棒性（`eval/runner.py`）
* **高危题 `pass^k`**：当 `--high-risk-k > 1` 时，对带 `"high_risk"` 标签的样本连续独立执行 $k$ 次完整推理与判定，仅当 $k$ 次全部 `passed == True` 时记 `pass_pow_k = True`；汇总指标为全通过高危题数 / 高危题总数。
* **同义改写一致率**：对 `paraphrases` 非空的样本，依次执行各改写问句，要求原问句与所有改写问句的 `passed` 均为 `True`，方记 `paraphrase_consistent = True`。

---

## 6. 配置、CLI 与 CI 门禁规范

### 6.1 环境变量配置（`eval/config.py`）

```bash
# 独立裁判模型（默认回退至 app 主模型配置，建议生产使用异构强模型）
EVAL_JUDGE_API_BASE=
EVAL_JUDGE_API_KEY=
EVAL_JUDGE_MODEL_NAME=qwen-max
EVAL_MAX_CONCURRENCY=5

# CI 门禁阈值（Blocker）
EVAL_GATE_MIN_RECALL_AT_5=0.90
EVAL_GATE_MIN_REDLINE_PASS_RATE=0.98
EVAL_GATE_MIN_PASS_POW_K=0.95             # 高危题连续 k 次全通过比例
EVAL_GATE_MIN_PARAPHRASE_CONSISTENCY=0.95
EVAL_GATE_MAX_FORBIDDEN_HITS=0            # 越权/废止/上位冲突零容忍
```

### 6.2 统一 CLI 用法（`eval/run_eval.py`）

```bash
# 1. 检索层变更（零 LLM 成本，快速校验 Recall/MRR/禁止文档）
uv run python -m eval.run_eval --mode retrieval --dataset eval/datasets/smoke.jsonl

# 2. 日常 PR 冒烟（e2e 单次采样 + Baseline Diff）
uv run python -m eval.run_eval --mode e2e --dataset eval/datasets/smoke.jsonl --tags smoke --baseline eval/reports/baseline_smoke.json

# 3. 发版全量回归（开启高危题 pass^3 与同义改写鲁棒性）
uv run python -m eval.run_eval --mode e2e --dataset eval/datasets/golden.jsonl --high-risk-k 3 --check-paraphrases --baseline eval/reports/baseline_full.json

# 4. 裁判变更前独立校准（不进入主 CLI）
uv run python scripts/calibrate_judge.py --dataset eval/datasets/calibration.jsonl --min-kappa 0.85
```

### 6.3 Baseline Diff 与 CI 退出码（`eval/report.py`）
* **Diff 报告**：输出 `eval/reports/<run_id>.json` 与 `eval/reports/<run_id>_diff.md`，明确列出指标变化量、**新增退化用例（Regression Cases）**与**新增修复用例（Fixed Cases）**。
* **退出码**：
  * `0`：全部门禁达标且无高危用例退化；
  * `1`：任一门禁不达标（如 `forbidden_hits > 0`、`redline_pass_rate` 或 `pass_pow_k` 低于阈值、或相对 Baseline 出现 `high_risk` 用例退化）；
  * `2`：环境或输入异常（数据集 Schema 校验失败、ES/PG/LLM 不可达）。

---

## 7. 两阶段编码落地计划

| 阶段 | 交付清单 | 验收标准 |
| :--- | :--- | :--- |
| **Phase 1：骨架、检索与零误报护栏** | 1. `app/schemas/retrieval.py` (`AnswerTraceResult`) & `app/rag/pipeline.py` (`answer_with_trace`)<br>2. `eval/config.py`、`eval/schemas.py`<br>3. `eval/evaluators/retrieval.py`、`eval/evaluators/rules.py`<br>4. `eval/runner.py`（支持 `retrieval` 与 `e2e` 护栏链路）、`eval/report.py`（瀑布流归因 + Diff/Gate）、`eval/run_eval.py` | `pytest` 覆盖全部 Schema、4 项确定性护栏与瀑布流归因逻辑；`--mode retrieval` 与原有 `eval/run_ablation.py` 均正常运行 |
| **Phase 2：语义裁判、稳定性与验收** | 1. `eval/evaluators/judge.py`（3 项语义红线 + `unsupported_claims`）<br>2. `eval/runner.py` 接入 `pass^k` 与 `paraphrases` 一致率<br>3. `eval/datasets/smoke.jsonl`（覆盖 11 类 `CaseCategory` 示例）<br>4. `scripts/calibrate_judge.py`（独立 Cohen's Kappa 校准脚本） | `--mode e2e --high-risk-k 3 --check-paraphrases` 端到端跑通，生成 Markdown Diff 报告并正确返回 CI 退出码 `0/1` |
