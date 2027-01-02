# 项目技术亮点清单（Modular RAG MCP Server）

> 从 DEV_SPEC 与源码提炼，供简历编写时按需选取。每个亮点附带"简历话术方向"和"可量化角度"。

---

## 亮点 1：多阶段混合检索架构（Hybrid Search + Rerank，TypeScript 自研）

**技术要点**：
- 设计并实现"粗排召回 → 精排重排"两段式检索：`src/core/query_engine/`
- 粗排并行两路：Dense（`@lancedb/lancedb` cosine 向量检索）+ Sparse（**自研 BM25**：Lucene 恒正 IDF + `k1=1.2` / `b=0.75` 可配），`Promise.allSettled` 并行 + **单路失败降级**
- RRF 融合（只看排名不看分数，量纲不可比）：`score = Σ 1/(k + rank)`，`k` 走配置；同分按 `chunk_id` 定序保证可复现
- 精排三后端可插拔：`cross_encoder`（本地 ONNX，`ms-marco-MiniLM-L-6-v2` q8，离线 112ms）/ `llm`（一次 chat 打分，候选 ≤20，五重容错）/ `none`
- **Graceful Fallback**：`CoreReranker` 返回 `{results, fallback, fallback_reason, backend}`，失败/超时回退融合顺序并打 warn
- 无 collection 时稀疏路 fan-out 全部集合索引、**按名次 RRF 合并**（跨集合 BM25 分数不可比）

**简历话术方向**：
- "设计并实现 Hybrid Search 混合检索引擎：自研 BM25 稀疏检索 + LanceDB 稠密检索并行召回，RRF 融合，单路故障自动降级"
- "实现两段式精排（本地 Cross-Encoder / LLM Reranker 可插拔），失败或超时回退融合排序，保证可用性"
- "用自研评估闭环验证：13 条 golden 样本上 hit_rate 1.00 / MRR 0.90 / NDCG 0.90，全部达标"

**可量化角度**：hit_rate / MRR / NDCG、内网 embedding 延迟 ~290ms vs 本地 BM25 ~28ms、精排前后 Top-1 变化、端到端查询延迟（~312ms）

---

## 亮点 2：全链路可插拔架构（abstract class + 纯函数工厂 + 注册表）

**技术要点**：
- 为 LLM / Embedding / Splitter / VectorStore / Reranker / Evaluator（+ Loader / Vision）定义统一 **`abstract class` 基类**（能放共享实现：`embedOne` / `toRanked` / `scoreOf` / `validateRecords` / `transformEach`）
- **纯函数工厂 + 可注入 `ProviderRegistry`**（不是单例/静态类）：测试注入 Fake 表不污染生产表；**未注册的 provider 一律抛错**、不静默兜底
- 配置驱动：`settings.yaml`（模板入库）+ `settings.local.yaml`（本地覆盖，gitignore）**深合并** + zod 统一校验；还有整档切换的本地模型配置 `settings.ollama.yaml`
- LLM：`openai`（DeepSeek 复用同一实现 + base_url）/ `azure`（部署名）/ `ollama`（协议不同单独实现，共用 `ollama_http.ts`）
- Embedding：`openai`（+ base_url，如硅基流动 `bge-m3` 1024 维）/ `azure` / `ollama`
- 向量库：`lancedb`（`@lancedb/lancedb`，TS 原生 + 可内嵌）；Reranker：`none` / `cross_encoder` / `llm`
- 错误分层 + 脱敏出口：`ProviderConfigError`（构造期 fail-fast）/ `ProviderCallError`（运行期），`describeProviderError()` 把 api_key 抹成 `***`

**简历话术方向**：
- "设计全链路可插拔架构：抽象基类 + 纯函数工厂 + 可注入注册表 + zod 配置校验，改配置即可零代码切换 LLM / embedding / 向量库 / 精排后端"
- "支持云端（OpenAI 兼容 / Azure）与本地 Ollama 双配置档无损切换（本地档数据根隔离，避免向量空间混用）"

**可量化角度**：6 类组件 / 10+ 个可切换后端、新增 Provider 只需 3 处改动（上层零改动）、配置切换零代码

---

## 亮点 3：智能数据摄取流水线（Ingestion Pipeline，TypeScript）

**技术要点**：
- 自研六阶段流水线：`integrity → load → split → transform → encode → store`（`src/ingestion/pipeline.ts`）
- PDF 解析用 **`unpdf`**（纯 JS）+ 自写启发式 Markdown 化；图片落盘 + `[IMAGE: id]` 占位符（抽图失败只 warn，降级）
- 切分用 `@langchain/textsplitters` 递归字符，**自己补了 `'\n# '` 分隔符与代码块占位符保护**（实测 JS 版行为与 Python 版不同）
- Transform 三个增强（**开关默认关**，按成本决定）：`ChunkRefiner`（规则去噪 → 可选 LLM 精炼）/ `MetadataEnricher`（title/summary/tags）/ `ImageCaptioner`（Vision）；不变量：数量顺序不变、单块失败保原文
- **三层幂等**：`sha256` 文件哈希 + `(file_hash, collection)` 主键（`shouldSkip` 只在 success，且**在 embedding 之前**）+ chunk id 含内容哈希 `{doc_id}_{index:04d}_{hash8}` + 写入端 upsert
- 失败可重试：`IngestionError{stage}`（`load/split/transform/encode/store`）+ `markFailed`，**`markSuccess` 只在最后**
- 双路编码：Dense（`bge-m3` 1024 维，分批 `BatchProcessor`）+ Sparse（只产 tf / doc_length，语料级 N / df / avgdl 归 `BM25Indexer`）；BM25 索引单文件 JSON + tmp/rename 原子写

**简历话术方向**：
- "设计并实现模块化摄取流水线（解析 → 切分 → LLM 增强 → 双路向量化 → 幂等落库），支持按集合隔离与失败可重试"
- "实现文件哈希 + 内容哈希的幂等机制：重复摄取在调用 embedding 前即跳过，避免按 token 计费的重复开销"
- "自研 Vision LLM 图片描述通路（可选开关），把「搜文出图」复用到纯文本检索链路上"

**可量化角度**：文档数 / chunk 数 / 跳过率 / 端到端摄取耗时（实测 8 chunk 不到 1 秒、含 9 张图的 PDF 2.66s）/ embedding 调用次数（幂等前后对比）

---

## 亮点 4：MCP 协议集成（Model Context Protocol）

**技术要点**：
- 遵循 MCP 协议（JSON-RPC 2.0 + **Stdio Transport**），用官方 TS SDK `@modelcontextprotocol/sdk` 实现知识检索 Server
- 暴露 3 个标准 Tool：`query_knowledge_hub`（`query` / `top_k?` / `collection?` / `filters?`）/ `list_collections` / `get_document_summary`（`doc_id`）
- 支持 Copilot、Claude Desktop 等 MCP Client 即插即用（stdio 零端口零鉴权，隐私不出本机）
- **引用透明**：`content[0]` Markdown（带 `[n]`）+ `structuredContent{citations, trace_id}` 两份**同源**；citation 编号 = 数组下标，来源三级兜底
- 错误分三档：参数错 `-32602` / 内部失败 `-32603` / **业务答案用 `isError: true`**（如 `not_found`）
- 一份 zod schema 三用：`safeParse` 校验 + `z.infer` 类型 + `z.toJSONSchema` 进 `tools/list`
- 已知取舍：E6 多模态（Base64 图片）明确不做（响应膨胀 + 多数 Client 不渲染）

**简历话术方向**：
- "基于 MCP 标准实现知识检索 Server（stdio），支持 Copilot / Claude Desktop 直接调用私有知识库"
- "实现引用透明的结构化响应：Markdown 与 structuredContent 同源、编号一一对应，并回传 trace_id 便于排障"

**可量化角度**：3 个 Tool / 12 条 Dashboard HTTP 路由、工具调用成功率、端到端响应延迟

---

## 亮点 5：多模态图像处理（Image-to-Text）

**技术要点**：
- 采用 Image-to-Text 策略，**复用纯文本 RAG 链路**实现多模态检索（不引 CLIP / 多模态向量库）
- Loader（`unpdf`）抽 PDF 图片落盘 `images_dir/{collection}/`，正文插 `[IMAGE: id]` 占位符，metadata 记 `images[{id,path,offset}]`，`SQLiteImageStorage` 登记
- Transform 阶段 `image_captioner` 调 **Vision LLM**（`libs/vision/*`，OpenAI 兼容，DeepSeek flash 也能当后端）生成描述写回 Chunk 正文 → 进 embedding 与 BM25
- 开关化：`image_captioning.enabled` 默认关，**按需才造 Vision 客户端**（不配 key 的路径不会被挡）
- 检索命中含图 chunk：正文可见 `[IMAGE: id]`、metadata 有路径；**v1 不返回 base64 图片**（响应膨胀 + Client 不渲染，E6 明确砍）

**简历话术方向**：
- "设计 Image-to-Text 多模态方案：Vision LLM 生成图片语义描述注入检索链路，复用文本检索即实现「搜文出图」，无需引入多模态向量库"
- "图片走占位符 + metadata 两张皮：文本里看得见、程序里找得到；并用开关把多模态成本变成可选项"

**可量化角度**：处理图片数（实测 5.29MB PDF 抽出 9 张图 / 2 chunk）、描述长度、图片相关查询命中率

---

## 亮点 6：全链路可观测性 + 可视化平台（Node + React）

**技术要点**：
- 三类 trace：`query` / `ingestion` / `evaluation`；`TraceContext` 显式传参 + **`AsyncLocalStorage` 父子 span**（`span_id` / `parent_span_id` / `depth` / `started_ms`）→ 并行两路在瀑布图上并排
- 落盘 `logs/traces.jsonl`（append-only、可 `jq`）；`TraceCollector` **旁路不抛**（写不进 trace 不能让检索变 `-32603`）、`WeakSet` 幂等、可一键关；MCP 响应回传 `structuredContent.trace_id`
- 排名快照 `rankSnapshot`（保序 + 截断 10 条 + 6 位小数）：`dense.query.top` / `sparse.score.top` / `fusion.top` / `rerank.rank.{before,after}`
- 平台：**`node:http` + 12 条正则路由**（无框架）+ `JobRegistry`「起任务 + 800ms 轮询」（断线无状态，不用 SSE）+ zod 校验 + 统一错误体；**只绑 `127.0.0.1`**、无鉴权（写进已知上限）
- 前端 **React 19 + Ant Design 6** 六页（总览 / 数据浏览器 / Ingestion 管理（含浏览器上传）/ Ingestion 追踪 / Query 追踪 / 评估面板）；不引 router（`location.hash`）与图表库（手写瀑布图：`left%/width%`）
- 前端工程实践：可视化逻辑下沉纯函数（`waterfallLayout` / `rankDiff` / `sparseEmptyText`）有 vitest 单测；长任务状态放**模块单例 `jobStore` + `useSyncExternalStore`**（`getSnapshot` 引用稳定 + generation 守卫 + sessionStorage 刷新接上）
- 脱敏：配置卡 **白名单取值**，只回「API Key 已配置/未配置」

**简历话术方向**：
- "构建白盒化追踪体系：显式 TraceContext + AsyncLocalStorage 父子 span + jsonl 落盘，服务端与 MCP 响应都回传 trace_id，线上 bad case 可凭一个 id 回查瀑布图"
- "用 node:http + React/Ant Design 自建六页管理平台：摄取上传、进度轮询、文档详情抽屉、两路召回对比与精排前后名次变化"

**可量化角度**：追踪覆盖阶段数（query 8 段 / ingestion 6 段）、12 条 HTTP 路由、6 个页面、1038 个测试单测覆盖前端纯函数

---

## 亮点 7：自研评估闭环（替代 Ragas）

**技术要点**：
- **自研指标**（不依赖第三方评估框架）：`hit_rate`（能不能找到）/ `mrr`（第一个排第几）/ `ndcg`（整个排序好不好，二值相关性）→ `src/libs/evaluator/custom_evaluator.ts`
- **LLM-as-judge**：`LlmJudgeEvaluator` 只做 `context_precision`（问题 + k 片段逐条判相关，分值 = 相关数 / k），LLM 输出按不可信输入处理（剥围栏 + zod + 漏评当不相关 + 幻觉 index 忽略 + 解析失败抛错）
- **坚决不评什么**：`faithfulness` / `answer_relevancy` 要评「生成的答案」，而本链路不生成答案 → 不做（配了会 fail-fast）
- **双轨 ground truth**：`expected_chunk_ids` ∪ `expected_sources`（文件名），在 `EvalRunner` 里投影，不改 `EvalCase` 契约 → 改 `chunk_size` 不至于让 golden set 全红
- **阈值门控**：`settings.evaluation.thresholds`（0.9 / 0.8 / 0.85）+ `evaluateThresholds` 纯函数（`>=` 语义；配了阈值但缺该指标 = 不通过）
- `CompositeEvaluator` 并行汇总（同名指标冲突 fail-fast）；`pnpm evaluate` 退出码 0/1/2 可进 CI；评估也留 trace（`trace_type: 'evaluation'`，失败也落）

**简历话术方向**：
- "建立自研评估闭环：hit_rate / MRR / NDCG + LLM-as-judge 的 context_precision，配置化阈值门控，`pnpm evaluate` 直接给 CI 退出码"
- "用双轨 ground truth 解决 chunk_id 随参数漂移的问题，让回归分数只反映真实退化"

**可量化角度**：3 个无 LLM 指标 + 1 个 judge 指标、13 条 golden 样本、真机 hit_rate 1.0000 / MRR 0.9038 / NDCG 0.9010、阈值 0.9 / 0.8 / 0.85

---

## 亮点 8：文档生命周期管理（DocumentManager + 上传）

**技术要点**：
- `DocumentManager` 独立于 Pipeline，负责跨 **4 个存储** 的协调操作（`src/ingestion/document_manager.ts`）：list / detail / delete / stats / resolveChunks
- 删除：LanceDB `deleteByIds` + BM25 `removeByChunkIds` + 图片登记与文件 + sqlite `removeRecord`（**不改 VectorStore 契约**：chunk 名册来自 `BM25Indexer.listChunkIds` + doc_id 前缀）；**返回部分成功** `DeleteResult{…, errors[], complete}`
- 进度：`ingest(input, { onProgress })` 报 `{stage, current, total}`，`emitProgress` **旁路不抛**；批数由 `BatchProcessor` 报（唯一真相）
- 浏览器上传：`POST /api/uploads?filename=x.pdf` **原始字节流**（不用 multipart/base64），`{sha12}-{净化 basename}` 内容寻址 + 扩展名白名单 + 边读边计数超限 413 + 目录越界断言；**上传与摄取两个接口**（传坏了能单独重试）
- 轻量反查 `resolveChunks`：`chunk_id` 第一段 = `doc_id` → 查历史拿 `file_path`，给追踪页显示文件名（不取正文）

**简历话术方向**：
- "实现跨 4 存储的文档生命周期管理：非事务场景下返回部分成功结果，把「哪几处没删掉」显式暴露给上层"
- "实现浏览器上传：原始字节流 + 内容寻址落盘 + 扩展名白名单 + 流式限流，上传与摄取解耦"

**可量化角度**：4 个存储协调、上传限流（默认 50MB）、删除 4 处计数（实测 vector 2 / bm25 2 / images 9 / history 1, complete=true）

---

## 亮点 9：工程化实践（TypeScript / Node 24）

**技术要点**：
- **测试**：vitest 三层（unit / integration / e2e）+ 契约夹具（`runVectorStoreContract` 等：内存 Fake 与真 LanceDB 跑同一份断言）；`pnpm test` = **80 files / 1038 tests（1029 passed / 9 skipped）**，默认离线秒过
- **不联网也能测真请求形状**：注入 `FetchLike` 桩记录 + 回放（而不是 `vi.mock` 整个库）；真机/真语料一律 `RUN_*_TESTS` 门控（MODEL / LLM / EMBEDDING / MCP_QUERY / MCP_CORPUS / EVAL）；测试路径全部指 tmpdir
- **配置**：`settings.yaml`（模板）+ `settings.local.yaml`（本地覆盖，gitignore）深合并 + zod 单点校验；`settings.ollama.yaml` 本地模型档（数据根隔离）
- **持久化 Local-First**：`node:sqlite`（Node 24 内置，WAL + busy_timeout）+ LanceDB 内嵌 + BM25 单文件 JSON，`pnpm install` 即可跑
- **Prompt 外置** `config/prompts/*.txt`（输出格式说明留在代码里的 `OUTPUT_FORMAT_HINT`）
- **工程纪律**：日志一律 stderr（stdout 只给 MCP 帧）；README/ADR 表（`AGENTS.md` §6）+ 每课 `docs/lessons/lesson-XX.md` + 会话日志；`pnpm typecheck` / `typecheck:web` 双 tsconfig 零错
- **真机验证驱动**：`pnpm ingest` / `pnpm query` / `pnpm evaluate` / `pnpm dashboard` 四套 CLI，退出码语义 0 / 1 / 2

**简历话术方向**：
- "用 vitest 建三层测试 + 契约夹具 + 依赖注入替身，1038 个用例默认离线秒过；真机测试用环境变量门控，既不阻塞 CI 又能随时验收"
- "Local-First 持久化：Node 内置 sqlite + 内嵌 LanceDB + 单文件 BM25 索引，零外部服务依赖"

**可量化角度**：1038 个测试用例（80 文件）、typecheck 0 错、Web 构建产物 ~1.1MB、真机基准（查询 312ms / 离线 cross-encoder 112ms）

---

## 亮点 10：Agent 扩展性（面向 Agent 方向的延伸叙事）

**技术要点**：
- MCP Server 天然支持 Agent 调用（Tool Calling 范式）：3 个 Tool 的 `inputSchema` 由 zod 自动导出，Client 侧无需硬编码
- 响应**双通道**：`content`（Markdown，给模型读）+ `structuredContent`（citations / trace_id，给程序读）→ 适合做 Agent 的「可引用知识源」
- 错误分档对 Agent 友好：`isError: true` 表示「这是答案」（如 not_found），Agent 该换策略而不是重试；协议错误才是故障
- 可快速适配业务：替换数据源（新 loader）/ 调整检索策略（配置）/ 定制 Prompt（`config/prompts/`）
- 规划中的下一步（**尚未实现，别写成已完成**）：课 9 · TS 写的 Agent Client（tool-calling 循环调自己的 MCP Server，Fake LLM 也能测）

**简历话术方向**（适用于偏 Agent 方向的岗位）：
- "把私有知识库封装成 MCP Tool，任何支持 Tool Calling 的 Agent 都可即插即用；响应同时给模型（Markdown + 引用编号）和程序（结构化 citations + trace_id）"
- "为 Agent 设计友好的错误语义：业务性「没找到」用 isError 返回，让 Agent 换策略而不是盲目重试"

**可量化角度**：3 个 Tool、引用编号与正文一一对应、trace_id 可回查；可讲「为什么下一步要写 Agent Client」

---

## 亮点 11：实战排障复盘（最能证明「真做过」的一条）

**技术要点**（完整 44 条见 `.claude/skills/project-review/references/pitfalls.md`，每条含现象/根因/修法/一句话讲法）：

- **Sparse 召回恒为 0**：dense 一张表 vs sparse 每集合一文件 → `collection` 是可选参数时不传就**整路跳过**；用 `listCollections()` + `retrieveAll()` fan-out + 按名次 RRF 合并修掉，并补 `sparse.skip{reason}` 四档 —— **可观测性缺失把真 bug 伪装成了正常现象**
- **`AsyncLocalStorage` 父子 span**：并行两路下实例级栈会把 sparse 的父认成 dense → 换 ALS（`span_id`/`parent_span_id`/`depth`/`started_ms`），`measure()` 签名不变、20+ 调用方零改动
- **切分库 JS 版行为不同**：`@langchain/textsplitters` 分隔符按字面量、不含 `"\n# "`、无围栏意识 → 自己补分隔符 + 代码块占位符保护（先读安装了版本的源码 + 最小实验，才敢下结论）
- **路径越界误判**：`./data/uploads` 被 `join` 规范化 → `startsWith(dir)` 恒 false（上传永远 400）→ `resolve()` + `dirname(finalPath) === dir`；教训：单测用绝对路径照不出**配置形态**的 bug
- **zod `z.record` 丢 `__proto__`** → `Object.entries/fromEntries` 重建；**LanceDB 维度不一致静默 pad null** → 读 schema 写前拦；**spec 的 IDF 原式在 `df > N/2` 为负** → 只改打分侧换 Lucene 恒正版
- **本地 LLM 精排 47s 拖死查询** → `timeoutMs` + 回退 + `fallback: true`（降级必须被看见）；`qwen3` 思考把 `num_predict` 吃满（25s→`think:false` 2s）
- **前端两处真 bug**：切路由进度条消失（状态搬进模块单例 `jobStore` + `useSyncExternalStore`，`getSnapshot` 引用稳定 + generation 守卫）、上传默认进 `docs` 且没得选（默认值不写死 + `CollectionPicker` 共用 state）

**简历话术方向**：
- 「我把踩过的坑沉淀成了 ADR 与复盘文档：结构性决策进 `AGENTS.md` ADR 表，过程性错误进 `docs/lessons/lesson-0X.md`，并都给坑补了回归用例」
- 「有一个坑我记得最清楚：稀疏路一直 0 召回，最后发现是**可观测性缺失**把它伪装成了正常现象」

**可量化角度**：**44 条踩坑记录**（Top 6 必背）/ 典型数字：cross-encoder 8.59s→112ms、`qwen3` 25s→2s、上传 400→201、查询 312ms；每条坑都补了回归用例（`pnpm test` 1038 条守门）


