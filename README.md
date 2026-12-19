# Unibrain 🧠 — 企业制度 RAG 问答与热更新平台

[![Last Commit](https://img.shields.io/github/last-commit/xiaofu33/unibrain?style=flat-square)](https://github.com/xiaofu33/unibrain)
[![Python 3.13+](https://img.shields.io/badge/python-3.13+-3776AB?style=flat-square&logo=python&logoColor=white)](pyproject.toml)
[![uv](https://img.shields.io/badge/uv-managed-DE5FE9?style=flat-square&logo=uv&logoColor=white)](pyproject.toml)
[![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688?style=flat-square&logo=fastapi&logoColor=white)](app/main.py)
[![React](https://img.shields.io/badge/React-frontend-61DAFB?style=flat-square&logo=react&logoColor=black)](frontend/package.json)

Unibrain 是面向企业制度管理场景的 RAG 智能问答服务与 Web 工作台。它结合 MinerU + VLM 文档解析、父子切片、Elasticsearch 混合检索（HNSW + BM25 + RRF）与精排生成带页码溯源的流式回答，并通过 RocketMQ 5.x 实现制度文档的异步影子入库、蓝绿切换与秒级回滚。

```bash
curl -N -X POST http://localhost:8009/api/v1/chat \
  -H "Content-Type: application/json" \
  -d '{"question": "员工年假天数如何计算？", "org_ids": ["default"]}'
```

## 安装与部署

### Docker Compose（推荐）

一键启动 PostgreSQL 16、Elasticsearch 8、RocketMQ 5.x（NameServer + Broker/Proxy + FIFO 初始化）、FastAPI 服务与异步入库 Worker：

```bash
cp .env.example .env
# 在 .env 中填入 LLM_API_KEY（及可选的 EMBEDDING / RERANK / MINERU 凭据）
docker compose up -d --build
```

### 本地源码安装

需要 Python 3.13+、[`uv`](https://github.com/astral-sh/uv)、Node.js 与 `pnpm`（用于前端工作台）。

```bash
# 1. 仅拉起基础中间件（PostgreSQL / Elasticsearch / RocketMQ）
docker compose up -d db es rmqnamesrv rmqbroker rmq-init

# 2. 安装 Python 依赖并准备环境变量
uv sync
cp .env.example .env

# 3. 构建前端静态资源（可选，未构建时自动回退 static/index.html）
pnpm --dir frontend install
pnpm --dir frontend run build
```

## 快速开始

服务监听 `8009` 端口，打开 [http://localhost:8009](http://localhost:8009) 进入 React 工作台，或访问 [http://localhost:8009/docs](http://localhost:8009/docs) 查看交互式 OpenAPI 文档。

```bash
# 1. 检查服务健康状态
curl http://localhost:8009/health

# 2. 异步发布一份制度 PDF（投递 RocketMQ 顺序队列，由 Worker 完成解析入库）
curl -X POST http://localhost:8009/api/v1/documents/publish \
  -F "file=@static/uploads/新员工入职指引手册2025.pdf" \
  -F "org_id=default" \
  -F "version=v1"

# 3. 查询异步入库任务进度（待 status 变为 completed）
curl http://localhost:8009/api/v1/documents/tasks

# 4. 发起 SSE 流式制度问答
curl -N -X POST http://localhost:8009/api/v1/chat \
  -H "Content-Type: application/json" \
  -d '{"question": "新员工入职需要准备哪些材料？", "org_ids": ["default"]}'
```

## 架构与核心链路

```text
PDF / Markdown ──► RocketMQ 5.x (FIFO) ──► Ingestion Worker
                                              ├─ MinerU 解析（未配置时自动降级 PyMuPDF）
                                              ├─ 清洗 + VLM 图表/表格增强 + 元数据提取
                                              └─ 父子切片 ──► PG（父块/版本/任务）+ ES（子块 HNSW+BM25）

用户提问 ──► 多轮 Query 改写 ──► ES 混合检索（Dense + BM25 + RRF + 权限/版本前置过滤）
                                              ├─ Reranker 精排（bge-reranker-v2-m3）
                                              ├─ PG 父块与相邻父块回溯 + 上下文压缩
                                              └─ LLM SSE 流式生成（带章节与页码引用溯源）
```

- **版本热更新**：同一制度组（`doc_group_id`）的消息按顺序消费，新版本先影子入库，就绪后再执行原子蓝绿切换；支持指定历史版本回滚与制度废止，全程不中断在线检索。
- **权限与版本隔离**：问答与文档查询均支持 `org_ids`、`doc_ids`、`version` 前置过滤，在 ES 检索阶段完成隔离，避免跨单位信息泄露。
- **多模态与降级兜底**：默认调用 MinerU 解析复杂版面并用 VLM 描述复杂表格/流程图；未配置 `MINERU_API_URL` 时自动回退至本地 PyMuPDF 解析。

## API 概览

所有业务接口挂载在 `/api/v1` 前缀下，完整请求/响应模型见 [app/schemas/api.py](app/schemas/api.py) 与 Swagger UI（`/docs`）。

| 方法与路径 | 说明 |
| --- | --- |
| `POST /api/v1/chat` | SSE 流式制度问答，支持 `session_id`、`org_ids`、`doc_ids`、`version` |
| `POST /api/v1/documents/publish` | 异步发布制度文档或新版本（别名 `/documents/upload`，返回 `202` 与 `task_id`） |
| `GET /api/v1/documents` | 查询制度文档列表、状态与版本计数 |
| `GET /api/v1/documents/groups/{doc_group_id}/versions` | 查询制度组完整版本链 |
| `POST /api/v1/documents/{doc_id}/rollback` | 异步将制度组回滚至指定历史版本 |
| `POST /api/v1/documents/{doc_id}/deprecate` | 异步废止指定制度版本 |
| `GET /api/v1/documents/tasks` | 查询异步入库任务列表（单条查询：`GET /api/v1/documents/tasks/{task_id}`） |
| `GET /api/v1/conversations` | 会话列表与管理（创建 `POST`、重命名 `PATCH`、删除 `DELETE`、消息 `GET .../messages`） |

## 配置说明

配置由 [app/core/config.py](app/core/config.py) 基于 Pydantic Settings 加载，完整模板见 [.env.example](.env.example)。子模型凭据留空时自动回退到 `LLM_API_BASE` / `LLM_API_KEY`。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `LLM_API_BASE` / `LLM_API_KEY` | DashScope 兼容端点 / 空 | OpenAI 兼容主模型地址与密钥（必填） |
| `LLM_MODEL_NAME` | `qwen2.5-72b-instruct` | 问答生成主模型 |
| `EMBEDDING_MODEL_NAME` / `EMBEDDING_DIM` | `qwen3-embedding-8b` / `1024` | 向量模型与维度（须与 ES 索引一致） |
| `RERANK_API_URL` / `RERANK_MODEL_NAME` | 空 / `BAAI/bge-reranker-v2-m3` | 精排服务地址与模型（`ENABLE_RERANK` 控制开关） |
| `MINERU_API_URL` / `MINERU_API_TOKEN` | 空 | MinerU 解析服务凭据（留空降级 PyMuPDF） |
| `POSTGRES_HOST` / `POSTGRES_PORT` | `localhost` / `5432` | PostgreSQL 连接（Docker 映射宿主机 `5433`） |
| `ES_URL` / `ES_INDEX_NAME` | `http://localhost:9200` / `institution_child_chunks` | Elasticsearch 地址与子块索引名 |
| `ROCKETMQ_ENDPOINTS` / `ROCKETMQ_TOPIC` | `localhost:8081` / `unibrain_doc_events` | RocketMQ 5.x gRPC Proxy 端点与 FIFO 主题 |

## 离线评测

内置评测框架（`eval/`）提供检索层零 LLM 成本验证、端到端确定性护栏、两段式语义裁判与 CI 质量门禁：

```bash
# 仅跑检索层评测（零 LLM 成本，输出 Recall@K / MRR / NDCG 与报告 Diff）
uv run python eval/run_eval.py --mode retrieval --dataset eval/datasets/smoke.jsonl

# 端到端评测并与黄金基线对比（退出码：0=通过 / 1=门禁阻断 / 2=环境异常）
uv run python eval/run_eval.py --mode e2e --dataset eval/datasets/golden_v1.jsonl \
  --baseline eval/reports/baseline_golden_v1.json
```

评测架构契约与日常回归用法见 [docs/eval-framework-design.md](docs/eval-framework-design.md) 与 [docs/eval-system-build-notes.md](docs/eval-system-build-notes.md)。

## 本地开发

```bash
# 启动后端 API（热重载：仅监听 app/ 目录，基于 watchfiles 原生事件监听）与异步入库 Worker
uv run uvicorn app.main:app --reload --reload-dir app --port 8009
uv run python -m app.workers.ingestion_worker

# 启动前端开发服务器与类型检查
pnpm --dir frontend run dev
pnpm --dir frontend run typecheck

# 运行后端单元测试
uv run pytest -q
```

手动初始化数据库表结构或重建 ES Mapping 可运行 `uv run python scripts/init_db.py` 与 `uv run python scripts/init_es.py --recreate`。

## 项目文档

- [评测框架架构与 Schema 规范](docs/eval-framework-design.md)
- [制度问答评测系统构建复盘与使用手册](docs/eval-system-build-notes.md)
- [前端设计规范](docs/frontend-design-spec.md)
- [工程调优与实验日志](docs/optimization_log.md)

## 开源协议

本项目采用 MIT 协议开源（仓库尚未附带独立 `LICENSE` 文件）。
