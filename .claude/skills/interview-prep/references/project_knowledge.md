# 项目技术知识库 — 面试官参考手册

> 本文件供面试官（AI Agent）使用，包含本项目的关键实现细节、高频面试题及参考答案。
> 面试过程中用于生成精准追问和评估候选人回答质量。
> **2027-01-02 起全部按本仓库（TypeScript 重写版）改写**：LanceDB / `unpdf` / `node:sqlite` / BM25 单文件 JSON / vitest / React 19 + Ant Design 6 / 自研指标 + LLM-as-judge。
> 原 Python 版的 MarkItDown / Chroma / pickle / Ragas / Streamlit / pytest 只作为「原设计 → 我们换成了什么」的对比出现；评分以 TS 口径为准。

---

## 模块一：Hybrid Search 混合检索（TS 实现）

### 核心实现
- 代码：`src/core/query_engine/{query_processor,dense_retriever,sparse_retriever,bm25_scorer,fusion,hybrid_search}.ts`
- **双路并行召回**：`hybrid_search.ts` 用 **`Promise.allSettled`** 同时跑两路 → 单路失败**降级丢掉**（warn），两路都失败才抛 `LibsError`（消息里带两侧错因）；顺序固定 `[dense, sparse]`
- **Dense Route**：`dense_retriever.ts` 问句 → embedding（`BAAI/bge-m3`，1024 维）→ LanceDB `vectorSearch`（cosine）→ 统一形状 `RetrievalResult{ chunk_id, score, text, metadata }`
- **Sparse Route**：`sparse_retriever.ts` 读 `{bm25_dir}/{collection}.json` 打分 → **`getByIds` 回向量库取正文**（倒排表故意不存正文）；打分为 `bm25_scorer.ts`
- **BM25 打分公式**（Lucene 恒正 IDF，ADR：只改打分侧、不动索引格式）：
  `idf = ln(1 + (N − df + 0.5)/(df + 0.5))`，`score = idf * tf*(k1+1) / (tf + k1*(1 − b + b*dl/avgdl))`，`k1=1.2` / `b=0.75` 进 `settings.retrieval`
- **融合**：`fusion.ts` 的 RRF `score = Σ 1/(k + rank)`，`k = settings.retrieval.rrf_k`（默认 60）；只吃排名不吃分数；同分按 `chunk_id` 码位升序（可复现）；同一路重复 id 只按最好名次计一次；`fusion_algorithm` 只实现 `rrf`，配别的 fail-fast
- **过滤**：顺序固定「融合 → `applyMetadataFilters` → 截断」；多键 AND / 数组值 IN / 严格相等；**过滤是后置**（下推是已知上限）
- **无 collection 时**：`SparseRetriever.retrieveAll()` fan-out 所有集合索引（`BM25Indexer.listCollections()`），**按名次用 RRF 合并**（跨集合 BM25 分数量纲不可比），trace 里标 `merged_by: 'rrf-rank'`；空时写 `sparse.skip{reason}`（`no_keywords` / `no_index` / `no_match` / `no_store_record`）
- **trace 段名**：`query_processing` / `hybrid.recall`（父 span）▸ `dense.embed` + `dense.query` / `sparse.load` + `sparse.score` + `sparse.fetch` / `fusion` / `rerank.rank`
- 真机数据（`corpus` 集合）：一次查询 312~314ms，其中 `dense.embed` 285~295ms（第三方 API 一次请求），本地 BM25 合计 ~28ms

### 高频面试题

**Q: 为什么要做 Hybrid Search？BM25 和向量检索各有什么优劣？**
A: BM25（稀疏路）擅长精确关键词匹配，对专有名词（API 名、产品代号、错误码）效果好，且本地算、便宜（我们实测 ~28ms）；Dense（稠密路）擅长语义理解、同义词，但需要一次 embedding 请求（~290ms）。两者互补，用 RRF 融合。追问要点：两路**分数量纲不可比**（cosine ∈ [0,1] vs BM25 无上界），所以只能按排名融合。

**Q: RRF 公式里 k=60 是怎么来的？调大调小会怎样？**
A: k 是平滑因子：k 越大 → 头部（rank 1）优势被削弱、分布更均匀；k 越小 → 名次差异被放大。k=60 出自 Cormack et al. 2009 的经验值。**在本项目里它是配置项**（`settings.retrieval.rrf_k`），调它必须用 `pnpm evaluate` 看 `mrr` / `ndcg`（真机基线：hit_rate 1.0000 / mrr 0.9038 / ndcg 0.9010），不能凭感觉。

**Q: 你们的 BM25 索引存在哪里？IDF 怎么算的？为什么和 spec 的公式不一样？**
A: 索引是**每集合一个 JSON 文件** `{bm25_dir}/{collection}.json`（tmp + rename 原子写、`load` 时 zod 校验、坏数据抛 `LibsError`；原 Python 版用 pickle）。IDF 我们用 **Lucene 恒正版** `ln(1 + (N − df + 0.5)/(df + 0.5))`，而 spec 原式 `ln((N − df + 0.5)/(df + 0.5))` 在 `df > N/2` 时会变**负**（小语料几乎必然）→ 含该词的块反被扣分、排序反常。改的是**打分侧**，索引格式与 `idf` 字段不动（课 3 的契约测试钉着原式数值与负值），这条差异写在 `AGENTS.md` §6 ADR。

**Q: 不指定 collection 时为什么 Dense 有结果、Sparse 没有？（真实 bug）**
A: 两路存储形态不对称 —— 所有 chunk 在 LanceDB **同一张表**里（集合只是 metadata），所以 dense 查全表有结果；而 BM25 是**每集合一个文件**，不知道读哪个就只能跳过。`collection` 是 MCP 的可选参数 → 不传就永远只有语义路。修法：`listCollections()` + `retrieveAll()` fan-out + 按名次 RRF 合并；并把 `sparse.skip` 的 `reason` 写进 trace，让「没索引 / 没关键词 / 没命中 / 库里没记录」可见（**这个 bug 之前被「可观测性缺失」伪装成了正常现象**）。

---

## 模块二：Reranker 精排（TS 实现）

### 核心实现
- 代码：可插拔后端在 `src/libs/reranker/{base_reranker,none_reranker,llm_reranker,cross_encoder_reranker,reranker_factory}.ts`；**编排**在 `src/core/query_engine/reranker.ts`（`CoreReranker`）
- **两段式**：粗排（hybrid 召回）→ 精排（小候选集重排）；配置段独立：`rerank.backend` ∈ `none` / `cross_encoder` / `llm`
- **三种后端 + 三态归一化到 [0,1]**：
  1. `none`：保序 + **透传上游分数**（不伪造新分数）
  2. `cross_encoder`：本地 ONNX（`@huggingface/transformers`，`Xenova/ms-marco-MiniLM-L-6-v2`，`dtype:'q8'` ~23MB），`sigmoid(logit)`；支持 `endpoint`（镜像）与 `localModelPath`（离线，本机已放 `data/models/`）
  3. `llm`：一次 chat 给全部候选打 0-10 分 → `/10`；`maxCandidates = 20`；`extractJsonBody` + zod + **五重容错**（围栏 / 裸数组 / 幻觉 id / 重复 id 取第一次 / 漏 id 补 0 / 越界 clamp）
- **libs 契约 = 只排序不截断，解析失败抛 `LibsError`**；**截断 + 回退是 core 的事**
- **Graceful Fallback（`CoreReranker`）**：返回 `{ results, fallback, fallback_reason?, backend }` 而不是裸数组；失败 / **超时**（`timeoutMs` 构造参数，`withTimeout`，对迟到 promise 挂 `catch` 防 unhandledRejection）/ 后端返回**候选集外的 id** → 回退融合顺序 + `fallback: true` + warn
- 真机数据：cross-encoder 联网冷启动 8.59s / 本地权重 **112ms**；本地 LLM rerank（`qwen3:32b`，30GB 权重冷加载）一次查询 **47.0s**（`rerank.rank` 46.8s）；LLM rerank（云端 deepseek）3.15s

### 高频面试题

**Q: Cross-Encoder 和 Bi-Encoder 的区别？为什么 Cross-Encoder 不能做粗排召回？**
A: Bi-Encoder（如 embedding 模型）把 Query 和 Doc **分别**编码成向量再算相似度 → Doc 向量可离线预算、查询 O(1)，适合百万级粗排。Cross-Encoder 把 `[Query, Doc]` **拼接**后联合编码 → 有交互特征、更准，但每对都要实时推理（O(n)），只适合 10~30 条精排。在本项目里还要加一句工程话：LLM 精排更贵更慢（本地 32B 一次 47s），所以我们硬限 `maxCandidates=20` 且**必须有 timeout + fallback**。

**Q: 精排失败的降级在哪一层实现的？为什么不在 libs 里回退？**
A: 在 core（`CoreReranker`）。libs 的契约是「只排序、不截断、解析失败就抛」，谁有备选方案谁 catch —— 回退策略、`top_k` 截断、`fallback` 标记都属编排决策；而且不标 `fallback` 的话「线上后端挂了三天没人知道」。libs 抛错的好处是：`自定义错误` 能被上层区分「没配后端」与「后端挂了」。

**Q: 你们的精排会截断候选吗？top_k 在哪一层做？**
A: libs 不截断（契约），`CoreReranker` 返回前截断到 `top_k`；空候选时**一次后端调用都不发**（不花钱）；`none` 后端显式配置时也走同一条链路（不特判）。

---

## 模块三：Ingestion Pipeline 数据摄取流水线（TS 实现）

### 六阶段流程（`src/ingestion/pipeline.ts`）
```
integrity（幂等前置） → load → split → transform → encode → store
```

1. **integrity**：`sha256(文件)` → 查 `ingestion_history`（主键 `(file_hash, collection)`）→ `shouldSkip` 仅 `success` 为真 → 直接返回 `status: 'skipped'`（**在 embedding 之前**，因为 embedding 按 token 计费）
2. **Load**（`src/libs/loader/`）：`unpdf` 按页取文本 + 抽图片（图片落盘 `images_dir/{collection}/`，正文插 `[IMAGE: id]` 占位符）+ 自写启发式 Markdown 化；图片抽取失败只 warn（降级）；`loader_factory` 按扩展名选型（`.pdf/.md/.markdown/.txt`）
3. **Split**（`libs/splitter/recursive_splitter.ts` → `ingestion/chunking/document_chunker.ts`）：`@langchain/textsplitters` 递归字符切分，我们补了 `'\n# '` 分隔符 + **代码块占位符保护**；chunk 生成 `id = {doc_id}_{index:04d}_{sha256(text)[:8]}`、`start_offset/end_offset`、metadata 继承、按占位符分发图片
4. **Transform**（`src/ingestion/transform/`，三个增强，**开关默认关**）：
   - `chunk_refiner.ts`：规则去噪（页眉页脚 / 分隔线 / HTML 残留 / 零宽字符）→ 可选 LLM 精炼
   - `metadata_enricher.ts`：`title` / `summary` / `tags`（规则兜底 → LLM 增强，失败退回规则）
   - `image_captioner.ts`：Vision LLM 生成图片描述写回 chunk（`enabled=false` 零成本）
   - 不变量：数量与顺序不变、不改 id / offset、单块失败保原文（`transformEach`）
5. **Encode**（`src/ingestion/embedding/`）：`DenseEncoder`（`embeddingTextOf` 剥占位符 + 折叠空白 → embedding）+ `SparseEncoder`（只给 `{terms: tf, doc_length}`，不归一化）+ `BatchProcessor`（`splitBatches` + 每批 trace + `onStart/onBatch` 进度回调）
6. **Store**（`src/ingestion/storage/`）：`VectorUpserter`（`ChunkRecord → VectorRecord`，metadata 压平 `{key}_json`，LanceDB `mergeInsert` 幂等 upsert）+ `BM25Indexer.upsert`（摘旧 postings 后整体重算，tmp+rename 原子写）+ `SQLiteImageStorage` 登记

失败处理：每阶段包在 `stage()` 里 → 异常包成 `IngestionError{ stage }`（`load/split/transform/encode/store`）→ `markFailed`（**成功只在最后一步 `markSuccess`**，否则失败的文档会被永久跳过）；F5 进度 `onProgress({ stage, current, total })` 旁路不抛。

### 幂等性设计（面试必答）
- **文件级**：`sha256(文件)` + `(file_hash, collection)` 双键，`shouldSkip` 只在 `success` 为真
- **chunk 级**：`id = {doc_id}_{index:04d}_{hash8}`，`doc_id = sha256(file)[:16]` → 同内容同 id，直接当主键 upsert（**不用 UUID**：UUID 会让重复摄取产生重复块）
- **写入级**：LanceDB `mergeInsert` upsert + BM25 `upsert` 摘旧重算 + 原子写
- **代价**：内容一改 id 就变 → 旧块成孤儿（v1 不清理，钩子 `removeByChunkIds` / `deleteByDocHash` 已备）

### 高频面试题

**Q: ChunkRefiner 做了什么？为什么需要 LLM 来做 Chunking 优化？**
A: 递归字符切分是按边界物理切，可能把语义连续的段落切断，也可能带上页眉页脚 / 乱码。`chunk_refiner.ts` 先做**规则去噪**（零成本、默认开），LLM 精炼是可选项（`chunk_refiner.use_llm`，默认关）。我们本地实测：`qwen3:32b`（Q4，`tg≈15 tok/s`）精炼一块要 ~22s（要吐整段正文），元数据只吐一行 JSON 要 ~10s/块 → **默认关是按成本算出来的**，不是懒得做。

**Q: MetadataEnricher 产出的 Title/Summary/Tags 存在哪里？对检索有什么用？**
A: 存进 chunk metadata（入 LanceDB 前压平成标量或 `{key}_json`）。v1 的用途：①`applyMetadataFilters` 的过滤维度（后置过滤，多键 AND / 数组 IN）②Dashboard 展示；**没有**把 summary 拼进 embedding 文本（`embeddingTextOf` 只剥占位符），也没做「按 tags 加权」——这是「没做」要主动说清的部分。

**Q: 图片检索是怎么实现的？用户怎么通过文字找到图片？**
A: 摄取期：PDF 里的图片由 `pdf_loader` 落盘到 `images_dir/{collection}/`，正文留 `[IMAGE: id]` 占位符，metadata 记 `images[{id,path,offset}]`，`SQLiteImageStorage` 登记 `image_id → path`；`image_captioner` 用 Vision LLM 生成的描述写回 chunk 正文 → 参与 embedding 与 BM25 索引。检索期：命中含图 chunk 就能在正文看到 `[IMAGE: id]`、在 metadata 里找到路径（**v1 不把图片字节塞进 MCP 响应**，E6 明确不做；`libs/vision/` 已落地，DeepSeek flash 也能当 vision 后端）。

---

## 模块四：可插拔架构（TS 实现）

### 核心设计
- 8 个 `abstract class` 基类：`libs/llm/base_llm.ts`、`libs/embedding/base_embedding.ts`、`libs/splitter/base_splitter.ts`、`libs/vector_store/base_vector_store.ts`、`libs/reranker/base_reranker.ts`、`libs/evaluator/base_evaluator.ts`、`libs/loader/base_loader.ts`、`libs/vision/base_vision_llm.ts`
- **为什么 `abstract class` 而不是 `interface`**：能放**共享实现**（`embedOne` / `toRanked` / `scoreOf`（`distance → score` 只在基类换算）/ `validateRecords` / `transformEach` / `readSource`）与基类统一校验（`chunk_overlap < chunk_size`、`validateCases`）；TS 结构化类型让测试 Fake 天然兼容
- **工厂 = 纯函数 + 可注入注册表**：`src/libs/provider_registry.ts` 的 `ProviderRegistry`（名字 → 创建函数）；`createLLM / createEmbedding / createSplitter / createVectorStore / createReranker / createEvaluators`；统一 **async**、只吃**子配置段**；**未注册抛 `UnsupportedProviderError`（消息带已支持列表），不静默兜底**；注册表可注入 → 测试用 Fake 表，vitest 同进程不污染生产表
- **配置驱动**：`config/settings.yaml`（模板，入库）+ `config/settings.local.yaml`（本地覆盖，gitignore）→ `loadSettings()` **深合并** + zod 统一校验（`{ withLocal: false }` 可关）；还有整档切换的 `config/settings.ollama.yaml`（本地模型，数据根 `data/local/`）
- **错误两类 + 脱敏出口**：`ProviderConfigError`（构造期 fail-fast）/ `ProviderCallError`（运行期，带 provider + status）；`describeProviderError()` 把 api_key 抹成 `***`
- **命名一致**：Libs 参数名与 `config/settings.yaml` 同名（snake_case：`max_tokens`、`chunk_size`），函数名 / 局部变量仍 camelCase

### 新增 Provider 流程（面试经典追问）
1. 新建 `src/libs/{component}/your_provider.ts`，继承基类、实现契约方法
2. 在对应工厂的**默认注册表**加一行（名字 → 创建函数）
3. `config/settings.yaml`（或 `settings.local.yaml`）改选型键（如 `llm.provider` + 凭据）
4. 上层 `src/core/`、`src/ingestion/`、`src/mcp_server/` **零改动**（开闭原则）；若要联网测，加一条 `RUN_*_TESTS` 门控的真机测试

### 当前支持
- LLM：`openai`（**DeepSeek 复用同一实现** + `base_url`）/ `azure`（`model` 即部署名）/ `ollama`（协议不同单独实现，共用 `libs/ollama_http.ts`）
- Embedding：`openai`（+ `base_url`，如硅基流动 `BAAI/bge-m3`，1024 维）/ `azure` / `ollama`
- Splitter：`recursive`（配置段是 `settings.ingestion`，选型键 `cfg.splitter` —— 唯一「配置段名 ≠ 组件名」的）
- VectorStore：`lancedb`（`chroma` / `qdrant` / `pinecone` 未注册 → 报错）；选型键 `vector_store.backend`（不是 provider）
- Reranker：`none` / `cross_encoder` / `llm`（独立 `rerank:` 段）
- Evaluator：`custom_metrics` / `llm_judge`（`ragas` / `deepeval` 枚举保留但**未注册**）

---

## 模块五：MCP 协议集成（TS 实现）

### 核心规范
- **协议**：MCP（Model Context Protocol），基于 **JSON-RPC 2.0**；三个方法：`initialize`（协议版本 + 能力协商）/ `tools/list` / `tools/call`
- **SDK**：官方 TS SDK `@modelcontextprotocol/sdk@1.32.3`（`src/mcp_server/server.ts` 的 `Server` + `StdioServerTransport`）；`src/mcp_server/protocol_handler.ts` 负责工具注册表 / 路由 / zod 校验 / 错误码映射
- **传输层**：Stdio —— Client 以**子进程**启动 Server，stdin/stdout 交换 JSON-RPC（一条消息一行 JSON）
- **为什么用 Stdio**：零网络依赖、零端口、零鉴权、隐私不出本机；**硬约束：stdout 就是协议帧**（混一行日志就 `JSON.parse` 失败），我们把 banner 与 logger 全部走 stderr，并有一条 e2e 用裸 JSON-RPC 断言 stdout 纯净
- **一份 zod schema 三用**：运行时校验（`safeParse`）+ 编译期类型（`z.infer`）+ 对外文档（`z.toJSONSchema` → `tools/list` 的 `inputSchema`，剥掉 `$schema`）
- **错误分三档**：协议级 `-32602`（参数不合 schema / 未知工具）/ `-32603`（内部失败，消息「…失败：原因」+ `cause`，真实堆栈只进服务端日志）/ **业务级 `isError: true`**（如 `not_found` —— 这是答案不是故障，Agent 该换思路而不是重试）

### 暴露的 Tools
| 工具名 | 功能 | 关键参数 |
|--------|------|---------|
| `query_knowledge_hub` | 主检索入口（Hybrid Search + 可选 Rerank + 引用） | `query`, `top_k?`, `collection?`, `filters?` |
| `list_collections` | 列举集合（数据源 = sqlite 摄取历史聚合 `listCollectionStats`） | 无 |
| `get_document_summary` | 文档摘要（= 首块 `summary` + 各块 `tags` 合并去重 ≤10） | `doc_id`（= `sha256(文件)[:16]`，兼容误传 chunk_id） |

### Citation 设计
每个检索结果一条 citation：`chunk_id` / `source_path` / `title` / `page` / `text`（截断 400 字）/ `score`；**编号 = citations 数组下标**，正文里的 `[n]` 与之一一对应（Markdown 与 `structuredContent` **同源**，由 `ResponseBuilder` 一次算出）；来源三级兜底：`source_path` → `title` → 「未知来源」；`structuredContent.trace_id` 只给程序排障、**不进 Markdown 正文**。

### 高频面试题

**Q: MCP 和普通 REST API 有什么区别？和 OpenAI Function Calling 呢？**
A: MCP 是「工具怎么被发现、怎么被调」的**自描述协议**：`tools/list` 相当于自动生成的 Swagger，任何合规 Client（Copilot / Claude Desktop）即插即用，不用为每个 AI 客户端定制集成；REST API 需要客户端专门适配。与 Function Calling 是上下游：Function Calling 是模型侧说「我想调谁」，MCP 是 Host 侧「怎么真去调」。我们选 SDK 而不是自己写 JSON-RPC 帧，是把协议版本演进的风险交给官方。

**Q: Stdio Transport 有什么局限性？什么情况下需要换 HTTP Transport？**
A: stdio 只适合本地单进程/单 Client，不能远程、不能多客户端并发、不能负载均衡；要给别人用或要多端共享就换 HTTP（Streamable HTTP / SSE），并补鉴权。**我们 Dashboard 那边其实是 HTTP**（`node:http` + 12 条路由 + 只绑 `127.0.0.1`），可以对照讲「本地工具走 stdio、本地面板走 loopback HTTP，两套都不暴露到公网」。

**Q: 工具 handler 为什么写成「纯函数 + 可注入 deps」？懒加载为什么要缓存 promise？**
A: handler 只做「解参数 → 调依赖 → 转响应」，依赖走 `deps` 注入（生产由 `main.ts` 装配，单测塞 Fake → 不联网不花钱）；配置路径 `settingsPath` 从 `main.ts` 透传，保证服务器与工具读同一份配置。懒加载用 `src/core/lazy.ts` 的 `createLazyProvider` **缓存 promise**（不是缓存结果）：并发的第一个请求共享同一次构建，避免造两套客户端；失败也缓存，不会每个请求都重试一次慢初始化。

---

## 模块六：文档生命周期管理（`src/ingestion/document_manager.ts`）

### 核心功能
- `listDocuments(collection?)`：列已摄入文档（chunk 数、图片数、时间；来源 = sqlite 历史 `listDocuments`）
- `getDocumentDetail(docId)`：单文档全部 chunk 正文 + metadata + 关联图片路径（chunk 名册来自 `BM25Indexer.listChunkIds(collection)`，按 `doc_id` 前缀筛）
- `deleteDocument(docId, collection?)`：**协调删除四路存储**：
  1. LanceDB：`deleteByIds(chunkIds)`（chunk 名单同上：BM25 postings + `doc_id` 前缀）
  2. BM25：`removeByChunkIds`（先摘 postings 再整体重算 N / df / avgdl）
  3. 图片：`SQLiteImageStorage` 登记 + 磁盘文件（按 `doc_hash`）
  4. SQLite 历史：`removeRecord(docId, collection?)`（`substr(file_hash,1,16)`）
- `getCollectionStats()`：按集合聚合（文档数只数 `success`、chunk 总数、最近更新时间）
- `resolveChunks(ids)`：**轻量批量反查**（`chunk_id` → `doc_id` → `file_path` / `collection` / `chunk_index`），给 Query 追踪页显示文件名用（不取正文，避免 20 行表格放大成几十次重查询）
- 相关：`src/dashboard/services/upload_service.ts`（浏览器上传：`POST /api/uploads?filename=x.pdf`，**原始字节流**、`{sha12}-{净化 basename}` 内容寻址、扩展名白名单、边读边计数超限 413、兜底断言 `dirname(finalPath) === dir`）

### 高频面试题

**Q: 为什么删除文档需要同步操作四个存储？其中一个删除失败怎么办？**
A: 四个存储各自独立维护索引：只删 LanceDB 不删 BM25 → 下次 Hybrid Search 会从 BM25 召回正文已不存在的 chunk（倒排表不存正文，`getByIds` 取不到就会丢结果）；不删 `ingestion_history` → 重新摄取同一文件 `shouldSkip` 为真、**永远进不来**。我们的答案是**不抛异常、返回部分成功**：`DeleteResult{ vector_deleted, bm25_removed, images_deleted, history_removed, errors[], complete }`，并区分「幂等没得删（complete=true）」与「该删却找不到 chunk（complete=false）」，页面把 `errors` 列出来。生产级改进：引入事务记录 / 两阶段提交。

**Q: 删除时怎么拿到一个文档的所有 chunk_id？（考点：不改 VectorStore 契约）**
A: `BaseVectorStore` 只有 `upsert/query/getByIds/deleteByIds/count`（课 2 契约 4），**没有「按 metadata 列 id」**。我们不改契约（改要同步 Fake + 契约测试 + LanceDB 实现），而是用 `BM25Indexer.listChunkIds`：倒排 postings 就是 chunk 名册，按 `doc_id` 前缀过滤。**代价**：正文里没有可索引词的 chunk（没有 posting）看不见也删不掉 —— 这条代价在 lesson-05 / lesson-08 都写明了。

---

## 模块七：可观测性与 Dashboard（TS 实现）

### Trace 体系
- 代码：`src/core/trace/{trace_context,trace_collector,rank_snapshot}.ts` + `src/observability/jsonl.ts`
- **三类 trace**（`TraceType`）：`query` / `ingestion` / `evaluation`；每条有 `trace_id`，**MCP 响应把 id 放进 `structuredContent.trace_id`**（不进 Markdown）
- **落盘**：`logs/traces.jsonl`，一行一 JSON、append-only（抗崩、可 `tail -f | jq`）；代价：v1 **不做轮转**（文件会一直长）
- **`TraceContext` 显式传参**（不是全局单例；全局单例在并发下会把 A 的阶段记到 B 头上）；`measure(stage, fn, data)` 自动计时 + 异常留痕 + 原样抛出；第三参支持**结果驱动 data**（`(result) => Record`，抛错时不调用）
- **父子 span 用 `AsyncLocalStorage`**（`node:async_hooks`）：`span_id` / `parent_span_id` / `depth` / `started_ms`。**为什么不能用实例级栈**：栈是单点的，`dense` 压栈后 await、`sparse` 压栈时栈顶已是 dense → sparse 的父认错；ALS 挂在异步上下文上，并行安全（OpenTelemetry JS 也是这么做的）
- **`TraceCollector`**：`createTraceCollector(settings.observability, { sink, logger })`；**旁路原则** —— 内部 catch 一切 → warn → 返回 false，**永不抛**（磁盘满不该让检索变 `-32603`）；自己补 `finish()`；`WeakSet<TraceContext>` 幂等；`trace_enabled:false` 一条都不写
- **排名快照** `rankSnapshot(list, limit=10)`：保序 + 截断 10 条 + 6 位小数，只留 `chunk_id/score`（`dense.query.top` / `sparse.score.top` / `fusion.top` / `rerank.rank.{before,after}`）；trace 另有 `meta`（问句 / collection / metrics / verdict）
- 段名（**不改既有的**，用父子 + 映射表对齐 spec 5 段）：query = `query_processing` / `hybrid.recall` ▸ `dense.embed`+`dense.query` / ▸ `sparse.load`+`sparse.score`+`sparse.fetch`（空则 `sparse.skip{reason}`） / `fusion` / `rerank.rank`；ingestion = `integrity` / `load` / `split` / `transform` / `encode` / `store`（+ `ingestion.failed`）

### Dashboard（`src/dashboard/` + `web/`）
- **后端**：`node:http` + 正则路由 **12 条**（无 express/fastify）+ zod 校验 + 统一错误体（400/404/405/413/500）+ 静态托管 `web/dist`；**只绑 `127.0.0.1`**（能花钱能删数据的面板不该在局域网可见）；无鉴权（写进已知上限）
- **长任务 = job + 轮询**：`JobRegistry`（内存表，`MAX_JOBS=50`，800ms 一轮）；`start()` **不 await** 任务体，失败写 `status:'failed'` + `error`；不用 SSE（断线无状态，刷新照样能拿进度）
- **服务层**：`ConfigService`（`describeConfig` **白名单取值**，只回「API Key 已配置/未配置」）/ `TraceService`（`readline` 流式读 jsonl、坏行跳过计数、新的在前、limit 取最新 N 条、`stats()`）/ `DocumentManager` / `UploadService`；**没有 `DataService`**（spec 里那层是纯转发，我们砍掉了 —— 面试可讲「砍了哪一层、为什么」）
- **前端六页**：`OverviewPage` / `DataBrowserPage` / `IngestionManagerPage` / `IngestionTracesPage` / `QueryTracesPage` / `EvaluationPage`；React 19 + **Ant Design 6**（企业级中后台的轮子不自己造）；不引 router（`location.hash`）与图表库（手写瀑布图：绝对定位色块 `left%/width%`）
- **前端踩过的两个真 bug（很好的面试故事）**：①默认集合写死 `docs` + 选择器在另一张卡片 → 用户不知情地新建集合（修法：默认值取「第一个已有集合」，抽 `CollectionPicker` 两张卡共用 state）；②进度条放组件 `useState` → 切路由卸载就丢（修法：模块单例 `jobStore` + `useSyncExternalStore`，`getSnapshot()` 引用必须稳定、generation 守卫丢弃迟到响应、`sessionStorage` 记 job_id 支持刷新接上）

### 动态渲染设计
页面不写死组件名，只读 trace 里的 `data.backend` / `method` / `provider` 与通用 `stages[]` 形状 → 换 reranker / 换 embedding provider **不用改 UI 代码**；可视化逻辑下沉成纯函数（`web/src/lib/trace.ts` 的 `waterfallLayout`（用 `started_ms` 让并行两路并排）/ `rankDiff` / `sparseEmptyText` / `docIdOfChunkId`）并有 vitest 单测。

---

## 模块八：评估体系（TS 实现，替代 Ragas）

### 指标体系
- 纯计算（`src/libs/evaluator/custom_evaluator.ts`，`backend = 'custom_metrics'`）：
  - **`hit_rate`**：Top-K 里至少命中一条 ground truth 的样本比例（能不能找到；对排名不敏感）
  - **`mrr`**：第一条命中的 `1/rank` 均值（第一个命中排第几）
  - **`ndcg`**（课 7 补）：二值相关性 `DCG = Σ rel_i/log2(i+1)`，`IDCG` 按 `min(|相关|, K)` 截断 → **只有它对「其余相关项的位置」敏感**；K 未传 = 用实际返回条数
- LLM-as-judge（`src/libs/evaluator/llm_judge_evaluator.ts`，`backend = 'llm_judge'`）：只做 **`context_precision`**（问题 + k 个片段交 LLM 逐条判相关，分值 = 相关数 / k；一次 chat、片段编号、`extractJsonBody` + zod、漏评当不相关、幻觉 index 忽略、解析失败抛 `LibsError`、**空召回 0 调用**）
- **刻意不做 `faithfulness` / `answer_relevancy`**：它们要评「生成的答案」，而本链路不生成答案（MCP 返回拼接引用）；配了会被 `CustomEvaluator` 构造期抛 `LibsError` 拦住
- **编排**（`src/core/evaluation/`）：`golden_test_set.ts`（**双轨 ground truth**：`expected_chunk_ids` ∪ `expected_sources` 文件名；双轨在 `EvalRunner` 里**投影**，不动 `EvalCase` 契约；0 命中时兜 `source:<名>` 占位，避免误触「expectedIds 空 → 抛错」）/ `eval_runner.ts`（检索 → `EvalCase` → 指标，`useRerank` 开关，`eval.*` 埋点）/ `composite_evaluator.ts`（`Promise.all` 并行汇总；同名指标冲突抛 `LibsError`；子 evaluator 抛错整体抛）/ `thresholds.ts`（`DEFAULT_EVAL_THRESHOLDS` 0.9 / 0.8 / 0.85 + `evaluateThresholds` 纯函数：`>=` 语义、**配了阈值但缺该指标 = 不通过**）/ `evaluate_run.ts`（`runEvaluation`，CLI 与 Dashboard 共用同一函数）
- **入口**：`pnpm evaluate`（`scripts/evaluate.ts`），退出码 **0 通过 / 1 阈值未达标或评估失败 / 2 参数·配置·golden set 读不了**；stdout 一行 JSON、stderr 人读小结；trace 成功失败都落（`trace_type: 'evaluation'`）
- **可插拔**：`createEvaluators()` 按 `settings.evaluation.backends` 数组创建；`CompositeEvaluator` 自己也是 `BaseEvaluator`（跑同一份契约）

### Golden Test Set
`golden_test_set.ts` 的 schema + JSON 文件；真语料门控 `tests/e2e/recall.test.ts`（`RUN_EVAL_TESTS=1`）：`golden` 集合 = `docs/lessons/*.md` 摄取（7 文件 → 93 chunk / 1841 BM25 词项），**13 条样本**（只用 `expected_sources`），`topK=5`、`rerank.backend: none` → **hit_rate 1.0000 / mrr 0.9038 / ndcg 0.9010，1.77s**（13 次 embedding ≈ 290ms/次）。已知上限：只覆盖 lessons 语料、NDCG 是二值相关性、`expected_keywords` 只进契约未参与打分、`llm_judge` 没有真机验收。

---

## 模块九：工程化实践（TS 实现）

### 测试体系
- **三层**：`tests/unit/`（纯逻辑 + Fake）→ `tests/integration/`（组件协作）→ `tests/e2e/`（真子进程 / 真链路）
- **规模**：`pnpm test` = **80 files（74 passed / 6 skipped）/ 1038 tests（1029 passed / 9 skipped）**；`pnpm typecheck` 0 错、`pnpm typecheck:web` 0 错、`pnpm web:build` 通过
- **不 mock 库、注入替身**：没有 `vi.mock('openai')` 那套，而是 ①**构造函数 / deps 注入 `FetchLike` 桩**（`tests/fixtures/stub_fetch.ts` 记录并回放请求 → 证明请求形状对，又真跑了 SDK 组装逻辑）②**工厂注入 Fake 注册表**（不污染生产表）③**契约夹具** `runVectorStoreContract` / `runRerankerContract` / `runEvaluatorContract`：内存 Fake 与真实现跑同一份断言
- **门控（默认 skip，秒过、离线、不花钱）**：`RUN_MODEL_TESTS`（cross-encoder 真模型）/ `RUN_LLM_TESTS` / `RUN_EMBEDDING_TESTS` / `RUN_MCP_QUERY_TESTS` / `RUN_MCP_CORPUS_TESTS` / `RUN_EVAL_TESTS`
- **纪律**：测试里的 sqlite / bm25 / images / trace 路径一律指到 `os.tmpdir()`（否则 `pnpm test` 会污染仓库 `data/` `logs/`）
- **E2E 形态**：`tests/e2e/mcp-client.test.ts` 用 SDK Client spawn 真 MCP Server 子进程、喂 JSON-RPC、断言 **stdout 纯净** 与 `-32601`；CLI 三条（ingest / query / evaluate）靠 `runXxxCli(argv, deps)` + 注入 Fake engine，退出码 0/1/2 有语义

### 持久化存储架构
| 存储 | 位置 | 用途 |
|------|------|------|
| LanceDB | `data/db/lancedb/`（表名 = collection） | Dense 向量 + `metadata_json` 字符串列 |
| BM25 | `data/db/bm25/{collection}.json` | 稀疏倒排索引（tmp+rename 原子写，zod 校验） |
| SQLite（`node:sqlite`） | `data/db/*.db` | `ingestion_history`（幂等历史，PK `(file_hash, collection)`）+ `image_index`（image_id → 路径） |
| 本地文件 | `data/images/{collection}/`、`data/uploads/` | 图片字节、浏览器上传落盘 |
| trace | `logs/traces.jsonl` | 三类 trace，append-only |

**设计原则**：Local-First —— `node:sqlite` 是 Node 24 内置、LanceDB 可内嵌、BM25 是 JSON 文件，`pnpm install` 就能跑（原版 `pip install`）。另有 `config/settings.ollama.yaml` 本地模型档（数据根 `data/local/`，与云端数据互不污染）。

---

## 模块十：实战排障库（面试官视角 · 2027-01-02 新增）

> **权威清单在 `../project-review/references/pitfalls.md`（44 条，含现象 / 根因 / 修法 / 一句话讲法 / 对应题号）。**
> 这里只挑出**最适合当面试题**的 12 条，并给出「面试官该往哪一刀切」。
> 判分口径：**能说出「根因是机制」= 真做过**；只说「配置问题 / 网络问题 / 重启就好了」= 可疑；
> 能补上「回归测试 + 后来怎么防」= 加分。

| ID | 一句话（现象 → 根因 → 修法） | 面试官可以这样追 |
|---|---|---|
| P-39 | Query 页 Sparse 恒 0 → 存储形态不对称（dense 一张表 / sparse 每集合一文件，`collection` 是可选参数）→ fan-out + 按名次 RRF 合并，并补 `sparse.skip{reason}` | 「你怎么确定是**没跑**而不是**跑了 0 命中**？」（答：trace 里根本没有 `sparse.*` 段） |
| P-15 | `"\n# "` 分不开、代码块被切两半 → `@langchain/textsplitters` **JS 版**把分隔符当字面量、无围栏意识 → 补分隔符 + 代码块占位符先藏后放 | 「你怎么知道是库的问题，不是你参数写错了？」（答：读了安装版本的源码 + 最小实验） |
| P-17 | 带 `__proto__` 的词写完读回就没了 → zod 4.6.7 的 `z.record` 丢该键 → 改用 `Object.entries/fromEntries` 重建 | 「你怎么发现的？」（答：roundtrip 测试 —— 写进去读回来对不上） |
| P-21 | 上传永远 400「路径越界」→ `./data/uploads` 被 `join` 规范化 → `startsWith` 恒 false → `resolve` + `dirname(...) === dir` | 「为什么单测没照出来？」（答：单测用 `mkdtempSync` 绝对路径，**配置形态没覆盖**） |
| P-26 | 并行两路的父 span 认错成 dense → 实例级栈在并行下必错 → `AsyncLocalStorage` | 「瀑布图怎么知道两路是**并行**的？」（答：`started_ms` 重叠 + 父 span） |
| P-27 | 本地 LLM 精排 47s 拖死整次查询 → 外挂在请求路径上没超时 → `timeoutMs` + 回退 + `fallback: true` | 「超时后用户看到什么？」（答：融合顺序 + `fallback` 标记；trace 里 `rerank.rank` 无 data，页面用 `fusion.top` 当 before） |
| P-16 | 3 维表写 2 维不报错、读回 `[1,0,null]` → LanceDB 静默 pad → 从 schema 解析 `FixedSizeList[n]` 写前拦 | 「你怎么提前发现的？」（答：读 schema；并断言「报错 + count 不变」） |
| P-23 | 小语料 BM25 打分反了 → spec 原式 `df > N/2` 时 IDF 为负 → 打分侧换 Lucene 恒正版，**不动索引格式** | 「为什么不直接改索引里的 idf？」（答：课 3 的契约测试钉着原式数值与负值；改打分破坏面最小） |
| P-31 | 并发首个请求造出两套客户端 → 懒加载「缓存结果」→ 改成**缓存 promise** | 「失败也缓存吗？」（答：是，否则每个请求都会重试一次慢初始化） |
| P-33 | 磁盘满 / 目录无权限时检索变 `-32603` → 可观测性写盘被当业务失败 → collector 旁路 catch 一切只 warn | 「trace 写失败了，你还能排障吗？」（答：`trace_id` 照回、`trace_enabled:false` 一条不写也不影响业务） |
| P-37 | 切路由进度条消失 → 任务状态住在组件 `useState` → 模块单例 `jobStore` + `useSyncExternalStore` | 「`getSnapshot()` 为什么必须引用稳定？」（答：React 比引用决定重渲染，每次新 → 死循环） |
| P-13 | 本地 `qwen3` 一次 25s 且正文被截断 → 思考吃满 `num_predict` → `llm.think:false` → 2s | 「为什么不无条件加这个字段？」（答：等于改所有非思考模型的行为，所以是可选键、没配就不发） |

**面试官可直接用的开场问法**：

- 「说一个你上线后才发现、单测没抓到的 bug。」
- 「有没有哪次是你改了参数、结果评估分数掉了 0？」
- 「你项目里最脏的一个 hack 是什么？为什么当时那么做？」

**加分信号**：候选人主动说「修完 bug 我顺手补了可观测性 / 加了一条回归用例 / 把这个写进了 ADR」。

---

## 常见"露馅"警示点

面试中如候选人无法解释以下细节，需在报告中标记：

| 简历描述 | 深挖问题 | 露馅信号 |
|---------|---------|---------|
| "混合检索命中率提升 XX%" | 怎么测的？用什么指标？ | 说不清 hit_rate / MRR / NDCG 的区别，说不出 13 条 golden 样本或阈值 0.9 / 0.8 / 0.85 |
| "RRF 融合算法" | 公式是什么？k 怎么设？跨集合怎么合并？ | 说不出 `1/(k+rank)`，或说成线性加权；不知道跨集合 BM25 分数量纲不可比 |
| "自研 BM25" | IDF 公式？为什么用 Lucene 恒正版？k1 / b 各管什么？ | 不知道 spec 原式在 `df > N/2` 为负；不知道 k1 = 饱和速度、b = 长度归一强度 |
| "设计可插拔架构" | 新增 Provider 要改哪些文件？工厂为什么吃子配置段？ | 不知道 `abstract class` + `ProviderRegistry`；或说「要改上层业务代码」 |
| "幂等 Upsert" | chunk_id 怎么生成？改一行会怎样？ | 说是 UUID；不知道孤儿块问题与「v1 不清理」的取舍 |
| "MCP 协议实现" | stdio 的 stdout 有什么硬约束？`isError` 和 `-32603` 怎么分？ | 不知道 stdout 只能是协议帧；把 `not_found` 当协议错误抛 |
| "TDD 开发，1000+ 测试" | 不联网怎么测 LLM / embedding？契约夹具是什么？ | 只会说「mock 掉整个库」，讲不出注入 fetch 桩 / 契约函数 / `RUN_*` 门控 |
| "多模态检索" | Caption 怎么进检索？命中后图片怎么返回？ | 说不清 `[IMAGE: id]` 占位符 + metadata 两张皮；不知道我们 v1 **没做** base64 返回 |
| "跨存储协调删除" | 删一个文档要动几个存储？失败怎么办？ | 只说向量库；说不出 `DeleteResult` 部分成功、也说不清「没进 BM25 的 chunk 删不掉」 |
| "可观测性体系" | trace 怎么落盘？并行两路怎么画出来？ | 不知道 jsonl / 旁路不抛 / `AsyncLocalStorage` 父子 span；或张口就说「用了 LangSmith」 |
| "Dashboard 六页面" | 长任务怎么做？配置里的 api_key 怎么不进浏览器？ | 说 SSE 却说不出为什么这里选轮询；不知道「白名单取值」式脱敏 |
| "评估体系" | 为什么不用 Ragas？faithfulness 为什么没做？ | 说不清「不生成答案就不评答案」；不知道 `ragas` 枚举未注册会 fail-fast |

### 加分信号（答得出来就是真做过）

- **主动说「没做 / 砍掉了什么」**：E6 多模态返回不做、metadata 过滤没下推、逐 chunk 差量没做、`weighted_sum` 没实现、`JobRegistry` 重启丢历史、前端 1.1MB 没分包、Dashboard 无鉴权。
- **主动说「代价」**：`chunk.id` 不含 collection（同文件跨集合会互相覆盖）、孤儿块、`observability` 的 trace 文件不轮转、删除非事务。
- **能给出真机数字**：312ms（其中 `dense.embed` ~290ms）/ cross-encoder 112ms 离线 / 本地 32B 精排 47s / 1038 测试 / hit_rate 1.0000。
- **能讲一个自己踩的坑**：zod `z.record` 丢 `__proto__`；LanceDB 维度不一致静默 pad `null`；`startsWith` 判越界被 `./` 规范化坑掉；`qwen3` 思考模式把 `num_predict` 吃光；稀疏路 0 命中被「可观测性缺失」伪装成正常。
