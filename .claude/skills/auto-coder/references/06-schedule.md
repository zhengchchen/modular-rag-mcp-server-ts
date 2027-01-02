## 6. 项目排期（TypeScript 学习版 · 课 0~8）

> 本文件是 `LEARNING_PLAN.md` 第 7 节的**任务级展开**：每课给出目标、对应的 `DEV_SPEC.md` 任务号、产出、验收标准与测试命令。
> **唯一进度事实来源仍是 `LEARNING_PLAN.md` 第 7 节**，本表与其保持一致（改一处要同步另一处）。
>
> 状态图例：`⬜` 未开始 · `🔶` 进行中 · `✅` 已完成
> 排期原则：**一课一个可验收增量**；先写失败测试；每课结束更新 进度表 + `docs/INTERVIEW_QA.md` + `docs/lessons/lesson-XX.md` + `docs/SESSION_LOG.md` 并 commit（中文描述）。
>
> 注：原 Python 版 72 个任务的 ✅ 进度已清零（那些是原项目的记录）；本表只保留本仓库真实完成情况。

### 阶段总览

| 课 | 主题 | DEV_SPEC 阶段 / 任务 | 状态 |
|---|---|---|---|
| 0 | 工程骨架 + Settings | 阶段 A（A1~A3）+ 打包 | ✅ |
| 1 | MCP 最小 Server | 阶段 E（E1~E3） | ✅ |
| 2 | Libs 可插拔层 | 阶段 B（B1~B7） | ✅ |
| 3 | Ingestion 管线 | 阶段 C（C1~C14） | ✅ |
| 4 | 检索链路（BM25 / RRF / Rerank） | 阶段 D（D1~D7） | ✅ |
| 5 | MCP 工具收口（E3 真链路 + E4 + E5，E6 选做） | 阶段 E（E3~E6） | ✅ |
| 6 | 可观测性 Trace | 阶段 F（F1~F4；F5 已在课 8 补上） | ✅ |
| 7 | 评估体系 | 阶段 H（H1~H5） | ✅ |
| 8 | Dashboard（React + Ant Design，选做） | 阶段 G（G1~G6 + H4 + F5） | ✅ |
| 9 | Agent Client（加分） | 第 7 章（Agentic RAG） | ⬜ 下一课 |

---

### 课 0：工程骨架 + Settings ✅

- **目标**：能编译、能测、能打包；配置加载 + 校验 fail-fast。
- **产出**：`package.json` / `tsconfig.json` / `vitest.config.ts` / `tsup.config.ts` / `config/settings.yaml` / `config/prompts/*.txt` / `src/core/settings.ts` / `src/observability/logger.ts` / `src/main.ts` / `src/cli.ts` / `tests/unit/{smoke-imports,config-loading}.test.ts`
- **验收**：`pnpm test` 9 passed；`pnpm typecheck` 0 错；缺 `embedding` 时抛 `SettingsError` 且消息含字段路径；`pnpm build` → `dist/index.js`（带 shebang）可运行。
- **测试**：`pnpm test -- tests/unit/config-loading.test.ts`
- **复盘**：`docs/lessons/lesson-00.md`、`docs/INTERVIEW_QA.md` 课 0（5 题）

---

### 课 1：MCP 最小 Server ✅

- **目标**：用 `@modelcontextprotocol/sdk` 起 stdio MCP Server，实现 `initialize` / `tools/list` / `tools/call`。
- **对应**：DEV_SPEC E1（Server 入口 + Stdio 约束）、E2（协议解析与能力协商）、E3（tool：`query_knowledge_hub` 占位）。
- **产出**：`src/mcp_server/{protocol_handler,server}.ts`、`src/mcp_server/tools/{index,query_knowledge_hub,list_collections,get_document_summary}.ts`、`tests/unit/{protocol-handler,mcp-tools}.test.ts`、`tests/e2e/mcp-client.test.ts`；入口 `src/main.ts` + `src/cli.ts` 改为启动 stdio Server。
- **验收**：`initialize` 返回 capabilities；`tools/list` 3 个工具；`tools/call` 返回规范 `content`；**stdout 只含 JSON-RPC（日志全在 stderr）**；启动 banner 从 stdout 移到 stderr。
- **测试**：`pnpm test -- tests/e2e/mcp-client.test.ts`
- **复盘**：`docs/lessons/lesson-01.md`、`docs/INTERVIEW_QA.md` 课 1（5 题）；`pnpm test` → 5 files / 33 passed

---

### 课 2：Libs 可插拔层 ✅

- **目标**：`Base*` 接口 + Factory（LLM / Embedding / Splitter / VectorStore / Reranker / Evaluator），配置驱动切换。
- **对应**：DEV_SPEC B1~B7。
- **产出**：`src/libs/{llm,embedding,splitter,vector_store,reranker,evaluator}/*.ts`、对应 `tests/unit/*factory*.test.ts`。
- **验收**：Fake provider 验证工厂路由；未知 provider 报可读错误；缺省 provider 不会静默兜底。
- **测试**：`pnpm test -- tests/unit/llm-factory.test.ts`
- **进度（2027-01-01，完成）**：切片 1~12 全部完成 —— 骨架 `provider_registry`+`errors`+`fetch`+`azure_config`+`ollama_http`；LLM（openai/deepseek/azure/ollama）；Embedding（openai/azure/ollama）；Splitter（recursive）；**VectorStore（lancedb，+ 首个 integration）**；**Reranker（none/llm/cross_encoder）**；**Evaluator（custom_metrics：hit_rate/MRR）**；另：配置模板与本地凭据分离 + 两个门控真机测试。`pnpm test` **26 files（24 passed / 2 skipped）/ 286 tests**；`typecheck` 0 错；`build` 15.55 KB。提交 `728d7d9`→`c220336`（+收口）。

---

### 课 3：Ingestion 管线 ✅

- **目标**：PDF → Markdown（`unpdf`）→ Chunk → Transform → Embedding → Upsert；SHA256 幂等跳过；SQLite 历史。
- **对应**：DEV_SPEC C1~C15（含 CLI）。
- **产出**：`src/core/types.ts`（Document/Chunk/ChunkRecord）、`src/core/tokenizer.ts`、`src/core/trace/trace_context.ts`、`src/libs/{sqlite,json_output}.ts`、`src/libs/loader/**`、`src/libs/vision/**`、`src/ingestion/{chunking,transform,embedding,storage}/**`、`src/ingestion/pipeline.ts`、`scripts/ingest.ts`（`pnpm ingest`）、`tests/{unit,integration,e2e}` 相关用例。
- **验收**：样例文档可 ingest；**重复运行第二次跳过**；chunk id 稳定（同内容同 id）；向量库/LanceDB 有产物。
- **测试**：`pnpm test -- tests/e2e/data-ingestion.test.ts`（+ `tests/integration/ingestion-pipeline.test.ts`）
- **进度（2027-01-01，完成）**：切片 1~10 全部完成 —— C1 types+trace、C2 sqlite+完整性幂等、C3 loader（unpdf/文本/图片落盘）、C4 chunker、C5/C6 transform、C7 ImageCaptioner+libs/vision、C8/C9/C10 编码三件套、C11 BM25Indexer、C12 VectorUpserter、C13 ImageStorage、C14 pipeline、C15 `scripts/ingest.ts`。`pnpm test` **49 files（45 passed / 4 skipped）/ 605 tests（601 passed / 4 skipped）**；`typecheck` 0 错。提交 `34fe11f`→`387dd15`（+收口）。复盘：`docs/lessons/lesson-03.md`、`docs/INTERVIEW_QA.md` 课 3（6 题）。

---

### 课 4：检索链路 ✅

- **目标**：**自研 BM25 查询打分**（分词复用 `core/tokenizer` 的 `Intl.Segmenter`）、Dense 检索、RRF、Hybrid 编排、Rerank fallback。
- **对应**：DEV_SPEC D1~D10。
- **产出**：`src/core/query_engine/{query_processor,dense_retriever,sparse_retriever,fusion,hybrid_search,reranker}.ts`、对应单测/集成测试（`src/ingestion/storage/bm25_indexer.ts` **已在课 3 落地**，课 4 只消费它的 `load()`）。
- **验收**：fixture 语料上 BM25 命中预期 chunk；RRF 输出确定性；任一路失败可降级到单路；Rerank 异常自动 fallback 且标记 `fallback`。
- **测试**：`pnpm test -- tests/unit/fusion-rrf.test.ts` + `tests/integration/hybrid-search.test.ts`

---

### 课 5：MCP 工具收口（E3 真链路 + E4 + E5，E6 选做）✅

> 完成（2027-01-01）：E3 `query_knowledge_hub` 真链路（`createQueryEngine` + `ResponseBuilder` +
> `CitationGenerator`，懒加载引擎、`settingsPath` 透传）、E4 `list_collections`（sqlite 历史聚合）、
> E5 `get_document_summary`（`doc_id` = `sha256(文件)[:16]` → 历史 → BM25 chunk 名册 → chunk metadata，
> `not_found` 走 `isError`）。**E6 多模态明确不做**（响应膨胀 + 多数 Client 不渲染，等课 8 Dashboard）。
> 门控：`RUN_MCP_QUERY_TESTS=1`（真机检索，8/8）、`RUN_MCP_CORPUS_TESTS=1`（真 `data/` 库，3/3）。
> 详见 `docs/lessons/lesson-05.md`。

- **为什么补这一课**：课 1 只打通了协议外壳（`tools/list` / `tools/call` 的形状），三个工具的 handler **全是占位**；课 4 把 `createQueryEngine` 造好之后，「客户端调一次工具拿到真结果」才具备条件。DEV_SPEC 里 E 阶段（E3~E6）之前没有排进任何一课，这里补上。
- **目标**：把占位换成真实现，让 `pnpm dev` 起起来的 MCP Server 真的能查。
  - **E3**：`query_knowledge_hub` → `createQueryEngine`（D5 混合检索 + D6 精排）→ `ResponseBuilder`（Markdown + `[1] [2]` 标注）+ `CitationGenerator`（`citations[]`）
  - **E4**：`list_collections`（有哪些集合、各多少 chunk / 文档 / 最近摄取时间）
  - **E5**：`get_document_summary`（按 `source_path` 或 `chunk_id` 查文档摘要）
  - **E6**（选做）：多模态返回（`[IMAGE: id]` → base64 + MIME）
- **对应**：DEV_SPEC 阶段 E（E3~E6；E1~E2 已在课 1）。
- **产出**：`src/mcp_server/tools/{query_knowledge_hub,list_collections,get_document_summary}.ts`（真 handler）、`src/mcp_server/response/{response_builder,citation_generator}.ts`、`tests/unit/*` + `tests/e2e/mcp-client.test.ts` 真链路用例。
- **验收**：对已摄取的真实集合，`tools/call query_knowledge_hub` 返回带 `citations` 的 Markdown（不再是 `not_implemented`）；未摄取 / 空集合给出可读提示而不是崩栈；工具行为可注入 Fake 依赖（不联网也能测）。
- **测试**：`pnpm test -- tests/unit/mcp-tools.test.ts` + `tests/e2e/mcp-client.test.ts`

---

### 课 6：可观测性 Trace ✅

- **目标**：`TraceContext` 落盘（`logs/traces.jsonl`）+ TraceCollector + Ingestion/Query 双链路打点收口。
- **对应**：DEV_SPEC F1~F4（**F5 `on_progress` 未做**，留给课 8 Dashboard G4）。
- **产出**：`src/core/trace/trace_context.ts`（增强：`elapsedMs` / `total_elapsed_ms` / `summarize()` / **ALS 父子 span**）、`src/core/trace/trace_collector.ts`、`src/observability/jsonl.ts`、`src/core/query_engine/hybrid_search.ts`（F3 三段）、`src/ingestion/pipeline.ts`（F4 三出口落盘）、`scripts/query.ts`、`src/mcp_server/tools/query_knowledge_hub.ts`（`structuredContent.trace_id`）、`docs/lessons/lesson-06.md`。
- **验收**：✅ 一次 query 产生一条完整 trace（`query_processing` / `hybrid.recall` ▸ `dense.*`+`sparse.*` / `fusion` / `rerank.rank`）；✅ 一次 ingestion 产生一条（含 `skipped` 与失败路径）；✅ `logs/traces.jsonl` 可逐行 `JSON.parse`。
- **测试**：`pnpm test -- tests/unit/trace-context.test.ts tests/unit/trace-collector.test.ts tests/unit/jsonl.test.ts`（全量：62 files / 795 tests）

---

### 课 7：评估体系 ✅

- **目标**：自研指标 `hit_rate` / `MRR` / `NDCG@K` + LLM-as-judge（`context_precision`）；golden test set 回归 + 阈值门控。
- **对应**：DEV_SPEC H 阶段（原 Ragas → 本仓库自研，见 `LEARNING_PLAN.md` §4）。
- **产出**（实际落位与下面原计划略有差异，**编排层放 `core/evaluation/`** 而不是 `src/observability/evaluation/`，理由见 lesson-07）：
  `src/core/evaluation/{golden_test_set,eval_runner,composite_evaluator,thresholds}.ts`、
  `src/libs/evaluator/llm_judge_evaluator.ts`、`CustomEvaluator` 补 `ndcg`、
  `scripts/evaluate.ts`（`pnpm evaluate`）、`tests/fixtures/golden_test_set.json`（+ `.real.json`）、
  `tests/unit/{golden-test-set,eval-runner,composite-evaluator,eval-thresholds,llm-judge-evaluator}.test.ts`、
  `tests/e2e/{evaluate-cli,recall}.test.ts`。
- **验收**：给定 query + retrieved_ids + golden_ids 输出稳定 metrics；无 LLM key 时仍可跑检索类指标（`pnpm test` 全绿）；
  真语料门控（`RUN_EVAL_TESTS=1`）达 4.3 L1216 达标线。
- **测试**：`pnpm test`（离线条）；`RUN_EVAL_TESTS=1 pnpm exec vitest run tests/e2e/recall.test.ts`（真语料）

---

### 课 8：Dashboard（选做，React + Ant Design）✅

- **目标**：六页中后台（系统总览 / 数据浏览 / Ingestion 管理 / Ingestion 追踪 / Query 追踪 / 评估面板）+ 课 6 欠的 F5 `on_progress`。
- **对应**：DEV_SPEC G1~G6 + H4（原 Streamlit → React；落位 `src/dashboard/**` + `web/`）。
- **产出**：`src/dashboard/{jobs.ts,services/*,server/*}`、`src/ingestion/document_manager.ts`、
  `src/core/trace/rank_snapshot.ts`、`src/core/evaluation/evaluate_run.ts`、`scripts/dashboard.ts`（`pnpm dashboard`）、
  `web/**`（Vite + React 19 + antd 6）、`tests/{unit,integration}` 相关用例。
- **进度（2027-01-02，完成）**：切片 1~8 —— F5 进度回调 / trace meta + 排名快照 / TraceService / DocumentManager /
  ConfigService / runEvaluation 抽取 / HTTP API + JobRegistry / React 六页面。
  `pnpm test` **78 files（72 passed / 6 skipped）/ 969 tests（960 passed / 9 skipped）**；
  `typecheck` + `typecheck:web` 0 错；`web:build` 通过。
- **验收**：✅ 配置卡（脱敏）+ 数据统计 + 两个追踪页 + 评估面板；✅ `pnpm build` 仍通过（Node 侧不受前端影响）。
- **测试**：`pnpm test`（全量）；`pnpm typecheck:web`；`pnpm dashboard` 真机烟测
- **复盘**：`docs/lessons/lesson-08.md`、`docs/INTERVIEW_QA.md` 课 8（5 题）

---

### 课 9：Agent Client（加分）⬜

- **目标**：用 TS 写一个 tool-calling 循环的 Agent Client，调用本仓库的 MCP Server。
- **对应**：DEV_SPEC 第 7 章（Agentic RAG / 自建 Agent Client）。
- **产出**：`scripts/agent-client.ts`（或 `src/agent/**`）、`tests/e2e/agent-client.test.ts`。
- **验收**：Agent 能完成「提问 → 调 `query_knowledge_hub` → 基于检索结果回答」闭环（可用 Fake LLM 测）。
- **测试**：`pnpm test -- tests/e2e/agent-client.test.ts`
