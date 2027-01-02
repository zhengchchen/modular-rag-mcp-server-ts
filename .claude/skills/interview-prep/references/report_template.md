# 面试报告模板 — 面试官使用手册

> 本文件在 Phase 3 报告生成时读取。包含：①完整报告 Markdown 模板 ②**15 段**预置参考答案（**2027-01-02 起全部为 TypeScript 本仓库口径**，新增 `a-踩坑`）③评分细则。

---

## 一、报告 Markdown 模板

生成规则：
- 表格"参考答案"列使用 `[→ 查看](#a-锚点关键词)` 锚链接，指向本文件第二节对应答案
- 只为**本次实际问到的题目**复制对应答案块，未问到的不放入报告
- 严格按评分细则打分，不得因情绪照顾调分

```markdown
# 模拟面试报告

**项目**：Modular RAG MCP Server
**面试时间**：{datetime}
**评分**：{score}/10

---

## 一、面试记录

> ✅ 答对核心要点 | ⚠️ 方向正确但细节缺失 | ❌ 未能答出或方向错误

### 方向 1：项目综述

| 轮次 | 问题 | 候选人回答摘要 | 评估 | 参考答案 |
|-----|------|-------------|------|---------|
| 1 | {问题原文} | {2-3 句摘要} | ✅/⚠️/❌ | [→ 查看](#a-{锚点}) |
| 2 | ... | ... | ... | [→ 查看](#a-{锚点}) |
| 3 | ... | ... | ... | [→ 查看](#a-{锚点}) |

### 方向 2：简历深挖

| 轮次 | 问题 | 候选人回答摘要 | 评估 | 露馅 | 参考答案 |
|-----|------|-------------|------|-----|---------|
| 1 | {问题原文} | {摘要} | ✅/⚠️/❌ | 是/否 | [→ 查看](#a-{锚点}) |
| 2 | ... | ... | ... | ... | [→ 查看](#a-{锚点}) |
| 3 | ... | ... | ... | ... | [→ 查看](#a-{锚点}) |

### 方向 3：技术深挖

| 轮次 | 问题 | 候选人回答摘要 | 评估 | 参考答案 |
|-----|------|-------------|------|---------|
| 1 | {问题原文} | {摘要} | ✅/⚠️/❌ | [→ 查看](#a-{锚点}) |
| 2 | ... | ... | ... | [→ 查看](#a-{锚点}) |
| 3 | ... | ... | ... | [→ 查看](#a-{锚点}) |

---

## 二、参考答案

> 仅复制本次实际问到的题目对应答案块，保留 <a id> 锚点。

{从下方"预置参考答案库"按需复制}

---

## 三、简历包装点评

### 包装合理 ✅
- **"{简历描述}"**：{说明候选人能自圆其说之处，具体指出哪句回答支撑了该判断}

### 露馅点 ❌
- **"{简历描述}"** → {面试中的具体表现}。**严重性：高/中/低**（{说明原因}）

### 改进建议
- {针对每个露馅点的具体、可操作建议，如"建议背下 RRF 公式并能解释 k 参数含义"}

---

## 四、综合评价

**优势**：
- {具体到哪道题答得好、好在哪个关键点}

**薄弱点**：
- {具体技术点 + 答错/答浅的表现描述}

**面试官建议**：
{针对每个薄弱点的具体改进方向，避免笼统表述}

---

## 五、评分

| 维度 | 分数（满分 10）| 评分依据（必须说明具体扣分原因） |
|-----|--------------|--------------------------------|
| 项目架构掌握 | x | {哪些点答到了，哪些点缺失} |
| 简历真实性 | x | {几处包装合理，几处露馅，差距} |
| 算法理论深度 | x | {RRF/Cross-Encoder/评估指标等作答情况} |
| 实现细节掌握 | x | {chunk_id/可插拔三步骤/MCP Tool 参数等} |
| 表达清晰度 | x | {回答完整性、逻辑清晰度、因果说明} |
| **综合** | **x** | {加权说明} |
```

---

## 二、预置参考答案库

> 按需复制到报告"二、参考答案"节，保留 `<a id>` 锚点不变。

---

### <a id="a-项目架构"></a>Q: 介绍项目整体架构和你具体负责的部分

**参考答案**（TypeScript 版，本项目为 TS 重写）：
系统分四层 + 两条旁路：
1. **摄取层** `src/ingestion/`：`integrity → load（unpdf）→ split（递归字符 + 代码块占位符保护）→ transform（规则去噪 / 可选 LLM 精炼 / 元数据 / 图片描述）→ encode（dense + BM25）→ store（LanceDB mergeInsert + BM25 JSON + 图片登记）`
2. **检索层** `src/core/query_engine/`：`QueryProcessor` → Hybrid Search（Dense + Sparse **并行、单路降级**）→ RRF → metadata 后置过滤 → `CoreReranker`（失败/超时回退并标 `fallback`）→ top_k
3. **服务层** `src/mcp_server/`：MCP Server（`@modelcontextprotocol/sdk` + **stdio**）暴露 3 个 Tool，返回 Markdown + `structuredContent`（citations + trace_id）
4. **可视化层** `src/dashboard/`（`node:http` 12 条路由 + `JobRegistry` 轮询）+ `web/`（React 19 + Ant Design 6，六页面）
旁路：`core/trace` + `observability`（jsonl 落盘、旁路不抛）；`core/evaluation` + `libs/evaluator`（自研指标 + LLM-as-judge）

核心亮点：全链路可插拔（`abstract class` 基类 + 纯函数工厂 + 可注入 `ProviderRegistry`），改配置零代码切后端；幂等三层 + 全链路白盒 trace + 阈值门控的评估闭环。

---

### <a id="a-ingestion链路"></a>Q: Ingestion 链路有哪些阶段？

**参考答案**（TypeScript 版）：
共 6 个阶段（`src/ingestion/pipeline.ts`）：
1. **integrity**：`sha256(文件)` + `(file_hash, collection)` 查 sqlite `ingestion_history` → `success` 直接跳过（**发生在 embedding 之前**，省 token 费）；`--force` 才重跑
2. **Load**：`unpdf` 按页取文本 + 抽图片（落盘 `images_dir/{collection}/` + 正文 `[IMAGE: id]` 占位符）+ 自写启发式 Markdown 化；抽图失败只 warn（降级）
3. **Split**：`@langchain/textsplitters` 递归字符切分（我们补 `'\n# '` 分隔符 + **代码块占位符保护**）→ `DocumentChunker` 生成 `id = {doc_id}_{index:04d}_{sha256(text)[:8]}`、`start_offset/end_offset`、metadata、按占位符分发图片
4. **Transform**：`ChunkRefiner`（规则去噪 → 可选 LLM 精炼）→ `MetadataEnricher`（title / summary / tags，规则兜底）→ `ImageCaptioner`（Vision，**默认关**）；不变量：数量与顺序不变、不改 id、单块失败保原文（`transformEach`）
5. **Encode**：`DenseEncoder`（`BAAI/bge-m3`，1024 维）+ `SparseEncoder`（只给 `{terms: tf, doc_length}`）+ `BatchProcessor`（分批 + 每批 trace + `onStart/onBatch` 进度）
6. **Store**：`VectorUpserter`（LanceDB `mergeInsert` 幂等 upsert，metadata 压平 `{key}_json`）+ `BM25Indexer.upsert`（摘旧 postings 后整体重算，tmp+rename 原子写）+ `SQLiteImageStorage` 登记

失败处理：`IngestionError{stage}`（`load/split/transform/encode/store`）+ `markFailed`；**`markSuccess` 只在最后一步**（否则失败文件被永久跳过）。

---

### <a id="a-mcp协议"></a>Q: MCP 是什么规范？暴露了哪些 Tool？

**参考答案**：
MCP（Model Context Protocol）基于 **JSON-RPC 2.0**：`initialize`（协议版本 + 能力协商）/ `tools/list`（Server 自描述，类比自动生成的 Swagger）/ `tools/call`。任何合规 Client（Copilot、Claude Desktop）即插即用。我们用官方 TS SDK `@modelcontextprotocol/sdk`。

本项目采用 **Stdio Transport**：Client 以子进程启动 Server，stdin/stdout 通信；**stdout 只能是协议帧**，日志与 banner 一律 stderr（有 e2e 用裸 JSON-RPC 断言 stdout 纯净）。

对外暴露 3 个 Tool：

| Tool | 功能 | 关键参数 |
|------|------|---------|
| `query_knowledge_hub` | 主检索入口（Hybrid Search + 可选 Rerank + 引用） | `query`, `top_k?`, `collection?`, `filters?` |
| `list_collections` | 列举集合（数据源 = sqlite 摄取历史聚合） | 无 |
| `get_document_summary` | 文档摘要（首块 summary + 合并 tags） | `doc_id`（= `sha256(文件)[:16]`） |

每条检索结果携带结构化 Citation：`chunk_id` / `source_path` / `title` / `page` / `text`（截断 400 字）/ `score`，**编号 = citations 下标**，Markdown 正文里的 `[n]` 与 `structuredContent` 同源。
错误分三档：参数错 `-32602`、内部失败 `-32603`、业务答案用 `isError: true`（如 `not_found`）。
**我们没做**：E6 多模态返回（Base64 图片）—— 响应会从几 KB 涨到几百 KB，且多数 Client 不渲染。

---

### <a id="a-rrf公式"></a>Q: RRF 融合公式是什么？k 值含义？为什么不用线性加权？

**参考答案**：

$$Score_{RRF}(d) = \frac{1}{k + Rank_{Dense}(d)} + \frac{1}{k + Rank_{Sparse}(d)}$$

- **k 的含义**：平滑因子，防止排名头部文档分数被过度高估。k = 60 是 Cormack et al. 2009 论文的经验推荐值；调大 k → 分布更均匀，调小 k → 差异更大。
- **为什么不用线性加权**：BM25 分数无上界，余弦相似度在 [-1,1]，两路量纲不同，线性加权必须先归一化且引入额外超参。RRF 只依赖排名（序数信息），天然无需归一化，鲁棒性更强。

---

### <a id="a-cross-encoder"></a>Q: Cross-Encoder 和 Bi-Encoder 的区别？为什么不能做粗排召回？

**参考答案**：

| | Bi-Encoder | Cross-Encoder |
|--|-----------|--------------|
| 编码方式 | Query 和 Document **分别**编码为向量，算相似度 | Query 和 Document **拼接**一起输入模型，联合建模 |
| Document 向量 | 可**离线预计算**，查询时 O(1) | 每对 (Query, Chunk) 必须**实时推理**，O(n) |
| 精度 | 较低（无交互） | 更高（充分建模交互特征） |
| 适合场景 | 粗排召回（大规模） | 精排（10-30 条小候选集） |

**Cross-Encoder 不能做粗排**：5000+ 文档场景每次查询需推理 5000 次，延迟不可接受、成本极高。必须先用 Bi-Encoder 粗召回 Top-N，再用 Cross-Encoder 精排。

---

### <a id="a-chunkrefiner"></a>Q: ChunkRefiner 做了什么？为什么需要额外的 LLM 步骤？

**参考答案**：
`RecursiveCharacterTextSplitter` 按字符边界物理切分，会将语义连续的段落切断（如"问题背景"和"解决方案"分入不同 Chunk），导致检索命中的 Chunk 缺乏上下文。

ChunkRefiner 的工作（`src/ingestion/transform/chunk_refiner.ts`）：
1. **规则去噪**（默认开、零成本）：页眉页脚、分隔线、HTML 残留、零宽字符
2. **LLM 精炼**（可选，`chunk_refiner.use_llm`）：合并被物理切断的语义段落 —— **默认关**，因为本地 32B 实测 ~22s/chunk

不变量：数量与顺序不变、不改 id / offset、**单块失败保留原文**（`transformEach`），使每个 Chunk 成为 self-contained 的语义单元。

---

### <a id="a-hit-rate"></a>Q: Hit Rate@K 是怎么计算的？

**参考答案**：

$$HitRate@K = \frac{\text{Top-K 结果中至少命中一条 Golden Answer 的查询数}}{\text{总查询数}}$$

对 Golden Test Set 中每条 `(query, expected_chunks)`，取 Top-K 检索结果，至少一条匹配则 hit=1，否则 hit=0。Hit Rate@K = 命中次数 / 总 case 数。

**@K 含义**：只要正确文档出现在 Top-K 内即算命中，不要求排第一。@10 = 正确文档在 Top-10 内即可。

---

### <a id="a-可插拔架构"></a>Q: 新增一个 Embedding Provider 需要改哪些文件？

**参考答案**（TypeScript 版）：
只需改 **3 处**，已有代码零修改（开闭原则）：

1. **新建** `src/libs/embedding/your_provider.ts`：继承 `BaseEmbedding`（`abstract class`），实现 `embed(texts: string[]): Promise<number[][]>`；契约三条：按 `index` 排序、空输入不发请求、条数与维度运行时校验
2. **修改** `src/libs/embedding/embedding_factory.ts`：在**默认注册表**（`ProviderRegistry`）注册 `'your_provider'` → 创建函数；未注册的 provider 一律抛 `UnsupportedProviderError`（带已支持列表），不静默兜底
3. **修改** `config/settings.yaml`（或 `settings.local.yaml` 覆盖）：改 `embedding.provider`；`loadSettings()` 深合并 + zod 校验 → **重启进程**生效（懒加载缓存 promise，不热更新）

其他组件（LLM / Splitter / VectorStore / Reranker / Evaluator / Vision）遵循同一套三步；上层 `core/`、`ingestion/`、`mcp_server/` 一行都不用改。

---

### <a id="a-幂等性"></a>Q: chunk_id 是怎么生成的？为什么不用 UUID？

**参考答案**（TypeScript 版）：
`chunk_id = {doc_id}_{chunk_index:04d}_{sha256(text)[:8]}`，其中 `doc_id = sha256(文件字节)[:16]`

确定性生成（无随机），相同来源 + 位置 + 内容的 Chunk 永远得到相同 ID；`doc_id` 同时是 `get_document_summary` 的入参（`substr(file_hash,1,16)` 反查历史）。

**为什么不用 UUID**：UUID 随机，重复摄取同一文件会产生新 ID → 向量库里出现重复 Chunk。确定性 ID 保证**幂等 Upsert**（LanceDB `mergeInsert`）：相同内容多次写入只有一条。

**三层幂等**：①文件级 `sha256` + `(file_hash, collection)` 查 sqlite `ingestion_history`（`shouldSkip` 只在 `success` 为真，且**在 embedding 之前**）②chunk 级内容哈希进 id ③写入级 upsert + BM25 摘旧重算 + tmp/rename 原子写。

**代价**：内容改一个字符 → id 变 → 旧块成孤儿；v1 **不清理**（清理钩子 `removeByChunkIds` / `deleteByDocHash` 已备好）。

---

### <a id="a-多模态检索"></a>Q: 图片的 Caption 如何参与检索？检索命中后图片怎么返回？

**参考答案**（TypeScript 版）：
1. **摄取**：`pdf_loader` 把图片落盘到 `images_dir/{collection}/`，正文插 `[IMAGE: id]` 占位符，metadata 记 `images[{id,path,offset}]`，`SQLiteImageStorage` 登记 `image_id → path`；`image_captioner` 用 Vision LLM 生成描述写回 chunk 正文（**默认关**，按需造客户端）
2. **检索**：Caption 文本进 `DenseEncoder`（`embeddingTextOf` 只剥占位符）与 BM25 索引 → 文字查询就能命中含图 chunk
3. **返回**：**我们 v1 不做图片 base64 返回**（spec 的 E6 主动砍掉：响应会从几 KB 涨到几百 KB、多数 MCP Client 不渲染）；命中后正文里能看到 `[IMAGE: id]`、metadata 里有路径。要做的话：查 `ImageStorage` → 读字节 → base64 → 返回 `{ type: 'image', data, mimeType }`。

设计取舍：用「图转文」而不是多模态向量 —— 复用纯文本检索链路，不引 CLIP 等多模态库。

---

### <a id="a-测试体系"></a>Q: 测试分几层？单元测试怎么假造 LLM 调用？

**参考答案**（TypeScript 版，vitest）：
三层金字塔：
- **Unit** `tests/unit/`：纯逻辑 + Fake（如 `bm25-scorer` / `trace-context` / `custom-evaluator`）
- **Integration** `tests/integration/`：组件协作（`ingestion-pipeline` / `hybrid-search` / `dashboard-server` / vector-store 契约）
- **E2E** `tests/e2e/`：真子进程 `mcp-client`（SDK Client spawn 真 MCP Server，断言 stdout 纯净 + `-32601`）、三条 CLI（ingest / query / evaluate，退出码 0/1/2）、门控的真语料测试

**不 mock 库、注入替身**：①构造函数 / deps 注入 `FetchLike` 桩（`tests/fixtures/stub_fetch.ts` 记录 + 回放 → 证明请求形状对，又真跑了 SDK 组装逻辑）②工厂注入 Fake 注册表（不污染生产表）③**契约夹具** `runVectorStoreContract` / `runRerankerContract` / `runEvaluatorContract`（内存 Fake 与真实现跑同一份断言）。
**规模与代价**：`pnpm test` = 80 files / 1038 tests（1029 passed / 9 skipped）；要联网/花钱的一律 `RUN_*_TESTS` 门控（MODEL / LLM / EMBEDDING / MCP_QUERY / MCP_CORPUS / EVAL），默认秒过；测试里的 sqlite / bm25 / images / trace 路径全部指 tmpdir。

---

### <a id="a-评估体系"></a>Q: hit_rate / MRR / NDCG 怎么计算？为什么没用 Ragas、也没评 Faithfulness？

**参考答案**：
- **Hit Rate@K**：见 [→ 查看](#a-hit-rate)

- **MRR（Mean Reciprocal Rank）**：

$$MRR = \frac{1}{|Q|} \sum_{i=1}^{|Q|} \frac{1}{rank_i}$$

$rank_i$ 是第 $i$ 条查询中第一条正确结果的排名。第一条命中得 1 分，第 2 位得 0.5 分，衡量**头部排序质量**。

- **NDCG**（课 7 补）：二值相关性 `DCG = Σ rel_i/log2(i+1)`，`IDCG` 按 `min(|相关|, K)` 截断 → 唯一对「其余相关项的位置」敏感的指标。

**为什么没用 Ragas**：TS 生态没有等价物 → 按 `LEARNING_PLAN §4` 走「自研指标 + LLM-as-judge」：`CustomEvaluator`（hit_rate / mrr / ndcg，纯计算）+ `LlmJudgeEvaluator`（只做 `context_precision`：问题 + k 个片段交 LLM 逐条判相关，分值 = 相关数 / k）。`ragas` / `deepeval` 枚举保留但**不注册** → 配了会 fail-fast（不静默跳过）。

**Faithfulness 为什么不做**：它衡量「生成的答案是否完全基于检索到的 Context」（防幻觉），Answer Relevancy 衡量「答案是否回答了问题」—— 两者都要评**生成的答案**，而本链路不生成答案（MCP 返回拼接引用）。没有答案就不评答案；配了会被 `CustomEvaluator` 构造期抛 `LibsError` 拦住。

**真机基线**：`golden` 集合（`docs/lessons/*.md` 93 chunk）13 条样本 → hit_rate 1.0000 / mrr 0.9038 / ndcg 0.9010（阈值 0.9 / 0.8 / 0.85）；`pnpm evaluate` 退出码 0 通过 / 1 未达标或失败 / 2 参数或 golden set 读不了。

---

### <a id="a-document-manager"></a>Q: 删除一个文档需要操作哪几个存储？失败怎么办？

**参考答案**（TypeScript 版）：
必须**协调删除四路存储**：
1. **LanceDB**：`deleteByIds(chunkIds)` —— chunk 名单来自 `BM25Indexer.listChunkIds`（倒排 postings 当名册，按 `doc_id` 前缀筛），**不改 `BaseVectorStore` 契约**
2. **BM25**（`{bm25_dir}/{collection}.json`）：`removeByChunkIds` → 摘 postings 后整体重算 N / df / avgdl
3. **图片**：`SQLiteImageStorage` 登记 + `data/images/{collection}/` 里的文件（按 `doc_hash`）
4. **SQLite 历史**：`removeRecord(docId, collection?)`（`substr(file_hash,1,16)`）—— 不清的话下次摄取同一文件 `shouldSkip` 为真、**永远进不来**

**为什么必须四路同步**：只删向量库不删 BM25 → 下次 Hybrid Search 从 BM25 召回正文已不存在的 chunk（倒排表不存正文，`getByIds` 取不到就丢）。

**失败策略**：**不抛异常**，返回部分成功 `DeleteResult{ vector_deleted, bm25_removed, images_deleted, history_removed, errors[], complete }`；区分「幂等没得删（complete=true）」与「该删却找不到 chunk（complete=false）」，页面把 `errors` 列出来。已知代价：**没进 BM25 的 chunk 删不掉**（正文没有可索引词 → 没有 posting）。生产级可引入两阶段提交。

---

### <a id="a-可观测性"></a>Q: Trace 是怎么实现的？两条链路各有哪些阶段？

**参考答案**（TypeScript 版）：
**Trace 实现**：`src/core/trace/trace_context.ts` 的 `TraceContext` **显式传参**（不是全局单例 —— 并发会串味），各阶段 `measure(stage, fn, data)` 自动计时 + 异常留痕；**父子 span 用 `AsyncLocalStorage`**（`span_id` / `parent_span_id` / `depth` / `started_ms`）→ 并行的 dense/sparse 两路在瀑布图上并排而不是首尾相接（实例级栈在并行下会把 sparse 的父认成 dense）。落盘 `logs/traces.jsonl`（append-only，可 `jq`），由 `TraceCollector` 决定：**旁路不抛**、自己补 `finish()`、`WeakSet` 幂等、`trace_enabled:false` 不写。MCP 响应带 `structuredContent.trace_id`。零外部依赖（不用 LangSmith/LangFuse）。

**Ingestion 段**：`integrity` → `load` → `split` → `transform` → `encode`（内含 `dense_encoder`/`sparse_encoder`，按批多次）→ `store`（`bm25_upsert`/`image_register`）

**Query 段**：`query_processing` → `hybrid.recall`（父）▸ `dense.embed` + `dense.query` / `sparse.load` + `sparse.score` + `sparse.fetch`（空则 `sparse.skip{reason}`）→ `fusion` → `rerank.rank`；课 8 又加了排名快照（`dense.query.top` / `sparse.score.top` / `fusion.top` / `rerank.rank.{before,after}`，截断 10 条）

Dashboard 展示：Query 追踪页（两路召回对比 + Rerank 前后名次升降 + 文件名反查 + 点 chunk 开文档抽屉）、Ingestion 追踪页（阶段耗时瀑布图）。

### <a id="a-踩坑"></a>Q: 讲一个你踩过的最难的坑（现象 / 根因 / 修法 / 怎么防）

**参考答案**（TypeScript 版；完整 44 条见 `../../project-review/references/pitfalls.md`）：

**首选故事：Sparse 召回恒为 0（P-39）**
- **现象**：Query 追踪页 `Sparse / BM25 召回（0）`，三条快照只有向量路。
- **定位**：翻 `logs/traces.jsonl` 那条 trace —— `stages` 里**根本没有 `sparse.*` 段** → 不是「跑了 0 命中」，是**压根没跑**。
- **根因（是机制，不是疏忽）**：两路存储形态不对称 —— dense 的所有 chunk 在 LanceDB **一张表**（集合只是 metadata），不传集合也查全表；sparse 是**每集合一个 JSON 文件**，而 `collection` 在 MCP 里是**可选参数** → 不传就进了 `retrieveSparse` 的 `return []` 分支。`data/db/bm25/` 里明明躺着 `corpus.json` / `golden.json`。
- **修法**：`BM25Indexer.listCollections()`（索引目录才是事实来源）+ `SparseRetriever.retrieveAll()` fan-out + **按名次 RRF 合并**（跨集合 BM25 的 N / df / avgdl 各算各的，分数量纲不可比）；`SparseRetrieverLike.retrieveAll` 设成**必选**方法（可选方法 = 替身漏实现就静默退化）。
- **怎么防**：补 `sparse.skip{reason}` 四档（`no_keywords` / `no_index` / `no_match` / `no_store_record`）+ 前端按 reason 给文案 —— **可观测性缺失把这个真 bug 伪装成了正常现象**，这是最值得讲的一层。

**备选故事（30 秒版）**

- **P-21 上传永远 400**：`./data/uploads` 被 `join` 规范化 → `startsWith(dir)` 恒 false；修为 `resolve()` + `dirname(finalPath) === dir`；教训是「单测用绝对路径，真机照的是**配置形态**」。
- **P-17 zod 丢 `__proto__`**：`z.record` 内部赋值触发了原型 setter → 键直接消失；改 `Object.entries/fromEntries`；靠 roundtrip 测试发现。
- **P-26 并行 span 认错父**：实例级栈在并行下必错 → `AsyncLocalStorage`。
- **P-27 精排 47s 拖死整次查询**：外挂在请求路径上的模型必须 timeout + 回退，且降级要能被看见（`fallback: true`）。

**收尾（一定要说）**：每个坑都留了回归用例；结构性错误写进 `AGENTS.md` 的 ADR 表，过程性错误写进 `docs/lessons/lesson-0X.md` 的复盘节。

---

## 三、评分细则

**分档标准（严格执行，不得调整）**：

| 分档 | 标准 |
|-----|------|
| 9-10 | 所有核心问题答出关键细节，无露馅，表达清晰且有深度延伸 |
| 7-8 | 大部分问题答出主干，偶有细节遗漏（1-2 处），无严重露馅 |
| 5-6 | 架构层面基本掌握，但算法/实现细节有 3 处以上明显缺失，或有 1 处严重露馅 |
| 3-4 | 仅能描述表面概念，追问即露馅，简历存在明显虚报 |
| 1-2 | 核心技术点均无法解释，简历与实际能力严重不符 |

**5 个评分维度**：

| 维度 | 重点考察内容 |
|-----|------------|
| 项目架构掌握 | 三层架构、模块分工、可插拔设计能否清楚表达 |
| 简历真实性 | 量化指标有无测量方法支撑，强动词能否说清决策过程 |
| 算法理论深度 | RRF 公式、Cross-Encoder 原理、Hit Rate/MRR 计算 |
| 实现细节掌握 | chunk_id 生成、可插拔三步骤、MCP Tool 参数、四路删除 |
| 表达清晰度 | 回答完整性、逻辑链完整、能说清"为什么"而非只说"是什么" |
