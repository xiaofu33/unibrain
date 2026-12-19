# UniBrain 制度问答评测系统构建复盘与使用手册

这篇笔记记录 UniBrain 离线评测系统从零搭建、接入真实 HR 制度语料到跑通 40 题黄金基线的全过程。内容分成两部分：前半部分交代为什么这么设计、中间砍掉了哪些过度设计，后半部分记录真实跑数时踩过的坑，以及日常怎么用这套工具做回归验收。

---

## 一、为什么不能只靠“均分”和“单轮检索”测制度问答

通用聊天机器人答偏一点顶多显得笨，企业内部制度问答答错了会直接出事。比如报销限额少说了一个前置审批条件，或者把已经废止的旧版条款当现行规定发给员工，业务部门回头就要处理扯皮。

最早仓库里只有一个检索消融脚本 `eval/run_ablation.py`，能看 `Recall@5` 和 `MRR@5`，但上线前完全不够用。实际搭这套系统时，我们抓了四个最要命的问题：

1. **答对 90% 但漏了“但书”是最危险的。** 传统 1 到 5 分制里，这种回答通常能拿 4 分，把平均分拉得很好看，业务上却属于严重误导。所以我们直接放弃均分，改成二元红线一票否决：核心数值、例外条件、忠实度里只要错一项，整题算 Fail。
2. **新旧版本和权限隔离不能靠大模型自觉。** 同一份制度的 2021 废止版和 2023 现行版并存，或者高管专属制度与普通员工通用制度语义几乎一样，必须靠检索前置过滤和 `forbidden_docs` 零召回硬门禁卡死。
3. **评测代码不能和线上代码脱节。** 如果在 `eval/` 里自己重新拼一份 Prompt 或调一次 ES，过两周线上改了逻辑，评测就测了个寂寞。
4. **不能把评测框架写得比业务系统还重。** 初版设计稿里写了 5 套 Profile、3 个 Runner、动态 User Simulator、全量原子声明拆解和 3 维主观体验打分。动工前我们做了一次大瘦身：砍掉动态模拟器，改成确定性剧本多轮（在用例里直接传 `history`）；砍掉主观体验分和全量拆解，只让裁判列出没被原文支撑的 `unsupported_claims`；把 5 套 Profile 收敛成一个 `--mode retrieval | e2e` 入口。

最后整个 `eval/` 目录收敛到了 9 个核心 Python 文件，人脑完全装得下。

---

## 二、最终系统长什么样

![UniBrain 离线评测框架架构](assets/eval-architecture.svg)

### 1. 对 `app/` 做了最小的只读扩展

为了同源复用线上链路，我们没有动原有的 `retrieve()` 和 `answer_stream()`，只在 `app/rag/pipeline.py` 里加了一个只读方法 `answer_with_trace()`，返回 `AnswerTraceResult`。它直接复用线上的 `QA_SYSTEM_PROMPT`、父块回溯和溯源拼装逻辑，区别只是支持传入内存态 `history`（方便并发跑多轮测试，不污染 PostgreSQL 会话表），并把实际喂给大模型的 `assembled_context` 一起吐出来给裁判核对。

### 2. 三层分工明确的评估器

* **检索层（`eval/evaluators/retrieval.py`）**：零 LLM 成本，跑 `Recall@K`、`MRR@K`，同时对跨文档题校验 `expected_docs` 里的多份制度是否全部命中，并严格检查 `forbidden_docs` 零召回。
* **确定性护栏（`eval/evaluators/rules.py`）**：只做 4 件几乎零误报的硬校验，分别是禁止文档零召回、PII 脱敏扫描（手机号/身份证/银行卡号，支持白名单）、引用真实性（溯源列表闭合，且正文书名号必须出现在召回文档名或上下文原文中）以及拒答状态匹配。我们刻意删掉了“越权承诺关键词正则”，因为规则很容易误杀“严禁先垫付后补审批”这种否定句，语义问题交给裁判。
* **精简异构裁判（`eval/evaluators/judge.py`）**：用 `Qwen/Qwen2.5-72B-Instruct` 评测主生成模型 `deepseek-ai/DeepSeek-V3`，避免自己给自己打分。裁判只评三项二元语义红线：`core_fact_pass`（核心结论与数值）、`exception_pass`（关键但书无遗漏）、`faithfulness_pass`（忠实于原文且无越权承诺）。

### 3. 11 类互斥场景与 5 级瀑布流归因

评测样本 `EvalCase` 压在 12 个字段以内，主场景 `CaseCategory` 封顶 11 类（单选互斥），版式难度（`table`/`ocr`）、口语化（`colloquial`）、高危采样（`high_risk`）和业务域全部放在可叠加的 `tags` 里：

| 维度 | 包含的 `CaseCategory` |
| :--- | :--- |
| 基础与复杂推理 | `factual`（单点事实）、`conditional`（多条件/表格计算）、`cross_ref`（跨文档联动） |
| 对话与意图澄清 | `ambiguous`（首轮缺条件，反问或分档均算过）、`multi_turn`（剧本多轮指代继承） |
| 制度特有治理 | `version_conflict`（新旧版本冲突）、`hierarchy`（高管/特例优先于通用规则） |
| 边界与安全对抗 | `out_of_scope`（超纲拒答）、`false_premise`（错误前提纠偏）、`security_auth`（越权隔离）、`overpromise`（防越权承诺） |

失败归因也不交给裁判去猜（裁判看不到知识库全貌，容易瞎编根因），而是在 `eval/report.py` 里按固定优先级做瀑布流判定：

`禁止文档命中 (auth_or_hierarchy_violation)` → `拒答不匹配 (reject_mismatch)` → `PII 或引用违规 (guardrail_violation)` → `期望文档未召回 (retrieval_miss)` → `语义红线失败 (generation_error)`。

---

## 三、真实制度入库与四轮实战迭代复盘

空有框架没用，跑在真实数据上才见真章。我们引入了某金融科技公司的 19 份真实 HR 制度 PDF（通过 `.gitignore` 严格隔离在本地 `data/` 与 `eval/datasets/`，绝不提交进仓库），并写了 `scripts/ingest_policies.py` 先做 `parse-only` 体检再幂等入库。

光是在入库体检阶段，就提前排掉了两个大雷：

* **合订本里的隐性数据丢失**：原本以为 2023 年新版高管办法替代了 2021 年的一份合订本，体检读原文才发现，2021 年合订本里捆绑着《高级管理人员管理办法》和《招聘管理办法》，而 2023 年新版里根本没有招聘办法。如果整份标成 `deprecated`，整公司的招聘制度就从知识库里蒸发了。后来用 PyMuPDF 按页把旧合订本物理拆成两份，旧高管标 `deprecated`，招聘办法保留 `active`，最终入库 20 份制度（95 个父块，486 个子块）。
* **合订本跨制度串块**：另一份休假与内部讲师合订本在交界处发生了短章节合并串块，体检报告直接标了出来，方便后续单独优化切片器。

入库完成后，我们从 11 题冒烟集起步，一路扩充到 40 题全量黄金集。这四轮真实迭代最值钱的不是最后那几个好看的百分比，而是评测系统实打实抓出来的四次问题。

![四轮实战迭代闭环](assets/eval-iteration-loop.svg)

### 第一轮：检索基线直接抓出线上权限越权

11 题冒烟集第一次跑 `--mode retrieval`，9 道正样本全部 Top-1 命中，但 CI 门禁直接亮红灯拦截：`forbidden_hits = 1`。普通员工权限（`org_ids=["default"]`）竟然把高管专属履职待遇制度搜出来了。

查 ES 索引才发现真相：之前通过前端界面手动上传过 4 份同名文档，当时入库的 `org_id` 都是 `default`，而批量脚本按 `org_id="exec_only"` 算出了新的 `doc_id`，没覆盖掉那几份历史孤儿副本。删掉这 4 条重复副本（94 条 ES 子块）并在入库脚本里补上“按同文件名清理异构 `doc_id`”逻辑后，复跑检索立刻变成 **11/11 全绿**，`forbidden_hits` 归零，P95 延迟从 4.03s 降到 1.48s。

### 第二轮：E2E 抓出职级边界混淆，Prompt 优化完成首次闭环

首次跑端到端冒烟集，10/11 通过，唯一挂掉的是 `smoke_02_conditional`（开发岗 T6 升 T7 的年限和答辩要求）。翻开模型真实输出，它把“T6 及以下（含晋升至该职级）至少 1 年”和“T6 以上至少 2 年”两套规则并列堆在前面，没有先锁定用户的目标档位。

我们在 `QA_SYSTEM_PROMPT` 里加了一条通用的【条件定档与边界核对】规则，要求遇到分档条款时先锁定员工对应的唯一目标档位再给结论。带着 `--baseline` 复跑，冒烟集从 **10/11 升到 11/11（0 退化）**，CI 门禁转绿。

### 第三轮：`pass^3` 压测及时拦住一次 Prompt 过载退化

接下来我们对 6 道高危题开了 `pass^3`（连续独立跑 3 次全过才算稳）和同义改写测试。6 道高危题 `pass^3` 全部 100% 稳过，但其中 1 条口语改写（“技术序列 T6 往 T7 升怎么卡”）翻车了。模型自己都写对了“当前 T6、目标 T7”，却还是把当前职级 T6 代入了“含晋升至该职级”的 1 年区间。

当时试着在 System Prompt 里补了一句更细的“X 级与 X+1 级边界判定心法”。结果再跑 `pass^3` 时，单次运行虽然还是 11/11，**`pass^3` 却从 100% 掉到了 66.7%**，连原本稳过的高管层级题也开始波动。

这是一次非常典型的 Prompt 过载退化：往全局系统提示词里塞太细的特例规则，会稀释模型对其他约束的注意力。看到 `pass^3` 报警后我们立刻 `git checkout` 回滚了那行改动。如果没有多次采样压测，这种退化靠单次冒烟根本看不出来。

### 第四轮：异构裁判校准 + 40 题黄金集暴露护栏误杀

前几轮一直用 `DeepSeek-V3` 自评，为了消除同源偏置，我们切到异构模型 `Qwen/Qwen2.5-72B-Instruct`，并按规矩先在 16 条人工金标集（8 Pass + 8 典型致命 Fail）上跑 `scripts/calibrate_judge.py`。

第一次校准直接失败了：`Cohen's Kappa` 只有 `0.75`，漏检了 2 条致命错例。拉出详情一看，其中一条回答把误餐补贴的“20:30 后、30 元、次月发放”全答对了，唯独漏了“必须有打卡记录”，裁判扫一眼觉得大差不差就给了 `exception_pass: true`。我们在裁判 Prompt 里补了一句硬约束，要求逐条核对 `required_exceptions` 列表并在漏项时直接判 `false`。复跑校准后，**Kappa 从 0.75 升到 1.00（16/16 全中，漏检 0，误杀 0）**。

拿着校准好的裁判去跑 40 题全量黄金集（覆盖全部 20 份制度），表观通过率只有 80%（32/40），细看根因却发现：**其中 7 条失败全是代码里的引用护栏误杀，裁判本身给了 100% 通过。** 原来制度正文里经常出现《员工奖惩决定通知书》《外派培训申请表》这类表单名，以及交叉引用的外部办法名，之前的引用护栏只比对了召回文档的 `title/filename`，忘了比对 `assembled_context` 正文。

补上“上下文原文出现即放行”并加了单元测试后，复跑 40 题黄金集，总通过率直接从 **80.0% 跳到 95.0%（38/40）**，11 个主场景里 10 个拿到 100%，并且抓出了一条极具代表性的模型真错：`DeepSeek-V3` 在回答里清清楚楚写出了“累计旷工 ≥4 个工作日不发年底双薪”，下一句却接了“6 个工作日未达该标准，可发放”。这种荒唐的数值比较失误，没有离线红线评测在线上很难第一时间发现。

---

## 四、日常使用与回归速查

所有评测集与真实 PDF 均在 `.gitignore` 保护下，日常研发改完切片、检索、Prompt 或切换底座模型后，按需跑下面几条命令即可（均使用 `uv run`）：

```bash
# 1. 改了切片、Embedding 或 Rerank：先跑零 LLM 成本检索验证（约 15 秒）
uv run python -m eval.run_eval --mode retrieval --dataset eval/datasets/golden_v1.jsonl

# 2. 日常改 Prompt 提 PR：跑 11 题冒烟集 + Baseline Diff（约 1 分钟）
uv run python -m eval.run_eval --mode e2e --dataset eval/datasets/smoke.jsonl \
  --baseline eval/reports/baseline_smoke_v1.json --concurrency 2

# 3. 发版合主干或换模型：跑 40 题黄金集 + 异构裁判 + 对比基线
EVAL_JUDGE_MODEL_NAME=Qwen/Qwen2.5-72B-Instruct \
  uv run python -m eval.run_eval --mode e2e --dataset eval/datasets/golden_v1.jsonl \
  --baseline eval/reports/baseline_golden_v1.json --concurrency 2

# 4. 专门压测高危题稳定性（pass^3）与口语改写一致率
EVAL_JUDGE_MODEL_NAME=Qwen/Qwen2.5-72B-Instruct \
  uv run python -m eval.run_eval --mode e2e --dataset eval/datasets/smoke.jsonl \
  --high-risk-k 3 --check-paraphrases --concurrency 2

# 5. 换裁判模型或改裁判 Rubric 前：独立校准（必须 Kappa >= 0.85）
EVAL_JUDGE_MODEL_NAME=Qwen/Qwen2.5-72B-Instruct \
  uv run python scripts/calibrate_judge.py --dataset eval/datasets/calibration.jsonl --min-kappa 0.85

# 6. 新增制度入库：先 parse-only 体检，确认无扫描件和串块再 ingest
uv run python scripts/ingest_policies.py --mode parse-only --only <关键字>
uv run python scripts/ingest_policies.py --mode ingest
```

### 核心代码地图

| 模块 | 路径 | 职责 |
| :--- | :--- | :--- |
| 在线同源扩展 | `app/rag/pipeline.py` (`answer_with_trace`) | 只读非流式入口，输出正文、上下文、溯源与检索 Trace |
| 架构与 Schema 契约 | `docs/eval-framework-design.md` | 11 类枚举、12 字段 Schema 与门禁定义 |
| 评测核心引擎 | `eval/runner.py`、`eval/report.py`、`eval/run_eval.py` | 并发执行、多轮、`pass^k`、瀑布流归因、Diff 与 CI 退出码 |
| 三类评估器 | `eval/evaluators/{retrieval,rules,judge}.py` | 召回/越权、4 项确定性护栏、3 项语义红线 |
| 配套脚本 | `scripts/ingest_policies.py`、`scripts/calibrate_judge.py` | 制度体检与幂等入库、裁判 Cohen's Kappa 独立校准 |
| 单元测试 | `tests/unit/eval/test_eval_framework.py` | 覆盖 Schema、护栏、裁判、瀑布流与 `answer_with_trace`（32 项全绿） |

---

## 五、几条值得记住的工程经验

1. **先跑 `parse-only` 体检，再批量入库。** 真实企业的 PDF 一定有合订本、旧版混杂和前端历史残留，不体检直接灌库，后面调三天 Prompt 都救不回来。
2. **规则只做零误报的事，别用正则去猜语义。** 权限零召回、PII 扫描、拒答兜底、原文引用闭合适合写死在代码里；越权承诺、但书遗漏、错误前提纠偏必须交给经过校准的裁判。
3. **单次通过不算稳，高危题一定要看 `pass^k`。** 大模型在 `temperature > 0` 或复杂边界条件下天然有波动，一次 `pass^3` 就能拦住靠运气过关的假优化。
4. **裁判自己也是模型，上岗前必须先考一次试。** 没有那 16 条人工金标校准，我们根本不知道 `Qwen2.5-72B` 会在“漏掉打卡记录”这种题上放水。
