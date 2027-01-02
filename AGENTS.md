# AGENTS.md — 本仓库的「长期记忆」

> 任何**新会话**开工前按顺序读：本文件 → `LEARNING_PLAN.md` 第 7 节（进度表）→ `docs/INTERVIEW_QA.md`（已覆盖的面试点）→ `docs/SESSION_LOG.md` 最后 1 条（上次结论与下一步）。

## 1. 项目背景（一句话）

用 **TypeScript** 从 0 重写 `DEV_SPEC.md` 描述的 RAG + MCP 服务，作为**前端转型 Agent 开发**的学习 / 面试项目。
目标不是功能对齐 Python 原版，而是：**讲得清原理 · 写得出代码 · 答得上高频面试题**。

- 学习总纲（顺序、取舍、协作节奏）：`LEARNING_PLAN.md`
- 设计与验收标准（原文 Python 绑定）：`DEV_SPEC.md`
- 面试题库（每课 3~5 题，答案落到自己的代码）：`docs/INTERVIEW_QA.md`
- 会话交接日志：`docs/SESSION_LOG.md`
- 每课学习总结（代码位置 + 面试题速览）：`docs/lessons/lesson-XX.md`
- 推送远程 & 打包运行：`docs/GIT_AND_RELEASE.md`
- **编码设计规范（skills，已纳入版本管理）**：`.claude/skills/auto-coder/references/`
  - `02-features`（特性边界）、`04-testing`（TDD + 分层）、`05-architecture`（目录 / 模块 / 数据契约）= **规范**
  - `06-schedule` = 课 0~8 任务级排期（与 `LEARNING_PLAN.md` §7 同步，冲突时以 §7 为准）
  - `03-tech-stack` = 原 Python 选型快照（TS 选型看 `LEARNING_PLAN.md` §5）
  - 可用技能：`auto-coder`（按 spec 自动推进一课）、`qa-tester`（按证据把 QA 记录写进 `docs/QA_PROGRESS.md`）

## 2. 当前状态

| 项 | 值 |
|---|---|
| 最近提交 | `git log --oneline -1`（课 8 收口摘要见 `docs/SESSION_LOG.md` → 会话 13） |
| 已完成 | 课 0 ✅（工程骨架 + Settings + logger + main）→ 课 1 ✅（stdio MCP Server）→ 课 2 ✅（Libs 可插拔层 B1~B7）→ **课 3 ✅（Ingestion 管线 C1~C15：types + trace + tokenizer / sqlite + 完整性幂等 / loader（unpdf + 图片落盘）/ chunker / transform（去噪·元数据·图片描述）/ encoder（dense·sparse·分批）/ storage（BM25·VectorUpserter·ImageStorage）/ pipeline 编排 / `pnpm ingest` CLI）** → **课 4 ✅（检索链路 D1~D7：QueryProcessor / `RetrievalResult` + DenseRetriever / `bm25_scorer`（Lucene 恒正 IDF + k1/b）+ SparseRetriever / `fusion`（RRF） / `hybrid_search`（并行 + 单路降级 + metadata 后置过滤）/ `CoreReranker`（fallback）/ `createQueryEngine` + `pnpm query` CLI）** → **课 5 ✅（MCP 工具收口 E3~E5：`query_knowledge_hub` 真链路 = `createQueryEngine` + `ResponseBuilder` + `CitationGenerator` / `list_collections`（sqlite 历史聚合）/ `get_document_summary`（`doc_id` → 历史 → BM25 chunk 名册 → chunk metadata），E6 多模态**明确不做**；真机/真库 e2e 全部门控）** → **课 6 ✅（可观测性 Trace F1~F4：`TraceContext` 增强 = `elapsedMs` / `total_elapsed_ms` / `summarize()` / **`AsyncLocalStorage` 父子 span**（`span_id` / `parent_span_id` / `depth` / `started_ms`）+ `measure` 支持结果驱动 data；`observability/jsonl.ts` + `core/trace/trace_collector.ts`（旁路不抛 / 自动 `finish` / `WeakSet` 幂等）；F3 Query 补 `query_processing` / `hybrid.recall` / `fusion`；F4 pipeline 三出口 collect + 工厂按 settings 造 collector；`pnpm query` 始终建 trace + 落盘；MCP 响应带 `structuredContent.trace_id`；F5 `on_progress` 留给课 8）** → **课 7 ✅（评估体系 H1~H5：`core/evaluation/golden_test_set.ts`（**双轨 ground truth**：`expected_chunk_ids` ∪ `expected_sources` 文件名）/ `eval_runner.ts`（检索 → `EvalCase` → 指标，`useRerank` 开关 + `eval.*` 埋点）/ `composite_evaluator.ts`（并行汇总 + 同名指标 fail-fast）/ `thresholds.ts`（`evaluateThresholds` 纯函数，默认 0.9/0.8/0.85）；`CustomEvaluator` 补 **`ndcg`**；`libs/evaluator/llm_judge_evaluator.ts`（自研 LLM-as-judge：`context_precision`，替代 ragas）；`settings.evaluation.thresholds` + `backends` 加 `llm_judge`；`pnpm evaluate` CLI（退出码 0/1/2 + `trace_type: 'evaluation'` 落盘）；真语料门控 `tests/e2e/recall.test.ts`（`RUN_EVAL_TESTS=1`，`golden` 集合 13 条 → hit_rate 1.0 / mrr 0.9038 / ndcg 0.9010）** → **课 8 ✅（Dashboard G1~G6 + H4 + F5：F5 `on_progress`（`emitProgress` 旁路不抛 + `BatchProcessor.{onStart,onBatch}`）/ trace `meta` + `rankSnapshot`（`dense.query.top` / `sparse.score.top` / `fusion.top` / `rerank.rank.{before,after}`）/ `DocumentManager`（跨 4 存储 list·detail·delete·stats，不改 VectorStore 契约）/ `TraceService` / `ConfigService`（白名单脱敏）/ `runEvaluation` 抽出共用 / `node:http` 12 条路由 + `JobRegistry`（job+轮询）+ 只绑 127.0.0.1 / `pnpm dashboard` / React 19 + Ant Design 6 六页面（`web/`，独立 tsconfig））** |
| 下一课 | 课 9 · **Agent Client（加分，DEV_SPEC 第 7 章）**：TS 写 tool-calling 循环调自己的 MCP Server（Fake LLM 也能测） |
| 进度唯一来源 | `LEARNING_PLAN.md` 第 7 节（本文件不重复维护状态） |

## 3. 技术约定

| 约定 | 说明 |
|---|---|
| 语言 / 运行 | TypeScript（strict）+ Node 24 ESM（`"type": "module"`） |
| 包管理器 | **pnpm**（`packageManager: pnpm@10.32.1`），勿用 npm/yarn |
| 路径别名 | `@/` = `src/`，`tsconfig.json` 的 `paths` 与 `vitest.config.ts` 的 `resolve.alias` **必须同时改** |
| 配置 | 只有 `src/core/settings.ts` 读 `config/settings.yaml`；类型用 `z.infer<typeof SettingsSchema>` 推导 |
| 日志 | 一律 `process.stderr`（stdout 只留给 MCP 的 JSON-RPC，见课 1） |
| 目录 | 规划对齐 `DEV_SPEC.md` 5.2（TS 版把 `.py` 换成 `.ts`），但**目录随课按需新建**：不预建未实现的空目录、不用 `.gitkeep` 占位 |
| 测试 | `tests/unit|integration|e2e/*.test.ts`（对应 spec 的 `test_*.py`）；三层 + fixtures |
| 依赖版本 | 见 `LEARNING_PLAN.md` 第 5 节（实测版本 + Node 要求） |

## 4. 常用命令（在仓库根目录）

```bash
pnpm install
pnpm dev           # tsx src/cli.ts（开发运行；课 1 后换成 MCP Server）
pnpm test          # vitest run
pnpm test:unit     # 只跑单测
pnpm typecheck     # tsc --noEmit
pnpm build         # tsup -> dist/index.js（打包）
pnpm start         # node dist/index.js（跑打包产物）
pnpm link --global # 全局命令 modular-rag-mcp
```

> 若 `run_commands` 的 cwd 与 VS Code 终端不一致（Cline 常见），用 `pnpm --dir <仓库绝对路径> ...`。

## 5. 协作协议（每节课固定 5 步）

1. **原理**：中文 + 用前端熟悉的类比讲清「为什么存在、代价是什么」
2. **契约**：先定 TS `interface` / `zod` schema，不写实现
3. **测试**：先写失败测试（vitest），把验收标准写死
4. **实现**：最小可用切片，讲关键行；**不要一次性甩整个模块**
5. **复盘**：更新 `LEARNING_PLAN.md` 第 7 节 → 追加 `docs/INTERVIEW_QA.md` 本课 3~5 题 → 追加 `docs/SESSION_LOG.md` → `git commit`
   - **commit 规范**：类型用英文缩写（`feat` / `fix` / `docs` / `chore` / `test` / `refactor`），**描述用中文**，如 `feat: 新增 MCP Server 最小实现`、`fix: 修正配置缺失时的错误提示`

## 6. 决策记录（ADR 简表，后续决策继续往下加）

| 日期 | 决策 | 原因 |
|---|---|---|
| 2026-12-27 | 新建独立仓库 `MODULAR-RAG-MCP-SERVER-TS` 做 TS 版，**原 Python 仓库不动** | 学习目的，原仓库可随时对照 |
| 2026-12-27 | 包管理器 pnpm 10.32.1 | 用户指定 |
| 2026-12-27 | 全局 `~/.npmrc` 的 registry 由旧公司内网源改为 `https://registry.npmjs.org/` | 旧地址已失效，安装全部卡死 |
| 2026-12-27 | 只做「必做」课 0~6；Dashboard（课 7）用 React 轻量版；Ragas 换自研指标 | 面试核心优先，拒绝 100% 复刻 |
| 2026-12-27 | `vector_store.backend` 按 spec 3.3.5（原 Python 实现叫 `provider`） | 跟随 spec |
| 2026-12-27 | `rerank` 独立成 section（而不放在 `retrieval.rerank_backend`） | 便于课 4 工厂按 section 路由 |
| 2026-12-27 | 用 `validateSettings(raw)` 代替 `validate_settings(settings)` | zod 是 parse 即校验；职责等价 |
| 2026-12-27 | 测试文件 `config-loading.test.ts` ↔ spec `test_config_loading.py` | TS/vitest 命名约定 |
| 2026-12-27 | 删除所有未实现的占位空目录与 21 个 `.gitkeep`，**目录实现到哪建到哪**（`logs/`、`data/`、`cache/` 等运行时目录由代码需要时自行创建） | 课 0 实际只用到 `src/core`、`src/observability`、`tests/unit`；预建 20+ 空目录纯噪音 |
| 2027-01-01 | 抽象用 **`abstract class`**（不是纯 `interface`） | 能放共享实现（`BaseEmbedding.embedOne`、`BaseSplitter.isEmpty`）与基类构造器统一校验（chunk_size/overlap）；TS 结构化类型让测试 Fake 天然兼容 |
| 2027-01-01 | 工厂 = **纯函数 + 可注入 `ProviderRegistry`**（不是 `XxxFactory` 静态类，也不是模块级单例） | 测试注入 Fake 表不污染生产表（vitest 同进程）；未知 provider 一律抛错、不静默兜底 |
| 2027-01-01 | 工厂统一 **async**、只吃**子配置段**（`settings.llm` / `settings.embedding` / `settings.ingestion`） | 真实后端初始化有 IO（lancedb、读 prompt）；测试不必拼完整 Settings |
| 2027-01-01 | Libs 层**参数名与 `config/settings.yaml` 同名**（snake_case，如 `max_tokens`）；函数名/局部变量仍 camelCase | 同一概念不出现两个名字（课 2 被 tsc `TS2561` 抓过一次 `maxTokens` vs `max_tokens`） |
| 2027-01-01 | Azure 下 `settings.llm.model` / `settings.embedding.model` **即部署名** | Azure 靠部署名定位模型，不额外造 `deployment_name` 字段 |
| 2027-01-01 | provider 差异收敛在**工厂阶段**，`chat()/embed()` 逻辑只写一份 | `OpenAICompatibleLLM/Embedding` 接收注入的 `OpenAI`/`AzureOpenAI` client；Ollama 协议不同单独实现，但共用 `libs/ollama_http.ts` |
| 2027-01-01 | 错误分两类 + 统一脱敏出口 | `ProviderConfigError`（构造期 fail-fast） / `ProviderCallError`（运行期，带 provider + status）；`describeProviderError()` 把 api_key 抹成 `***` |
| 2027-01-01 | Splitter 的配置段是 **`settings.ingestion`**、选型键是 **`cfg.splitter`** | 六个组件里唯一「配置段名 ≠ 组件名」（没有单独的 `splitter:` 段） |
| 2027-01-01 | 代码块保护用**占位符先藏后放**，并接受「含代码块的 chunk 超 chunk_size」 | `@langchain/textsplitters` JS 版 markdown 分隔符**不含 `"\n# "`** 且**无围栏意识**（实测）；补 `'\n# '` + 占位符，代价写成契约第 3 条的显式例外并有测试钉住 |
| 2027-01-01 | **第三方库行为：先看安装版本的源码 + 最小实验，再采信文档/AI 结论** | 同一库 Python 与 JS 实现不同（Python 分隔符可是正则；JS 会转义成字面量） |
| 2027-01-01 | 凭据与模板分离：`config/settings.yaml`（**模板**，入库）+ `config/settings.local.yaml`（**本地覆盖**，gitignore）；`loadSettings()` 深合并后统一 zod 校验（`{ withLocal: false }` 可关） | 真实 api_key 不该进版本库；且模板一改，「读真实配置」的测试会连带变红（踩过 3 处：config-loading / llm-factory / embedding-factory / splitter-factory）——这类测试只能断言「按配置值路由/透传」，不能断言具体取值 |
| 2027-01-01 | 需要网络的测试一律**门控**：`describe.skipIf(!process.env.RUN_MODEL_TESTS)`（cross-encoder 真模型）/ `RUN_LLM_TESTS`（真 LLM rerank）/ `RUN_EMBEDDING_TESTS`（真 embedding） | 默认 `pnpm test` 必须秒过、不联网、不花钱；真机验证单独跑 |
| 2027-01-01 | cross-encoder 默认 `dtype: 'q8'`（~23MB）+ 支持 `endpoint`（镜像）/ `localModelPath`（离线）；`HF_ENDPOINT` 也认 | 库默认 fp32 是 ~90MB；且 transformers.js 的 `env.remoteHost` **不读任何环境变量**，镜像必须显式设。本机已把权重放 `data/models/Xenova/ms-marco-MiniLM-L-6-v2/`（`data/` 忽略，不入库） |
| 2027-01-01 | VectorStore 契约对外给 `distance` + `score` 两个字段，`scoreOf()` 只在基类换算；LanceDB 侧：`collection_name` = **表名**、metadata 存 **`metadata_json` 字符串列**、懒建表、`mergeInsert` 做幂等 upsert | 后端只能给距离；metadata 不定结构不锁 schema（代价：课 4 再加过滤）；LanceDB 只有 table 概念 |
| 2027-01-01 | LanceDB **维度不一致静默 pad `null`** → 自己从 `table.schema()` 解析 `FixedSizeList[n]` 记住维度、写前拦截 | 实测往 3 维表写 2 维不报错、读回 `[1,0,null]`，等查询才炸太晚；有测试断言「报错 + count 不变」 |
| 2027-01-01 | Reranker 工厂的注册表吃**上下文对象** `{cfg,llm,promptTemplate,scorer,…}`（不是 `cfg`）；Reranker **只排序不截断**；解析失败抛 `LibsError` | llm 后端跨配置段（要 `settings.llm` 造的 BaseLLM + prompt 文件），而 creator 只吃一个参数；回退与 `top_k` 截断属课 4 `CoreReranker`（D6） |
| 2027-01-01 | Evaluator 用**批量签名** `evaluate(cases, options?)`；不支持的 metric 抛 `LibsError`；工厂 `createEvaluators()` 按 `evaluation.backends`（数组）返回数组、全有或全无 | hit_rate/MRR 是集合平均（聚合放 libs）；`faithfulness` 要 LLM-as-judge → 属 ragas/课 6；spec 的单条签名等价于 `evaluate([oneCase])` |
| 2027-01-01 | 第三方 embedding 走 **`provider: openai` + `base_url`**（如硅基流动 `https://api.siliconflow.cn/v1`，模型 `BAAI/bge-m3`，1024 维）；`RUN_EMBEDDING_TESTS=1` 门控真机测试 | DeepSeek 官方**没有** embeddings 接口；本机没 ollama/docker；`openai_embedding` 的 `baseURL = cfg.base_url ?? 默认`，零改码接入 OpenAI 兼容平台 |
| 2027-01-01 | embedding 真机测试断言「**几乎同向**（cosine > 0.999）」而不是 `toEqual` | 实测 bge-m3 同文本两次调用元素级抖动 ~3e-4（batch 3→1、服务端浮点顺序）；对检索来说同向就够 |
| 2027-01-01 | C11 **IDF 照 spec 原式** `ln((N−df+0.5)/(df+0.5))`（`df > N/2` 时为负，小语料几乎全负）+ 测试把确切数值与「负值」都钉住 | spec 是契约；负权重只在打分（课 4 D3）时才会咬人，届时若要恒正可换 Lucene 版 `ln(1+…)`，改的是打分不是索引格式 |
| 2027-01-01 | C11 索引 = 单文件 `{bm25_dir}/{collection}.json`（人可读可 diff），**tmp + rename 原子写**；`upsert` 先按 `chunk_id` 摘旧 postings 再整体重算 N/df/avgdl/idf | 不维护「增量计数器」：计数一旦漂移是静默错分，重算是 O(postings) 毫秒级；半截 JSON 会让 `load` 直接炸 |
| 2027-01-01 | **`terms` 的校验不走 `z.record`**，改 `Object.entries` + `Object.fromEntries` 重建 | 实测 zod 4.6.7 的 `z.record` 会把 `__proto__` 键**丢掉**（内部赋值触发原型 setter）；语料里的代码文档真会含这个词 |
| 2027-01-01 | C12 **幂等主键复用 C4 的 `chunk.id`**（不再 hash `source_path+chunk_index+content_hash[:8]`） | C4 的 id 就是这三样拼的，再 hash 只是换马甲，还让课 4「按 id 反查 chunk」多绕一层 |
| 2027-01-01 | C12 metadata **压平**：标量同名保留 / 非标量 → `{key}_json` / `undefined` 跳过；**先全部转换再写** | VectorStore 的 metadata 只吃标量（课 2 契约 4）；「半成功」的库最难查 |
| 2027-01-01 | C13 **只管登记**（字节由 C3 `PdfLoader` 写到 `images_dir/{collection}/…`）；单类 `SQLiteImageStorage`（不造抽象层）；`pathFor` 只给目录约定 | spec 没说要换后端（C2 抽抽象是因为 spec 明说可能换 Redis/PG）；表结构照 spec 原样抄，它是契约不是实现细节 |
| 2027-01-01 | C11/C12/C13 都提供**孤儿清理钩子**（`removeByChunkIds` / `deleteByDocHash` / store 的 `deleteByIds`），但是否调用留给 C14 决定 | 先把手边的刀磨好，削不削（文档变更后清旧块）属于 pipeline 的策略 |
| 2027-01-01 | `collection` 名走 `assertCollectionName`（`[A-Za-z0-9][A-Za-z0-9._-]*`，禁 `..`） | 它被拼进文件路径（`bm25/{collection}.json`、`images/{collection}/`），而来源是 CLI/工具参数 → 路径穿越 |
| 2027-01-01 | C14 幂等检查放**最前面**（算完 SHA256 就决定 skip），`force` 才重跑；`skipped` 的 `chunk_count` 读历史而不是 0 | embedding 按 token 计费，跳过必须发生在编码之前；历史里已经记着上次切了多少块 |
| 2027-01-01 | C14 阶段失败 → `markFailed` + 抛 `IngestionError{stage}`（`load/split/transform/encode/store`）；**只有最后才 markSuccess** | `shouldSkip` 只在 success 时为真 → 失败必须能重试；带 stage 的异常让排障第一句就能问「哪一段坏了」 |
| 2027-01-01 | C14 `createIngestionPipeline(settings, deps?)` **按需造客户端**：embedding/vector store 必造，LLM 只在 `use_llm` 为真时造，Vision 只在 `image_captioning.enabled` 时造 | 别让「没配 api_key」挡住不需要它的路径（默认配置里 LLM/Vision 都是关的） |
| 2027-01-01 | C14 **v1 不做孤儿清理**（文档变了会留旧 chunk id）；钩子（`removeByChunkIds`/`deleteByDocHash`）已备好，等课 4 有「按 metadata 查」的接口再决定 | 清理需要「按 source_path 反查旧 chunk_id」，而 `BaseVectorStore` 目前只有按 id 查；宁可不删，不能瞎删 |
| 2027-01-01 | C15 CLI 逻辑全在 `runIngestCli(argv, deps)`（返回退出码、不调 `process.exit`），底部才判断「是不是被直接执行」 | e2e 要能注入 Fake embedding / 内存向量库（不联网不花钱），同时命令行真跑不受影响 |
| 2027-01-01 | C15 退出码有语义：`0` 全成功 / `1` 有文件失败（continue 其余）/ `2` 参数或配置错；目录展开**过滤**未知扩展名，显式传的文件**不过滤** | 批量摄取坏一个不能全崩；目录里的 `.DS_Store` 不该刷一屏报错，但用户点名的文件要给出「已支持列表」的明确错误 |
| 2027-01-01 | **DeepSeek 也能当 vision 后端**：`vision.provider: openai` + `base_url: https://api.deepseek.com` + `model: deepseek-flash`（官方能力表里只有 flash 有 Vision，`deepseek-v4-pro` 不支持） | 官方是 OpenAI 兼容格式（`content` parts + `image_url` data URI），与 `libs/vision/openai_vision_llm.ts` 零改码兼容；省一把新 key |
| 2027-01-01 | `vision.max_tokens` 用 DeepSeek 时**必须明显大于 512**（实测 2048 够）：默认思考模式会吃光输出预算 → `content` 空串 | 实测同一张图：512 打满 `completionTokens=512`、content 仅 85 字（有时直接空）；2048 → 680 tokens、149 字完整。空内容会被 C7 记成「Vision LLM 返回空内容」+ `has_unprocessed_images`（降级正确，不崩） |
| 2027-01-01 | 门控测试里的图片夹具**必须能被服务端严格解码**：`tests/integration/vision-model.test.ts` 的 1×1 PNG 原串 IDAT 校验和错 → 被 DeepSeek 400 拒；已换成按规范现算的合法 PNG | 门控测试默认不跑，坏夹具能躺很久；`zlib.decompress` 报 `incorrect data check` 是这次的判据 |
| 2027-01-01 | 课 4 D1：**不做停用词表**、**不抛「关键词为空」的错**、**filters 里数组要单独挡** | `minLength=2` + 丢纯数字已挡掉大部分噪声；词表要靠评估（课 6）支撑；`typeof [] === 'object'` 不挡会让「过滤静默失效」（比报错难查十倍） |
| 2027-01-01 | BM25 打分用 **Lucene 恒正 IDF** `ln(1+(N−df+0.5)/(df+0.5))`，**只改打分侧不动索引格式**（C11 索引里的 `idf` 字段弃用） | spec 原式在 `df>N/2` 时为负（小语料几乎必然）→ 排序反常；索引格式是课 3 契约（测试钉着原式的确切数值与负值），改它要重建全部索引 |
| 2027-01-01 | `settings.retrieval.k1=1.2` / `b=0.75` 进配置（带默认值，非必填） | 调参是课 6 评估的日常动作；它们是「调参」不是「选型」，所以给默认 |
| 2027-01-01 | D5 过滤用 **chunk metadata 里的 `collection`**（切片 4.3 在 pipeline 盖戳，B 方案），并接受「chunk id 不含 collection → 同一文件跨集合会覆盖」的代价（测试写明） | dense 命中全表、sparse 只查单集合，没有这个字段就无从「按集合过滤」；改 id 会动课 3 的幂等语义 |
| 2027-01-01 | 检索编排的**降级用 `Promise.allSettled`**；两路都失败才抛 `LibsError`（消息带两侧错因）；过滤顺序固定「融合 → 过滤 → 截断」 | `all` 是一崩全崩；过滤在截断之后会在「滤掉第一名」时白返空结果（有测试钉住） |
| 2027-01-01 | `CoreReranker` 返回 **`RerankOutcome{results, fallback, fallback_reason?, backend}`** 而不是裸数组；**超时也算回退**（`timeoutMs` 是构造参数，settings 里暂无此字段）；`top_k` 截断在 core 层 | 不标记 fallback 等于故障隐形；LLM rerank 串在用户请求路径上，慢 30s 就是整个检索慢 30s；libs 契约是「只排序不截断」 |
| 2027-01-01 | `fusion_algorithm` 只实现 `rrf`，出现其它值 **fail-fast 抛错**，不写没数据支撑的 `weighted_sum` | 没实现的分支静默降级 = 骗调用方；等课 6 有指标了再落地 |
| 2027-01-01 | `pnpm query` 退出码 **0 有命中 / 1 检索失败或 0 命中 / 2 参数或配置错**；结果 JSON Lines 走 stdout、诊断走 stderr，`--verbose` 打 `TraceContext` | 与 C15 ingest 同一套语义；「0 命中」给 1 才能被脚本判断（stderr 同时提示先 `pnpm ingest`） |
| 2027-01-01 | 查询链路装配放 `createQueryEngine(settings, deps)`（与 `createIngestionPipeline` 对称） | 「哪个配置造哪个对象」是领域知识，写在脚本里下一个调用方（MCP 工具 / 课 6 评估）就得抄一遍 |
| 2027-01-01 | **已知上限（课 4 复盘）**：metadata 过滤只在**融合之后**做 → 过滤选择性很高时（如 `doc_type=pdf` 仅占 1%）会浪费候选、可能不足 `top_k` 甚至 0 命中 | 下推需要改课 2 契约（`VectorQueryOptions` 加 `filter`）+ LanceDB 把 `collection`/`doc_type` 提升为列（**不能**对 `metadata_json` 做子串 LIKE）+ Fake/契约测试同步；`applyMetadataFilters` 永远保留做兜底。已排到**课 5 之后**再动（详见 `docs/lessons/lesson-04.md` 第五节） |

| 2027-01-01 | MCP 工具 = **外壳**：handler 只做「解参数 → 调依赖 → 转响应」，依赖走 `deps` 注入；`settingsPath` 从 `main.ts` → `registerBuiltinTools` 一路透传 | 单测不联网不花钱；服务器与工具必须读同一份配置（e2e 离线配置靠这个生效） |
| 2027-01-01 | 懒加载统一用 `createLazyProvider`（`src/core/lazy.ts`），**缓存 promise** 而不是缓存结果 | 并发的首个请求共享同一次构建（缓存结果会造两套客户端）；失败也缓存 → 不反复重试慢初始化 |
| 2027-01-01 | 错误三分档：`-32602` 参数错 / `-32603` 内部失败（消息「…失败：原因」+ `cause`）/ **`isError: true` 表示业务答案**（E5 的 `not_found`） | 把 `not_found` 抛成协议错误会让 Agent 以为服务坏了而重试同一个调用 |
| 2027-01-01 | 响应两份**同源**（`content` Markdown + `structuredContent`）；citation 编号 = citations 下标；来源 `source_path` → `title` → 「未知来源」三级兜底 | 模型读到 `[3]` 而 citations 只有 2 条这种错位，比少一个字段更难查 |
| 2027-01-01 | E4 的**集合注册表 = sqlite 摄取历史**（`listCollectionStats`；`document_count` 只数 `success`，`skipped` 也算成功） | 历史表同时有集合名 / 文档数 / 最近时间；扫 `bm25_dir` 只得名字，LanceDB 只有一张表。代价：只删 sqlite 会让集合隐身 |
| 2027-01-01 | E5 的 `doc_id` = **`sha256(文件)[:16]`**（= chunk id 前缀），用 `substr(file_hash,1,16)` 反查；顺手兼容传 chunk_id（`normalizeDocId`） | C3 契约已经定了；Agent 常把 citations 里的 chunk_id 当文档 id 传 |
| 2027-01-01 | E5 **没有文档级摘要**：v1 = 首块（`chunk_index` 最小）的 `summary` + 各块 `tags_json` 合并去重（≤10） | C6 的 title/summary 是按 chunk 生成的；不在检索路径上再加一次 LLM 调用 |
| 2027-01-01 | E5 枚举 chunk 用 `BM25Indexer.listChunkIds`（倒排 postings 当名册），**不给 `BaseVectorStore` 加「列 id」** | 改契约要同步 Fake + 契约测试 + LanceDB 实现；代价：没进 BM25 的 chunk 看不见（那时仍用历史信息返回，标题退回文件名） |
| 2027-01-01 | 门控测试四档：`RUN_LLM_TESTS` / `RUN_EMBEDDING_TESTS` / `RUN_MCP_QUERY_TESTS`（真机检索）/ `RUN_MCP_CORPUS_TESTS`（真 `data/` 库） | 默认 `pnpm test` 必须秒过、离线、不花钱；真机与真库各自单独跑 |
| 2027-01-01 | **E6 多模态返回不做**（`[IMAGE: id]` → base64 塞进响应） | 响应会从几 KB 涨到几百 KB，多数 MCP Client 也不渲染；等课 8 Dashboard 真要展示图片时再落地 |
| 2027-01-02 | 课 6：父子 span 用 **`AsyncLocalStorage`（`node:async_hooks`）**，不用实例级栈、也不给调用点加 `parent` 参数 | 栈是单点的：`Promise.allSettled` 并行时 dense 压栈后 await、sparse 压栈会把父认成 dense（错）；ALS 挂在异步上下文上天然并行安全，也是 OTel JS 的做法；`measure()` 签名不变（20+ 调用方零改动） |
| 2027-01-02 | `TraceStage` 新增必填 `span_id` / `parent_span_id` / `depth`（+可选 `started_ms`）；`TraceDict` 新增 `total_elapsed_ms`（未 `finish` 时 `null`） | 无 `started_ms` 画不出并行瀑布图；`total_elapsed_ms` 未结束就报数是编数据。全仓库只有 `trace_context.ts` 构造 `TraceStage`，加必填字段不破任何调用方 |
| 2027-01-02 | 时间字段**保留 `created_at`**（对齐 spec 的 `started_at` 只记在 lesson-06） | 课 3 契约 + 已有测试 + `IngestionResult.trace` + query-cli e2e 都在用；改名收益为零、破坏面不小 |
| 2027-01-02 | 落盘 = `observability/jsonl.ts`（`appendJsonl`）+ `core/trace/trace_collector.ts`（`createTraceCollector`）；**F2 的 JSONFormatter 等价物是课 0 就有的 JSON Lines logger**，本次只补「文件落盘」 | 职责分层：`jsonl` 只管写（失败照抛）、collector 管「要不要写 / 写失败只 warn」。jsonl 而非 sqlite/数组：append-only 抗崩 + 可 `jq` |
| 2027-01-02 | **Collector 是旁路**：`collect()` 内部 catch 一切 → `warn` → 返回 `false`，**永不抛**；自己补 `finish()`；`WeakSet<TraceContext>` 幂等；`trace_enabled:false` → 一条都不写 | 可观测性不能成为故障源（磁盘满不该让检索变 `-32603`）；三条出口都调 collect 也不会重复写 |
| 2027-01-02 | **`measure` 第三参支持「结果驱动 data」**（`(result) => Record`） | 「融合后剩几条 / 过滤后剩几条」只能事后知道；抛错时不调 builder（不留半截假数据） |
| 2027-01-02 | F3 埋点**不重命名既有的 `dense.*` / `sparse.*` / `rerank.rank`**，只补 `query_processing` / `hybrid.recall`（父 span）/ `fusion`；spec 的 5 段口径用「父子 + 映射表」对齐 | 改名要动课 4 的 6 条断言与 lesson-04 契约；`hybrid.recall` 让并行的两路在瀑布图上并排而非首尾相接 |
| 2027-01-02 | F4 埋点**不改 `encode` / `store` 的名字**（spec 叫 embed / upsert）；`IngestionPipelineOptions.collector` 默认 `undefined` = 不落盘，生产由 `createIngestionPipeline` 按 `settings.observability` 造 | `IngestionError.stage` union + 3 处测试 + lesson-03 契约；单测/集成测试不传 collector → 绝不往仓库 `logs/` 写垃圾 |
| 2027-01-02 | `pnpm query` 的 trace**始终创建**（`--verbose` 只决定「要不要打 stderr」）；落盘由 collector 按配置决定 | 课 4 时「不 verbose 就没 trace」= 线上出事没法查；`--verbose` 额外打 `{"trace_summary": …}` |
| 2027-01-02 | MCP `trace_id` **只进 `structuredContent`，不进 Markdown 正文**；`trace_id` 与「有没有落盘」无关（禁用/collector 挂了照给） | 正文给模型/人读、id 给程序排障；不动课 5 的正文断言；排障至少能问「这次请求 id 是 xxx」 |
| 2027-01-02 | **F5 `on_progress` 课 6 不做**（`LEARNING_PLAN` 课 6 是 F1~F4） | 它是课 8 Dashboard G4 进度条的前置，届时和页面一起做才有验证场景 |
| 2027-01-02 | 测试里的 trace 路径**一律指 tmpdir**（`ingestion-pipeline` / `data-ingestion` / `query-cli` 三处 settings 覆盖 `trace_file`） | 默认 `./logs/traces.jsonl` 会污染仓库（虽已 gitignore），且让 e2e 不 hermetic |
| 2027-01-02 | 课 7 编排层落 **`src/core/evaluation/`**（不是 spec 写的 `src/observability/evaluation/`） | 本仓库 `observability` = 旁路（日志/trace）；评估要跑检索、可能花钱，属编排，与 `core/query_engine/` 对齐。`libs/evaluator/` 仍只放可插拔后端 |
| 2027-01-02 | golden set ground truth **双轨**：`expected_chunk_ids` ∪ `expected_sources`（文件名）；命中判定两轨取并集 | chunk id 是 `{doc_id}_{index}_{hash8}`，改 `chunk_size` 就全变 → 写死 id 的 golden set 一调参就全红（噪音不是回归）；文件名稳定 |
| 2027-01-02 | 双轨**在 `EvalRunner` 里投影**（期望文件命中的 `chunk_id` 并入 `expectedIds`），**不动 `libs/evaluator` 的 `EvalCase` 契约**；0 命中时兜 `source:<名>` 占位 | 改契约要动夹具 + CustomEvaluator + 将来后端；占位是为了不触发「`expectedIds` 空 → 抛错」（那是「样本没 ground truth」，不是「0 命中」） |
| 2027-01-02 | 课 7 补 **`ndcg`**（二值相关性；K 未传 = 返回条数；IDCG 按 `min(|相关|,K)` 截断） | 4.3 L1216 的三条检索达标线里，hit_rate / mrr 都对「其余相关项的位置」不敏感，只有 NDCG 看整个排序 |
| 2027-01-02 | 阈值进 **`settings.evaluation.thresholds`**（默认值单一来源 = `DEFAULT_EVAL_THRESHOLDS`）；`evaluateThresholds` 纯函数：`>=` 语义 / `missing` 即不通过 / 非门控指标不算失败 | 调阈值是评估日常动作（同 `k1/b`）；「配了阈值却没算那个指标」= 闸门没关上，不能默认放行 |
| 2027-01-02 | H1「Ragas」→ 自研 **`llm_judge`** 后端，只做 `context_precision`；`ragas` / `deepeval` 枚举保留但**不注册**（fail-fast） | TS 无 Ragas 等价物（`LEARNING_PLAN §4`）；`faithfulness` / `answer_relevancy` 要评「生成的答案」，而本链路不生成答案 → 不做并写清。枚举保留 = 配了会报错而不是静默跳过 |
| 2027-01-02 | `EvalCase` 新增**可选** `retrievedTexts`；`LlmJudgeEvaluator`：一条样本一次 chat、片段编号、`extractJsonBody` + zod、漏评当不相关、幻觉 index 忽略、解析失败抛 `LibsError`、空召回 0 调用 | 判相关性必须看正文；LLM 输出按不可信输入处理（同课 2 LLMReranker）；「评出来不相关(0)」与「没评成(抛错)」不能混 |
| 2027-01-02 | `CompositeEvaluator` 在 core 层（不是 libs），但它**继承 `BaseEvaluator`** → 跑同一份契约夹具；并行 `Promise.all`、子 evaluator 抛错整体抛、同名指标冲突抛 `LibsError`；空数组构造期 fail-fast | 组合不是新后端；半份报告会被读成「都评过了」；同名 `hit_rate` 分不清来源 |
| 2027-01-02 | `pnpm evaluate` 退出码 **0 通过 / 1 阈值未达标或评估失败 / 2 参数、配置或 golden set 读不了**；stdout 一行 JSON、stderr 人读小结；trace **成功与失败都 collect**（`trace_type: 'evaluation'`）；只有 `backends` 含 `llm_judge` 才造 LLM | 与 C15 ingest / D7 query 同一套语义（CI 能 `if pnpm evaluate; then`）；按需造客户端避免为没配的 key 报错 |
| 2027-01-02 | 真语料门控 **`RUN_EVAL_TESTS=1`**（`tests/e2e/recall.test.ts`）：`golden` 集合 = `docs/lessons/*.md` 摄取（93 chunk / 1841 term），13 条样本，阈值读配置 | 要真 embedding（花钱）+ 真 `data/`（gitignored）→ 默认 `pnpm test` 必须秒过、离线、不花钱（同 `RUN_MCP_CORPUS_TESTS`） |
| 2027-01-02 | `golden` 集合摄取时**关掉 LLM 精炼**（用临时 settings 文件改 `ingestion.*.use_llm: false`） | 本地 `settings.local.yaml` 开着 `use_llm`（课 3 真机验证留下的），LLM 调用 16s/次会拖死摄取；评估语料不需要精炼 |
| 2027-01-02 | 本地模型闭环走**独立配置档** `config/settings.ollama.yaml`（入库、无凭据）+ 独立数据根 `data/local/` + trace `logs/traces.local.jsonl` | 两个 embedding（云端 bge-m3 / 本地 bge-m3）**不能混在一张 LanceDB 表里**；`ingestion_history.db` 的幂等键是文件 hash，混用会让本地集合被「跳过」。单独一份配置档也让 `settings.local.yaml`（云端 key）原样保留 |
| 2027-01-02 | Ollama 模型：`bge-m3`（embedding 1024 维）+ `qwen2.5:7b`（LLM）；本地档 `rerank.backend: llm` | 与云端 embedding 同模型同维度；7B 非思考型，中文够用；本地跑 LLM 精排不要钱，解析失败已有 `fallback` 兜底 |
| 2027-01-02 | **`ollama pull` 被 Clash fake-IP 挡住**（`redirect target not allowed: … resolves to non-public 198.18.0.58`）→ 起一个「走 HTTP 代理的临时 `ollama serve`」（`OLLAMA_HOST=127.0.0.1:11499` + `HTTPS_PROXY`）用 `/api/pull` 拉，模型目录 `~/.ollama/models` 与 11434 共享 | 代理必须挂在 **server 进程**上（CLI 只是把请求发给 server）；写进 `docs/LOCAL_MODEL.md` 第 2 节，换机器/换代理软件还会遇到 |
| 2027-01-02 | 课 8 落位 **`src/dashboard/{services,server,jobs.ts}` + 根 `web/`**（不是 spec 的 `src/observability/dashboard/`） | `observability` = 旁路（日志/trace）；Dashboard 会跑摄取/评估/删数据 = 编排（同课 7 的先例）；`web/` 独立 tsconfig 避免 DOM 类型污染 Node 侧 |
| 2027-01-02 | HTTP 用 **`node:http` + 正则路由**，不引 express/fastify；**默认只绑 `127.0.0.1`** | 12 条路由、零中间件、零鉴权；面板能花钱/删数据，安全靠「不暴露」而不是「先不设防」 |
| 2027-01-02 | 长任务 = **job + 轮询**（`JobRegistry` 内存表，`MAX_JOBS=50`，800ms 一轮），不用 SSE | 断线无状态（刷新照样能拿进度）；代价：进程重启丢历史（写进已知上限） |
| 2027-01-02 | **`start()` 不 await** 任务体，失败写 `status:'failed'` + `error` | HTTP 层没人在等它；不这样会变成 unhandled rejection |
| 2027-01-02 | 删除跨 4 存储**不抛异常**，返回 `DeleteResult{…, errors[], complete}`；并区分「幂等没得删（complete=true）」与「该删却找不到 chunk（complete=false）」 | 4 个存储不是事务；页面要能说清「删了哪些 / 哪儿没删掉」，而不是只给一个 500 |
| 2027-01-02 | 删 chunk **不改 `BaseVectorStore` 契约**（延续课 5 E5）：`BM25Indexer.listChunkIds` + `doc_id` 前缀 → `deleteByIds`；新增 `SQLiteIntegrityChecker.{listDocuments,removeRecord}`（按 `substr(file_hash,1,16)`） | 改契约要动 Fake + 契约测试 + LanceDB 实现；代价：没进 BM25 的 chunk 删不掉 |
| 2027-01-02 | 配置卡 **白名单取值**（`describeConfig` 只抄要显示的字段），只回「API Key 已配置/未配置」 | 黑名单式脱敏漏一个字段 = 泄露；白名单漏了 = 少显示一行（方向相反，选安全的那边） |
| 2027-01-02 | `TraceContext` 加**可选** `meta` + `setMeta()`（浅合并）；**没设就没有这个键** | 列表页要「是哪次问句/哪个文件」，stage data 里只有计数；可选保证课 6 老 trace 形状与断言不变 |
| 2027-01-02 | 排名快照 `rankSnapshot()`：**保序 + 截断 10 条 + 6 位小数 + 只留 id/score**；`dense.query.top` / `sparse.score.top` / `fusion.top` / `rerank.rank.{before,after}` | 页面要顺序才能画 Dense/Sparse 对比与 Rerank 前后；截断是因为 jsonl append-only 的「文件一直长」上限（课 6 已记） |
| 2027-01-02 | **不改 stage 名字**（`dense.*` / `sparse.*` / `rerank.rank` 保持） | 改名要动课 6 的 6 条断言与 lesson-06 的「5 段口径 ↔ 段名」映射 |
| 2027-01-02 | `rerank.rank` 用**结果驱动 data**（builder）：回退时整段 data 都没有，页面用 `fusion.top` 当 before | 同课 6 契约「builder 抛错不调、不留半截假数据」 |
| 2027-01-02 | `runEvaluation` / `buildEvaluators` / `metricSummary` 抽到 **`core/evaluation/evaluate_run.ts`**，CLI 与 Dashboard 共用 | 否则「评估面板的指标」和 `pnpm evaluate` 会出现两套口径；trace 在两边都保证落（失败也落） |
| 2027-01-02 | **不加 `DataService`**（spec G3 的那层） | `DocumentManager` 已经封装了 Chroma/ImageStorage 读取，再加一层纯转发没价值（面试可讲「砍掉了哪一层」） |
| 2027-01-02 | 前端引 **Ant Design 6 + `@ant-design/icons`**（用户要求企业级中后台风格）；**不引** router（`location.hash`）与图表库（手写瀑布图） | 表格/抽屉/进度条/描述列表是现成轮子；6 页路由与 `left%/width%` 色块自己写更可控；antd peer 是 `react >= 18`，React 19 直接可用 |
| 2027-01-02 | 前端**逻辑下沉到 `web/src/lib/*.ts` 纯函数**（`waterfallLayout` / `rankDiff` / `progressPercent`）+ node 环境 vitest | 页面手验（spec 也是手动验证），而「条画歪了、名次算反了」只有单测抓得住；不引 jsdom |
| 2027-01-02 | 已知上限（课 8）：评估无 per-case 进度 / 删除非事务 / 无鉴权 / antd 全量 1.1MB 未分包（**「无浏览器上传」已在切片 10 补上**） | 都写进 `docs/lessons/lesson-08.md` 第六节，面试可以主动讲取舍 |
| 2027-01-02 | 浏览器上传用**原始字节流**：`POST /api/uploads?filename=x.pdf`，body 就是 `File`（`fetch(url,{body:file})`）；**不用 multipart**（Node 无内置解析器）、**不用 base64 JSON**（+33% 体积） | 零依赖 + 流式；代价：一次一个文件（文件名走 query/头，非 ASCII 必须编码） |
| 2027-01-02 | **上传只落盘、摄取仍走 `POST /api/ingest {path}`**（两个接口；页面合成「上传并摄取」按钮） | 复用 F5 进度 / 幂等跳过 / 任务轮询；传坏了能单独重试，不用重传 5MB |
| 2027-01-02 | 上传安全四条：文件名不入路径（落盘 `{sha256 前12位}-{净化 basename}`，兜底断言 `dirname(finalPath) === dir`）/ 扩展名白名单 = `supportedExtensions()` / 边读边计数（超限删 `.tmp` + 413 + `req.resume()`）/ sha256 前缀内容寻址（同名同内容幂等） | 穿越在结构上不存在；白名单把「解析不了的文件」拦在花钱之前 |
| 2027-01-02 | 新增 `ingestion.paths.uploads_dir`（默认 `./data/uploads`，**zod 带 default** 所以老配置不破）；`UploadService` 构造里 `resolve(dir)` | 真机烟测踩过：配置写相对路径 `./data/uploads`，`join` 规范化掉 `./` 后 `startsWith(dir)` 恒 false → 上传永远 400。**别用 `startsWith` 判越界**（同前缀兄弟目录也放行） |
| 2027-01-02 | 长任务状态搬出组件：**模块单例 `jobStore`（`web/src/lib/jobStore.ts`）+ `useSyncExternalStore`**，按 `kind` 分槽；`useJob(kind)` 只是薄包装 | 用户报「切路由进度条消失」：job 存在组件 `useState` + 轮询在 `useEffect` → 切路由=卸载，状态与定时器一起没。任务生命周期比页面渲染长，就不该住在组件里。不引 zustand：一个快照+通知 40 行够 |
| 2027-01-02 | `getSnapshot()` **必须引用稳定**：状态是不可变 record，只替换被改的那个 kind 槽位 | `useSyncExternalStore` 靠引用比对决定重渲染；引用每次都新 → 死循环。另一个 kind 保持原引用 → 另一页不白重渲染（有测试钉住） |
| 2027-01-02 | store 加 **generation 守卫**（重起任务后丢弃旧任务迟到响应；旧任务若还在 `launch()` 就被顶掉则**根本不 fetch**）；`sessionStorage` 记 job_id 支持刷新接上（已结束/服务端重启过 → 不显示陈旧结果、静默清 key） | 迟到响应覆盖新状态是这类自研 store 的经典坑；刷新后显示旧结果会弹假「摄取完成」 |
| 2027-01-02 | 新增 `web/src/components/JobIndicator.tsx`：头部常驻「谁在跑 + 百分比 + 阶段 + 查看」；**完成/失败 toast 收敛到这里**（按 `${id}:${status}` 去重），页面 effect 只留数据刷新 | 页面没挂载时也该收到提示；原来 toast 在页面里 → 切走就收不到、也没地方显示进度 |
| 2027-01-02 | 前端**默认值不写死**（`collection` 初始 `''` → 加载后取第一个已有集合兜一次，`defaultedRef` 防重复兜；空则禁用提交）；集合选择器抽 `CollectionPicker` 两张卡片共用同一 state | 用户报「上传默认进 docs 且没得选」：`useState('docs')` 会在用户不知情时**新建集合**；默认值不该产生看不见的副作用 |
| 2027-01-02 | `llm` 段新增**可选** `think: boolean`（目前只有 ollama 后端用）：写进 `/api/chat` **顶层**（不是 `options`），**没配就不发这个键** | qwen3/deepseek-r1 默认先思考：实测 qwen3:32b 同一问题开思考 **25s**（思考吃满 `num_predict`、正文截断）→ `think:false` **2s**。本链路四个 LLM 调用点（精炼/元数据/精排 JSON/LLM-judge）要「快 + 能解析」；不配就发的等价物是「改所有非思考模型的行为」，不能那么干 |
| 2027-01-02 | 本地档 `config/settings.ollama.yaml` 的 LLM 换成 **`qwen3:32b` + `think: false`**（原来写的 `qwen2.5:7b` 已不在 `ollama list` 里） | 模型没了 → 任何 LLM 调用都是 `model not found`；32B 在这台机器上 `tg ≈ 15 t/s`（`llama-server print_timing`），所以精炼（要吐整段正文）慢、生成短 JSON 的元数据/精排可接受 |
| 2027-01-02 | 本地档 `chunk_refiner.use_llm` / `metadata_enricher.use_llm` **保持 false**，只在注释里写清「开了以后每个 chunk 一次 chat + 实测耗时」 | 32B 上精炼一块要十几到几十秒，100 chunk 的语料就是一个小时级任务；默认必须快，慢是显式选择 |
| 2027-01-02 | **无 collection 时稀疏路不再跳过**：`BM25Indexer.listCollections()`（索引目录才是事实来源）+ `SparseRetriever.retrieveAll()` fan-out + `HybridSearch.retrieveSparse` 改走它 | 用户报「Sparse 召回一直 0」：dense 查一张表（全集合）、sparse 每集合一个 JSON 文件，而 MCP 的 `collection` 是可选参数 → 不传就永远只有语义路。`data/db/bm25/` 里明明有 `corpus.json`/`golden.json` 却一个都没读 |
| 2027-01-02 | **跨集合的稀疏候选按名次合并**（`mergeRankedLists`，RRF `k = retrieval.rrf_k`），**不按分数混排**；trace 的 `sparse.score.data` 记 `merged_by: 'rrf-rank'` + `collection_count` + `hit_collections` | 每个集合的 N / avgdl / df 各算各的 → BM25 分数**跨集合量纲不可比**；合并后是 RRF 分（≈0.01 量级），必须标出来，否则页面会拿它跟 dense 分数比大小 |
| 2027-01-02 | `SparseRetrieverLike.retrieveAll` 设为**必选**接口方法（不是可选）；`tests/integration/hybrid-search.test.ts` 那条「没有 collection → 跳过稀疏路」改成「走 retrieveAll」 | 可选方法 = 替身忘记实现时静默退化，这次 bug 会换个地方重演；旧测试钉的是**被改掉的旧契约**，要跟着改并写进 ADR |
| 2027-01-02 | 稀疏路空的时候补一段 0ms 的 `sparse.skip` 段（`reason`：`no_keywords` / `no_index` / `no_match` / `no_store_record`），前端 `sparseEmptyText()` 按 reason 给文案；**有命中不写这一段** | 原来页面只有一句「这一路没有召回（或没有排名快照）」→ 分不清没索引 / 没关键词 / 没命中，**可观测性缺失把真 bug 伪装成了正常现象** |
| 2027-01-02 | **不把 `file_path` 写进 trace**：新增轻量批量反查 `GET /api/chunks/resolve?ids=…`（`DocumentManager.resolveChunks`：`chunk_id` 第一段 = `doc_id` → 复用 `listHistoryByDocId`），只回 `{chunk_id, doc_id, file_path, collection, chunk_index}` | trace 快照只有 `chunk_id + score` 是课 8 契约（jsonl append-only，10 条×4 段×几十字节会让文件涨 3~5 倍）；也不能拿 `/api/documents/:docId` 当文件名接口（它会拉整篇 chunk 正文 + 图片，20 行表格变几十次重查询） |
| 2027-01-02 | 前端 `useChunkRefs`：key = **去重排序后的 id 串**（一条 trace 只发一次请求）+ 失败静默降级成空 Map + `cancelled` 守卫；反查没回来时 `docIdOfChunkId()` 本地解析兜底 | 反查挂了只该让文件名显示「未知来源」，不能把整个 trace 页打崩；点 `chunk_id` 开抽屉不该依赖反查是否成功 |
| 2027-01-02 | `DocumentDetailDrawer` 从 `DataBrowserPage` 抽成**公共组件**（`web/src/components/`），加可选 `highlightChunkId`（高亮 + `scrollIntoView`） | 两个页面都要「点一条 → 右侧看文档详情」，留两份实现必然漂移（恰好是课 8 之前一直没抽的那处重复） |
| 2027-01-02 | **复习 / 面试资料全部改为 TS 口径**（`.claude/skills/project-review/references/question_bank.md` **75 题** + `interview-prep` 三件套 + `resume-writer` 亮点清单）；Python 版只作「原设计 → 我们换成了什么」的对比出现 | 这些 skill 是从原 Python 仓库搬来的，答案要点全是 MarkItDown / Chroma / pickle / Ragas / Streamlit / pytest —— 「项目做完了开始复习」时会直接把面试口径讲错。**题号与题目刻意不动**，好让 `review_progress.md`（已做完 1-01）继续有效。顺手改正旧的统计口径：题库实为 **75 题**（原写 71 题、第 2 章 18 题）—— 第 2 章实际 22 题；难度分布逐章重算为 ⭐17 / ⭐⭐41 / ⭐⭐⭐17；方向 3 题池实为 **65 道**（原写 55）；预置参考答案实为 **14 段**（原写 12） |
| 2027-01-02 | **实践踩坑沉淀为单一事实源** `.claude/skills/project-review/references/pitfalls.md`（**44 条**：现象 → 根因 → 修法 → 一句话讲法 → 对应题号，6 组 A~F，末尾 Top 6 必背 + 已知上限），并从 4 处接入：question_bank **附录索引**、project_knowledge **模块十（12 条 + 面试官「往哪一刀切」）**、report_template 第 **15** 段预置答案 `a-踩坑`、resume 亮点 **11** | 用户提问「实践中的问题与解法能不能也融进文档」——踩坑是最能证明「真做过」的素材（`docs/SESSION_LOG.md` 会话 1~18 + ADR 表里全是真事）。**踩坑放一份、不放三份**（放三份就会有 3 个版本，跟课 2 那次「配置取值写进断言」一样的漂移问题），其余文档只做索引/精选。**不动任何题池题量**（骰子规则按题量算），只加附录与模块 |
| 2027-01-02 | 用户已删掉 `.gitignore` 里的 `.claude/` 与 `.github/` 两行 → 本次把 `project-review/` 与 `interview-prep/` 两个 skill 目录**一并入库**（此前从未被 git 跟踪） | 与「skills 纳入版本管理」的 ADR 一致；否则换机器克隆仓库后，复习题库会退回 Python 版 |
| 2027-01-02 | **删除 `.github/skills/`**（旧 Python 期 skill 副本，34 个文件；它**从未被 git 跟踪**，所以删除本身不产生 diff，只有这份文档提交） | 仓库里同时存在两套 skill 必然漂移（`.github/skills` 里 auto-coder / qa-tester / resume-writer / skill-creator 与 `.claude/skills` 重复且更旧，还缺 project-review / interview-prep）。**唯一副本 `package` / `project-learner` / `setup` 已先备份到 `/tmp/github_skills_backup`**；删前确认仓库内无活跃引用（`.claude/skills/**/*.md` 0 命中）。现在只保留一套：`.claude/skills/` |

## 7. 环境注意

- Node **v24.14.0**；`promptfoo`（选做评估）要求 ≥24.15，用到时再升级。
- pnpm 10 默认拦截依赖 build scripts（`esbuild@0.28.2` 被忽略，目前不影响 vitest；报错时 `pnpm approve-builds`）。
- `DEV_SPEC.md` 里 7 个 `✅` 是**原项目**的进度标记，不代表本仓库进度；本仓库进度只看 `LEARNING_PLAN.md` 第 7 节。
- 本机 Ollama 0.40.26 + 已装 `bge-m3`（embedding 1024 维）/ `qwen3:32b`（LLM，思考型 → 配置里 `llm.think: false`；`qwen2.5:7b` 已卸载）。**系统代理是 Clash（127.0.0.1:7897，fake-IP 模式）**：
  `ollama pull` 会因 SSRF 校验报 `redirect target not allowed … non-public 198.18.0.x`，拉模型要用「走代理的临时 `ollama serve` + `/api/pull`」，见 `docs/LOCAL_MODEL.md` 第 2 节。
- `run_commands` 的 shell 集成仍坏（exit 130 + 回放旧屏），且工具会向前台进程发 SIGINT：长任务要用
  `nohup sh /tmp/x.sh > /tmp/out.txt 2>&1 & disown`，且脚本里加 `trap '' INT`，结果用 `read_files` 读 `/tmp/out.txt`。
