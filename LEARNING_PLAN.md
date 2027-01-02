# 学习路线图 · TypeScript → Agent 开发（面试导向）

> 本文件是这个仓库的**学习总纲**，与 `DEV_SPEC.md`（原项目设计规格，Python 绑定）配合使用：
> **`DEV_SPEC.md` 提供架构、模块边界、数据契约与验收标准；本文件决定学习顺序、范围取舍、每节课的产出物。**
> 我们**不追求与 Python 原版逐行对齐**，只追求一件事：原理讲得清、代码写得出、面试答得上。

## 0. 定位

| 项 | 内容 |
|---|---|
| 目标 | 前端 → Agent / LLM 应用开发转型，借本项目把 RAG + MCP + 评估 + 可观测性完整走一遍 |
| 语言 | TypeScript（Node 24 / ESM），`zod` 做运行时校验 |
| 判断标准 | **讲得清原理 · 写得出代码 · 答得上高频面试题**（而不是"功能全都有"） |
| 协作方式 | 一节课 = 一个小任务：原理 → 契约 → 测试 → 实现 → 复盘（面试卡片） |

## 1. 起点分析：哪些是存量，哪些是增量

**已有的（直接用，不重复学）**

- TS 类型系统 / 工程化（tsconfig、vitest、包管理）
- 异步编程、HTTP / JSON、流式传输 → MCP 的 JSON-RPC over stdio 对你并不陌生
- React → 阶段 G 的 Dashboard 是你的主场，也是相对 Python 候选人的差异化亮点
- 前端"接口 / 组件 / 状态"的直觉 → 正好用来理解"可插拔组件 + Factory + 配置驱动"

**要补的（面试重点）**

- 向量与相似度：Embedding、cosine、维度、批量调用
- 稀疏检索 BM25：TF / IDF / 文档长度归一化 / 中文分词
- RRF 融合与两段式检索（粗排 → 精排）
- Rerank：Cross-Encoder vs Bi-Encoder 的区别、为什么贵、为什么准
- RAG 评估指标：hit_rate / MRR / faithfulness / context precision
- LLM 应用工程化：prompt 模板、降级回退、幂等去重、白盒化 trace
- MCP 协议细节：tools / resources / prompts、capabilities、stdio 传输、错误码

## 2. 每节课的协作节奏（固定 5 步）

1. **原理**：先用前端熟悉的东西类比讲清楚——这一步为什么存在、解决什么问题、代价是什么
2. **契约**：先定 TS `interface` + `zod` schema（对应 spec 里的数据契约），不写实现
3. **测试**：先写失败测试（vitest），把验收标准写死
4. **实现**：按最小可用切片实现，讲关键行与取舍，而不是一次性甩一个文件给你
5. **复盘**：写入 `docs/INTERVIEW_QA.md`——本模块 3~5 个高频问题 + 基于**自己代码**的回答

> 每节课结束都会更新 `docs/INTERVIEW_QA.md`，期末直接变成面试题库。

## 3. 阶段路线（对齐 `DEV_SPEC.md` 的任务编号）

| 课 | 主题 | 对应 spec | 核心学什么 | 面试高频点 |
|---|---|---|---|---|
| 0 | 工程骨架 | A1~A3 | TS 工程 + 测试基座 + Settings(`zod` 校验) | "配置写错了你怎么早发现"、"为什么不用 any" |
| 1 | MCP 最小 Server | E1~E3 | JSON-RPC over stdio、tool 注册与调用、错误码 | MCP 是什么、和 Function Calling 的区别、为什么日志不能写 stdout |
| 2 | Libs 可插拔层 | B1~B7 | 抽象接口 + Factory + 配置驱动切换后端 | "如何零代码切换 LLM / 嵌入 / 向量库"（策略 / 工厂 / 依赖倒置） |
| 3 | Ingestion 管线 | C1~C14 | PDF→MD、切分、元数据增强、图像描述、SHA256 幂等、SQLite 历史 | Chunk 怎么定、为什么要 overlap、幂等去重怎么做 |
| 4 | 检索链路 | D1~D7 | **自研 BM25**、Dense 检索、RRF、Hybrid 编排、Rerank fallback | BM25 公式、为什么混合、RRF 为何有效、rerank 的时机与代价 |
| 5 | MCP 工具收口 | E3~E6 | 把占位 handler 换成真链路（`query_knowledge_hub`）、`list_collections`、`get_document_summary`、多模态返回（选做） | "客户端调用你的 MCP 工具到底拿到什么"、"引用怎么生成"、工具粒度怎么切 |
| 6 | 可观测性 | F1~F4 | TraceContext 落盘、两条链路打点、jsonl trace | "线上答错了你怎么定位" |
| 7 | 评估体系 | H 阶段 | 自研 hit_rate / MRR + LLM-as-judge | RAG 怎么量化评估、离线指标与线上指标的区别 |
| 8 | Dashboard（选做） | G 阶段 | React 可视化六页面（前端主场） | 工程完整度、白盒化展示 |
| 9 | 加分项 | 第 7 章 | TS 写的 Agent Client 调自己的 MCP Server（tool-calling 循环） | Agent 循环、工具编排、上下文管理 |

## 4. 范围取舍（拒绝 100% 复刻）

- **必做（面试核心）**：课 0、1、2、3、4、5、6
- **选做（差异化亮点）**：课 7 —— 用 React 做轻量版，比原版 Streamlit 更可控
- **加分**：课 8 —— Agent Client，直接对应"Agent 开发"岗位
- **明确替换的 Python 专有件**：

| 原 Python | TS 替代 | 说明 |
|---|---|---|
| MarkItDown | `unpdf` + 自写 Markdown 化 | 手写启发式规则是加分项，面试可讲 |
| Chroma 内嵌客户端 | `@lancedb/lancedb` | TS 原生、可内嵌；JS 版 chromadb 需独立 server |
| Ragas | 自研指标 + LLM-as-judge（需要现成框架再上 `promptfoo`） | 自己算一遍 hit_rate / MRR 才算懂 |
| Streamlit | React | 课 7 |
| pytest | vitest | unit / integration / e2e 三层保留 |

## 5. 依赖备忘（版本已在 npm registry 核验，2026-12-27）

| 用途 | 包 | 版本 | 备注 |
|---|---|---|---|
| MCP | `@modelcontextprotocol/sdk` | 1.32.3 | 官方 TS SDK，peer `zod ^3.25 \|\| ^4.0` |
| 校验 | `zod` | — | 配置 + tool 参数 |
| 配置 | `yaml` | — | 读 `config/settings.yaml` |
| 测试 | `vitest` | — | 三层测试 |
| 打包 | `tsup` | 9.0.0 | esbuild 内核，支持 tsconfig paths；产出单文件 `dist/index.js` |
| 切分 | `@langchain/textsplitters` | 1.0.2 | 或自研 RecursiveCharacterTextSplitter |
| 向量库 | `@lancedb/lancedb` | 0.42.1 | Node ≥22，peer `apache-arrow >=15 <22` |
| SQLite | `better-sqlite3` | 13.2.0 | Node ≥22 |
| PDF | `unpdf` | 3.1.0 | 文本抽取 |
| 分词 | `@node-rs/jieba` | 2.0.4 | 中文分词（Rust 预编译） |
| Rerank | `@huggingface/transformers` | 4.3.2 | 本地 ONNX cross-encoder |
| LLM | `openai` | — | 兼容 OpenAI / Azure / Ollama / DeepSeek |
| 日志 | `pino` | — | 结构化日志 |
| 评估（可选） | `promptfoo` | 0.128.0 | ⚠️ 要求 Node ≥24.15（本机当前 v24.14.0） |

> **包管理器**：pnpm 10.32.1（`package.json` 的 `packageManager` 已锁定）。
> **课 0 实测安装版本**：zod 4.6.7 / yaml 2.9.1 / typescript 5.9.3 / vitest 4.1.12 / tsx 4.23.16 / @types/node 24.19.5。
> **课 1~2 实测安装版本**：@modelcontextprotocol/sdk 1.32.3（课 1）/ **openai 7.83.0**（课 2，B7.1~B7.4）/ **@langchain/textsplitters 1.0.2 + @langchain/core 1.5.7**（课 2，B7.5，后者是 peer）。
> 课 2 剩余（B7.6 LanceDB）尚未安装 `@lancedb/lancedb@0.42.1`（+ peer `apache-arrow`）；`@huggingface/transformers`（B7.8）可能改用「注入 scorer + 懒加载」方案，装不装待切片 10 决定。
> **环境备注**：本机 `~/.npmrc` 里原有上一家公司的内网 registry（已不可用），已改为官方源 `https://registry.npmjs.org/`。
> pnpm 10 默认拦截依赖的 build scripts（`esbuild` 被忽略）；目前不影响 vitest，若日后报错执行 `pnpm approve-builds`。

## 6. 产出物

- `src/` 各模块代码 + `tests/`（unit / integration / e2e）
- `docs/INTERVIEW_QA.md`：每节课 3~5 个面试题 + 用自己的代码作答
- 简历项目描述（TS 版）：最后一节课统一整理

## 7. 进度追踪（每节课结束更新，也是跨会话的交接依据）

> 状态图例：`⬜` 未开始 · `🔶` 进行中 · `✅` 已完成
> **换会话 / 换工作目录后，先读 `AGENTS.md` → 本表 → `docs/INTERVIEW_QA.md` → `docs/SESSION_LOG.md` 即可恢复上下文。**

| 课 | 主题 | 状态 | 产出 | 复盘记录 |
|---|---|---|---|---|
| 0 | 工程骨架 + Settings | ✅ | `src/core/settings.ts`、`src/observability/logger.ts`、`src/main.ts`、`tests/unit/`（9 passed） | `docs/INTERVIEW_QA.md` 课 0（5 题） |
| 1 | MCP 最小 Server | ✅ | `src/mcp_server/{protocol_handler,server}.ts`、`src/mcp_server/tools/*`（3 个工具，handler 为占位）、`tests/unit/{protocol-handler,mcp-tools}.test.ts`、`tests/e2e/mcp-client.test.ts`（33 passed） | `docs/INTERVIEW_QA.md` 课 1（5 题）、`docs/lessons/lesson-01.md` |
| 2 | Libs 可插拔层 | ✅ | **B1~B7 全落地**：共用骨架 `provider_registry`/`errors`/`fetch`/`azure_config`/`ollama_http`；`llm/`（base+工厂+openai/deepseek/azure/ollama）；`embedding/`（base+工厂+openai/azure/ollama）；`splitter/`（base+工厂+recursive）；`vector_store/`（base+工厂+lancedb，含首个 `tests/integration/`）；`reranker/`（base+工厂+none/llm/cross_encoder）；`evaluator/`（base+工厂+custom_metrics）；另：配置模板与本地凭据分离（`settings.local.yaml`）+ 三个门控真机测试（`RUN_MODEL_TESTS` / `RUN_LLM_TESTS` / `RUN_EMBEDDING_TESTS`） → `pnpm test` **26 files（24 passed / 2 skipped）/ 286 tests（284 passed / 2 skipped）**；真机：cross-encoder（联网 8.59s / 离线本地权重 112ms）、LLM rerank（3.15s）、**Embedding `BAAI/bge-m3`（494ms，硅基流动）**；`pnpm build` 15.55 KB | `docs/INTERVIEW_QA.md` 课 2（9 题）、`docs/lessons/lesson-02.md` |
| 3 | Ingestion 管线 | ✅ | **C1~C15 全落地**：`core/types.ts`（Document/Chunk/ChunkRecord + `[IMAGE: id]` 占位符）+ `core/trace/trace_context.ts`（最小兼容层）+ `core/tokenizer.ts`（Intl.Segmenter 统一分词口径）；`libs/sqlite.ts`（`node:sqlite` + WAL）+ `libs/loader/`（`BaseLoader` / `PdfLoader`（`unpdf`，图片落盘 + 降级）/ `TextLoader` / 按扩展名选型）+ `libs/loader/file_integrity.ts`（SHA256 幂等 + SQLite 历史）+ `libs/json_output.ts` + `libs/vision/`（openai + 工厂）；`ingestion/chunking/document_chunker.ts`；`ingestion/transform/`（`BaseTransform` / `ChunkRefiner` / `MetadataEnricher` / `ImageCaptioner` + `prompt_template`）；`ingestion/embedding/`（`DenseEncoder` / `SparseEncoder` / `BatchProcessor`）；`ingestion/storage/`（`collection_name` / `BM25Indexer` / `VectorUpserter` / `SQLiteImageStorage`）；`ingestion/pipeline.ts`（C14 编排）+ `scripts/ingest.ts`（C15 CLI，`pnpm ingest`） → `pnpm test` **49 files（45 passed / 4 skipped）/ 605 tests（601 passed / 4 skipped）**；`pnpm typecheck` 0 错 | `docs/INTERVIEW_QA.md` 课 3（6 题）、`docs/lessons/lesson-03.md` |
| 4 | 检索链路（BM25 / RRF / Rerank） | ✅ | **D1~D7 全落地**：`core/query_engine/query_processor.ts`（D1 分词 + 去重保序 + filters 规范化）；`settings.retrieval.k1/b`（1.2 / 0.75）+ pipeline 给 chunk metadata **盖 `collection`**；`core/types.ts` 的 `RetrievalResult`（四路共用形状）+ `dense_retriever.ts`（D2）；`bm25_scorer.ts`（**Lucene 恒正 IDF** + k1/b 饱和与长度归一）+ `sparse_retriever.ts`（D3，`getByIds` 回向量库取正文）；`fusion.ts`（D4 RRF，只看排名、k 可配、同分按 chunk_id 定序）；`hybrid_search.ts`（D5 `Promise.allSettled` 并行 + **单路降级** + metadata 后置过滤，含 `collection` / `doc_type` / 数组 IN）；`reranker.ts`（D6 `CoreReranker`：top_k 截断 + 失败/超时**回退 fusion 并标记 fallback**）；`query_engine.ts`（装配）+ `scripts/query.ts`（D7 `pnpm query`，退出码 0/1/2，`--verbose` 打 trace） → `pnpm test` **54 files（50 passed / 4 skipped）/ 710 tests（706 passed / 4 skipped）**；`pnpm typecheck` 0 错；真机（`corpus` 集合）：两路召回 312~314ms（`dense.embed` 285~295ms 为主），`sparse.fetch id_count=3` 证明稀疏路真命中并回库取正文 | `docs/INTERVIEW_QA.md` 课 4（5 题）、`docs/lessons/lesson-04.md` |
| 5 | MCP 工具收口（E3~E6） | ✅ | **切片 1 ✅（`188e85b`）**：E3 `query_knowledge_hub` 占位 → 真链路 —— `src/mcp_server/response/{citation_generator,response_builder}.ts`（`[n]` 编号与 citations 同号、`source_path`→`title`→未知来源三级兜底、片段截断 400 字）+ `tools/query_knowledge_hub.ts`（`createLazyEngineProvider` 懒加载缓存引擎、可注入 Fake、异常转 -32603「检索失败：…」）+ `main.ts` 把 `settingsPath` 透传给工具 + `QueryEngineLike` 结构化接口；e2e 改**离线配置**（embedding 指向死端口 → 走降级空结果路径，不联网不花钱），真机用例门控 `RUN_MCP_QUERY_TESTS=1`；`pnpm test` **55 files（50 passed / 5 skipped）/ 724 tests（719 passed / 5 skipped）**、typecheck 0 错；真机门控跑通 8/8 | **切片 2 ✅**：E4 `list_collections` —— `SQLiteIntegrityChecker.listCollectionStats()`（按集合聚合：`success` 计数 / `chunk_count` 求和 / `MAX(updated_at)`）+ `tools/list_collections.ts` 真 handler（`deps.listStats` 可注入、异常转 -32603「列举集合失败：…」）+ 抽出 `src/core/lazy.ts` 的 `createLazyProvider<T>`（E3/E4 共用）；`pnpm test` **737 tests（732 passed / 5 skipped）** | **切片 3 ✅**：E5 `get_document_summary` —— `SQLiteIntegrityChecker.listHistoryByDocId()`（`substr(file_hash,1,16)` = doc_id）+ `BM25Indexer.listChunkIds()`（倒排 postings 当 chunk 名册，不动 VectorStore 契约）+ 工具真 handler（`deps.loadDocument` 可注入、`normalizeDocId` 兼容 chunk_id、`summarizeDocument` 纯函数、`not_found` 走 `isError` 而非协议错误）；`pnpm test` **749 tests（744 passed / 5 skipped）** | **切片 4 ✅（收口）**：门控真语料 e2e `tests/e2e/corpus-tools.test.ts`（`RUN_MCP_CORPUS_TESTS=1`，**3/3 passed**：集合可见 / 用真实 BM25 chunk_id 前缀查回文档 / 不存在的 doc_id → `not_found`）+ `docs/lessons/lesson-05.md` + 课 5 的 5 道面试题 + `AGENTS.md` 10 条 ADR + 会话 9 日志；**E6 多模态明确不做**（响应膨胀 + Client 不渲染，等课 8）；`pnpm test` **60 files（55 passed / 5 skipped）/ 752 tests（744 passed / 8 skipped）**、typecheck 0 错 |
| 6 | 可观测性 Trace | ✅ | **F1~F4 全落地（F5 `on_progress` 明确不做，留给课 8 G4）**：`core/trace/trace_context.ts` 增强（`elapsedMs(stage?)` / `toDict().total_elapsed_ms` / `summarize()` 按阶段聚合 / **`AsyncLocalStorage` 父子 span**：`span_id` / `parent_span_id` / `depth` / `started_ms`，并行两路不串味；`measure` 第三参支持「结果驱动 data」）→ `observability/jsonl.ts`（`appendJsonl`：一行一 JSON + 目录按需创建）+ `core/trace/trace_collector.ts`（`createTraceCollector(settings.observability, {sink,logger})`：旁路不抛 / 自己补 `finish()` / `WeakSet` 幂等 / `trace_enabled:false` 不写）→ **F3 Query 打点**：`HybridSearch` 补 `query_processing` / `hybrid.recall`（父 span）/ `fusion`，dense.* / sparse.* 自动成为 `hybrid.recall` 的子 span → **F4 Ingestion 落盘**：`IngestionPipelineOptions.collector`（默认不传=不写，生产由 `createIngestionPipeline` 按 settings 造），三条出口（`skipped` / `success` / 失败）都 collect → `scripts/query.ts` 始终建 trace + 落盘（`--verbose` 仍打 stderr，另加 `trace_summary`）→ MCP `query_knowledge_hub` 建 trace + 懒加载 collector + **`structuredContent.trace_id`**（不进 Markdown）→ `pnpm test` **62 files（57 passed / 5 skipped）/ 795 tests（787 passed / 8 skipped）**、typecheck 0 错 | `docs/INTERVIEW_QA.md` 课 6（5 题）、`docs/lessons/lesson-06.md` |
| 7 | 评估体系 | ✅ | **H1~H5 全落地**：`core/evaluation/`（`golden_test_set.ts` 双轨 ground truth（chunk id ∪ 文件名）/ `eval_runner.ts`（检索 → `EvalCase` → 指标 + `eval.*` 埋点 + `useRerank` 开关）/ `composite_evaluator.ts`（并行汇总，同名指标 fail-fast）/ `thresholds.ts`（`evaluateThresholds` + 默认 0.9/0.8/0.85））；`CustomEvaluator` 补 **`ndcg`**（二值相关性 NDCG@K）；`libs/evaluator/llm_judge_evaluator.ts`（自研 LLM-as-judge：`context_precision`，替代 ragas，含 `config/prompts/context_judge.txt`）；`settings.evaluation.{thresholds, backends: llm_judge}`；`scripts/evaluate.ts`（`pnpm evaluate`，退出码 0/1/2 + `trace_type: 'evaluation'` 落盘）；真语料门控 `tests/e2e/recall.test.ts`（`RUN_EVAL_TESTS=1`，`golden` 集合 13 条 → **hit_rate 1.0000 / mrr 0.9038 / ndcg 0.9010**） → `pnpm test` **69 files（63 passed / 6 skipped）/ 864 tests（855 passed / 9 skipped）**、typecheck 0 错 | `docs/INTERVIEW_QA.md` 课 7（5 题）、`docs/lessons/lesson-07.md` |
| 8 | Dashboard（选做） | ✅ | **切片 1~8 全落地（阶段 G1~G6 + H4 + 课 6 欠的 F5）**：**F5 `on_progress`**（`IngestionProgress{stage,current,total}`；`ingest(input,{onProgress})` 每阶段 0→total，`emitProgress` 旁路不抛；`BatchProcessor.process(chunks,trace,{onStart,onBatch})` 批数由它自己报）；**trace 可视图数据**（`TraceContext` 可 `meta` + `setMeta` 浅合并、没设就没这个键；`core/trace/rank_snapshot.ts` 截断 10 条 + 6 位小数；`dense.query.top` / `sparse.score.top` / `fusion.top` / `rerank.rank.{before,after}`；三处 trace 建点补 meta（query / ingestion / evaluation 含 metrics+verdict））；**G2 `DocumentManager`**（跨 4 存储 list/detail/delete/stats，依赖 `Pick<…>` 结构化子集；`SQLiteIntegrityChecker` 补 `listDocuments` / `removeRecord`；**不改 VectorStore 契约**，chunk 名册来自 BM25 + doc_id 前缀；删除返回部分成功 `DeleteResult`）；**dashboard 服务层**（`TraceService` 流式读 jsonl 容错+倒序+最新 N 条+stats；`ConfigService` 白名单脱敏配置卡；不加 DataService）；**评估装配抽出** `core/evaluation/evaluate_run.ts`（`runEvaluation` + `buildEvaluators` + `metricSummary`，CLI 与 Dashboard 共用）；**HTTP 层**（`node:http` 正则路由 12 条 + zod 校验 + 统一错误体 400/404/405/413/500 + 静态托管；`JobRegistry` 内存任务表「起任务+轮询」；`createLocalBackend` 懒造客户端；**只绑 127.0.0.1**）；**`pnpm dashboard` CLI**（退出码 0/1/2，`--port/--host/--settings/--no-static`）；**React + Ant Design 六页面**（`web/`：总览 / 数据浏览器 / Ingestion 管理 / Ingestion 追踪 / Query 追踪 / 评估面板；`web/src/lib/trace.ts` 纯函数 `waterfallLayout` / `rankDiff` 有单测；手写瀑布图；`pnpm web:build` → dist 1.1MB） → `pnpm test` **78 files（72 passed / 6 skipped）/ 969 tests（960 passed / 9 skipped）**、`pnpm typecheck` 0 错、`pnpm typecheck:web` 0 错；真机烟测（ollama 配置档）：overview 五张卡（API Key 未配置）/ local 8 篇 110 chunk / 真实文档与 query trace / 未知路径 404；**切片 10 ✅ 浏览器上传 PDF**（`POST /api/uploads` 原始字节流 + `UploadService` 流式落盘/sha256/扩展名白名单/上限 413 + `ingestion.paths.uploads_dir`（带 default）+ Ingestion 页上传入口；真机 5.29MB PDF → 传 → 摄取 2.66s 成功；`pnpm test` **79 files / 993 tests**）；**切片 11 ✅ 修两个真机 bug**（上传入口加 `CollectionPicker` 可选集合、默认值不再写死 `docs` 改取第一个已有集合；job 状态搬到模块单例 `jobStore` + `useSyncExternalStore`（按 kind 分槽 / generation 守卫 / sessionStorage 刷新接上）+ 头部 `JobIndicator` 常驻进度与完成 toast；`pnpm test` **80 files / 1007 tests**） | `docs/INTERVIEW_QA.md` 课 8（8 题）、`docs/lessons/lesson-08.md` |
| 9 | Agent Client（加分） | ⬜ | — | — |

> **课 8 补丁（2027-01-02 · 会话 17，4 个 commit + 1 个文档 commit）**：用户反馈的两件事已修 ——
> ① **「Sparse 召回永远 0」是真 bug**：dense 查一张表（全集合）/ sparse 每集合一个 JSON 文件，而
> `collection` 是可选参数 → 不传就跳过稀疏路。修法：`BM25Indexer.listCollections()` +
> `SparseRetriever.retrieveAll()`（fan-out 所有集合，**按名次 RRF 合并**—— 跨集合 BM25 分数量纲不可比）
> + `hybrid.recall` 改走它 + `sparse.skip`（`reason` 四档）让空因可见；
> ② **Query 追踪页显示文件名 + 点开文档详情**：`GET /api/chunks/resolve`（轻量反查，不取正文）+
> `DocumentDetailDrawer` 抽成公共组件（高亮命中块）。
> 详见 `docs/lessons/lesson-08.md` 第十一节、`docs/INTERVIEW_QA.md` 课 8 Q9/Q10、`docs/SESSION_LOG.md` 会话 17。
> 当前 `pnpm test`：**80 files（74 passed / 6 skipped）/ 1038 tests（1029 passed / 9 skipped）**。

