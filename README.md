# Modular RAG MCP Server（TypeScript）

> 用 **TypeScript** 从 0 重写 `DEV_SPEC.md` 描述的 RAG + MCP 服务，作为**前端 → Agent 开发**转型的**学习 / 面试项目**。
> 目标不是功能对齐 Python 原版，而是：**讲得清原理 · 写得出代码 · 答得上高频面试题**。

仓库：<https://github.com/zhengchchen/modular-rag-mcp-server-ts>

## 当前进度

| 课 | 主题 | 状态 |
|---|---|---|
| 0 | 工程骨架 + Settings（对应 `DEV_SPEC.md` 阶段 A：A1~A3） | ✅ |
| 1 | MCP 最小 Server（阶段 E：E1~E2 + E3 占位） | ✅ |
| 2 | Libs 可插拔层（阶段 B） | ✅ |
| 3 | Ingestion 管线（阶段 C） | ✅ |
| 4 | 检索链路 BM25 / RRF / Rerank（阶段 D） | ✅ |
| 5 | MCP 工具收口（阶段 E：E3 真链路 + E4 + E5，E6 选做） | ✅（E6 明确不做） |
| 6 | 可观测性 Trace（阶段 F：F1~F4） | ✅（F5 `on_progress` 已在课 8 补上） |
| 7 | 评估体系（阶段 H：H1~H5） | ✅ |
| 8 | Dashboard（阶段 G：G1~G6 + H4，选做） | ✅（React + Ant Design 六页面） |
| 9 | Agent Client（加分） | ⬜ 下一课 |

> 进度唯一事实来源：`LEARNING_PLAN.md` 第 7 节。
> 现在 `pnpm dev` / `pnpm start` 会以 **stdio MCP Server** 启动（stdout 留给 JSON-RPC，日志全在 stderr）；
> 3 个工具（`query_knowledge_hub` / `list_collections` / `get_document_summary`）都是**真链路**（课 4 的检索 + 课 5 的收口）。
> `pnpm dashboard` 起本地可视化控制台（`127.0.0.1:8501`）。

## 技术栈

| 用途 | 选型 |
|---|---|
| 语言 / 运行 | TypeScript（strict）+ Node 24 ESM（`"type": "module"`） |
| 包管理器 | pnpm 10.32.1（勿用 npm / yarn） |
| 校验 | zod（运行时校验 + `z.infer` 编译期类型同源） |
| 配置 | yaml（只被 `src/core/settings.ts` 读取） |
| 测试 / 打包 | vitest（unit / integration / e2e 三层）/ tsup（→ `dist/index.js`） |
| 检索 / 存储 | `@lancedb/lancedb` + 自研 BM25（`node:sqlite` 存历史与图片索引） |
| 前端（课 8） | React 19 + Ant Design 6 + Vite（`web/`，独立的 `web/tsconfig.json`） |

各依赖版本见 `LEARNING_PLAN.md` 第 5 节。

## 快速开始

```bash
pnpm install
pnpm dev           # tsx src/cli.ts：启动 stdio MCP Server（由 MCP Client 拉起才有意义）
pnpm test          # vitest run（当前 80 files / 1038 tests）
pnpm typecheck     # tsc --noEmit（Node 侧）
pnpm typecheck:web # tsc -p web/tsconfig.json --noEmit（浏览器侧）
pnpm build         # tsup → dist/index.js
pnpm start         # node dist/index.js

pnpm ingest --collection docs --path docs/lessons   # 摄取
pnpm query --query '混合检索怎么融合' --collection docs
pnpm evaluate --collection golden
pnpm web:build && pnpm dashboard                    # 可视化控制台 → http://127.0.0.1:8501
```

可选：`pnpm link --global` 后可执行 `modular-rag-mcp`；`pnpm dev -- <settings.yaml 路径>` 可指定配置文件。
在 MCP Client（如 Claude Desktop / VS Code Copilot）里配置启动命令 `modular-rag-mcp`（或 `node dist/index.js`）即可连接本 Server。

## 配置

**模板 + 本地覆盖** 两份文件（字段契约见 `DEV_SPEC.md` 3.3.5），全系统只有 `src/core/settings.ts` 读它们：

| 文件 | 是否入库 | 放什么 |
|---|---|---|
| `config/settings.yaml` | ✅ 入库（模板） | 结构 + 占位值（`api_key: YOUR_API_KEY_HERE`），可 review |
| `config/settings.local.yaml` | ❌ `.gitignore` | **真实凭据与本地差异**（只写要覆盖的字段，例如 `llm.provider/model/api_key`） |

最小示例（`config/settings.local.yaml`）：

```yaml
llm:
  provider: deepseek
  model: deepseek-flash
  api_key: sk-xxxxxxxx
```

- **合并规则**：`loadSettings()` 自动合并同目录的 `*.local.yaml` —— 普通对象**深合并**，数组 / 标量 / `null` **整体替换**；合并后**统一校验一次**（所以本地写错字段照样 fail-fast，错误带字段路径）。
- **fail-fast**：缺字段 / 非法值在启动时立刻抛 `SettingsError`，错误信息带字段路径（例如 `embedding`、`llm.provider`）。
- **required vs default**：「选择类」（`provider` / `backend` / `persist_directory`）必须显式给；「调参类」（`rrf_k`、`top_k`、`chunk_size`）有默认值。
- **日志一律 stderr**：stdout 只留给 MCP 的 JSON-RPC 消息（课 1 起已生效，`tests/e2e/mcp-client.test.ts` 有用例守着）。
- 只想读单个文件：`loadSettings(path, { withLocal: false })`（测试用）。

## 目录结构（当前真实存在）

```text
config/
  settings.yaml          # 配置模板（入库）+ settings.local.yaml（凭据，gitignore）
  settings.ollama.yaml   # 本地模型闭环配置档（无凭据，见 docs/LOCAL_MODEL.md）
  prompts/               # chunk_refinement / metadata_enrichment / image_captioning / rerank / context_judge
src/
  core/                  # settings / types / tokenizer / lazy
  core/trace/            # TraceContext（ALS 父子 span）+ trace_collector + rank_snapshot
  core/query_engine/     # QueryProcessor / Dense / Sparse（BM25 打分）/ RRF / HybridSearch / CoreReranker
  core/evaluation/       # golden_test_set / eval_runner / composite_evaluator / thresholds / evaluate_run
  libs/                  # 可插拔层：llm / embedding / splitter / vector_store / reranker / evaluator
                         #          loader / vision / sqlite / jsonl / errors / fetch
  ingestion/             # loader 工厂 / chunker / transform / encoder / storage / pipeline / document_manager
  mcp_server/            # protocol_handler（注册+校验+错误码）/ server / tools / response
  dashboard/             # jobs（长任务）/ services（trace·config）/ server（node:http 路由 + backend）
  observability/         # logger（stderr）+ jsonl
scripts/                 # ingest / query / evaluate / dashboard 四个 CLI
web/                     # 课 8：Vite + React + Ant Design 六页面（独立 tsconfig）
tests/                   # unit / integration / e2e（三层；门控用 RUN_* 环境变量）
```

`DEV_SPEC.md` 5.2 的完整目录树是**规划参照**：本仓库**目录按需新建**（实现到哪建到哪），不预建未实现的空目录。
详细的模块地图与代码位置见 `docs/lessons/lesson-00.md` ~ `lesson-08.md`。

## 文档导航

| 文档 | 作用 |
|---|---|
| `AGENTS.md` | 长期记忆：项目背景、技术约定、命令、决策记录（ADR） |
| `LEARNING_PLAN.md` | 学习总纲：路线、范围取舍、依赖、**进度表（唯一事实来源）** |
| `DEV_SPEC.md` | 设计与验收标准（原文 Python 绑定，TS 替换见 `LEARNING_PLAN.md` 第 4 节） |
| `docs/INTERVIEW_QA.md` | 面试题库：每课 3~5 题，答案落到自己的代码 |
| `docs/SESSION_LOG.md` | 会话交接日志（换个会话先读最后 1 条） |
| `docs/lessons/lesson-XX.md` | 每课学习总结 + 代码位置地图 |
| `docs/GIT_AND_RELEASE.md` | 推送远程 / 打包运行 / 常见报错排查 |

## 开发约定

- 每课固定 5 步：**原理 → 契约 → 先写失败测试 → 最小实现 → 复盘**。
- commit 规范：类型用英文缩写（`feat` / `fix` / `docs` / `chore` / `test` / `refactor`），**描述用中文**，如 `feat: 新增 MCP Server 最小实现`。
- `@/` 别名 = `src/`；改别名时 `tsconfig.json` 的 `paths` 与 `vitest.config.ts` 的 `resolve.alias` **必须同时改**。
