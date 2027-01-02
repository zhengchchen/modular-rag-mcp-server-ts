# 项目复习题库 — Modular RAG MCP Server（**TypeScript 版**）

> 本题库按模块分章节，每道题标注难度（⭐基础 / ⭐⭐进阶 / ⭐⭐⭐深挖）。
> **2027-01-02 起全部按本仓库（TypeScript 重写版）改写**：答案要点里的文件名 / 类名 / 数字都是本仓库真实实现与实测值，
> 不再引用原 Python 版（MarkItDown / Chroma / pickle / Ragas / Streamlit / pytest 只作为「原设计 → 我们换成了什么」的对比出现）。
> 事实来源：`docs/lessons/lesson-01..08.md`、`docs/INTERVIEW_QA.md`、`AGENTS.md` §6 ADR 表、`LEARNING_PLAN.md` 第 7 节。
> 技术栈：Node 24 ESM + TypeScript strict + zod 校验 + pnpm；向量库 `@lancedb/lancedb`、PDF 解析 `unpdf`、SQLite 走 **`node:sqlite`**、测试 vitest、Dashboard 用 `node:http` + React 19 / Ant Design 6。

---

## 第 1 章：项目全景与设计理念

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 1-01 | 这个项目叫什么名字，整体要解决什么问题？ | ⭐ | 项目定位 | **Modular RAG MCP Server**（本仓库 `MODULAR-RAG-MCP-SERVER-TS`，是原 Python 版的 TS 重写）；把**私有文档知识库**暴露成 **MCP 标准接口**，让 Copilot / Claude Desktop 等 AI Client 直接调用；定位是**前端转 Agent 开发的学习 + 面试项目**，标准是「讲得清原理 · 写得出代码 · 答得上高频面试题」 |
| 1-02 | RAG 是什么？和 Fine-tuning 相比最大的区别是什么？ | ⭐ | RAG 基础 | RAG = 检索增强生成：**实时检索外部知识**再交给模型，不用重训权重 → 知识更新只要重摄取（删文档/换语料不用动模型）、答案可**引用溯源**（我们的 `CitationGenerator` 给 `[n]` + `source_path` + 页码）；Fine-tuning 改权重、更新贵、无法指出来源 |
| 1-03 | 项目整体分哪几层架构？每层职责是什么？ | ⭐ | 分层设计 | **摄取** `src/ingestion/`（pipeline + chunking/transform/embedding/storage）· **可插拔后端** `src/libs/`（llm/embedding/splitter/vector_store/reranker/evaluator/vision/loader）· **检索编排** `src/core/query_engine/` · **协议暴露** `src/mcp_server/`（`server.ts` + `tools/*` + `response/*`）· **旁路可观测** `src/core/trace/` + `src/observability/` · **评估** `src/core/evaluation/` + `src/libs/evaluator/` · **可视化** `src/dashboard/` + `web/`（React）。约定：`libs` 只放可插拔后端、`core` 是编排、`observability` 只做旁路（日志/trace） |
| 1-04 | 为什么不用 LlamaIndex 或 LangChain 等现成框架，而要自研 Pipeline？ | ⭐⭐ | 架构决策 | ①可插拔完全可控（抽象基类 + 纯函数工厂 + 可注入注册表）；②避开框架版本/依赖锁定（全项目只用了 `@langchain/textsplitters` 一个切分器，还实测出 **JS 版行为与 Python 版不同**：分隔符不含 `"\n# "`、无代码围栏意识 → 自己补）；③幂等 / 差量 / 降级 / 白盒 trace / 阈值门控这些**工程特性框架不给**；代价：prompt、重试、序列化都得自己写 |
| 1-05 | 项目有哪 5 种可插拔组件？每种举一个具体的可替换例子 | ⭐⭐ | 可插拔架构 | 实际是 **6 类 + 1 个 Vision**：LLM（`openai`/`deepseek`/`azure`/`ollama`）· Embedding（`openai`/`azure`/`ollama`）· Splitter（`recursive`）· VectorStore（`lancedb`）· Reranker（`none`/`llm`/`cross_encoder`）· Evaluator（`custom_metrics`/`llm_judge`）+ `libs/vision/*`；抽象用 **`abstract class`**（能放共享实现），选型用**纯函数工厂 + 可注入 `ProviderRegistry`**，未注册一律抛错不静默兜底 |
| 1-06 | 这个项目里有哪几类存储后端？各自存什么数据？ | ⭐⭐ | 数据存储 | ①**LanceDB**（`@lancedb/lancedb`）：dense 向量 + `metadata_json` 字符串列，全集合共用一张表（集合只是 metadata）；②**BM25 单文件 JSON** `{bm25_dir}/{collection}.json`（每集合一个文件，tmp+rename 原子写）；③**SQLite**（`node:sqlite`，Node 24 内置）：`ingestion_history`（幂等历史，PK `(file_hash, collection)`）+ `image_index`（图片登记）；④**本地文件**：`images_dir/{collection}/`（图片字节）、`uploads_dir`（后台上传落盘）；⑤**trace** `logs/traces.jsonl`（append-only） |
| 1-07 | 用户从 Copilot 发问到拿到答案，整个链路经过哪些关键步骤？ | ⭐⭐ | 端到端流程 | Copilot/Claude → MCP Host → **stdio JSON-RPC** → `src/mcp_server/server.ts`（SDK `Server` + `ProtocolHandler`）→ `tools/query_knowledge_hub.ts`（懒加载引擎，缓存 promise）→ `createQueryEngine` → `QueryProcessor` → `HybridSearch`（**dense + sparse 并行**）→ RRF 融合 → metadata 后置过滤 → `CoreReranker`（可回退）→ `ResponseBuilder` / `CitationGenerator` → 返回 **`content`（Markdown 带 `[n]`）+ `structuredContent`（citations + trace_id）** |
| 1-08 | 项目的幂等性在哪里体现？为什么幂等很重要？ | ⭐⭐⭐ | 工程设计 | **三层**：①文件级 `sha256(文件)` + `(file_hash, collection)` 主键，`shouldSkip` **只在 `success` 时为真**，且跳过发生在**编码之前**（embedding 按 token 计费）；②chunk 级 `id = {doc_id}_{index:04d}_{hash8}`（含内容哈希）→ 同内容同 id；③写入级 LanceDB `mergeInsert` upsert + BM25 `upsert` 摘旧 postings 后整体重算 + 原子写。`markSuccess` 放**最后一步**（否则失败的文档被永久拉黑）。代价：内容一改 id 就变 → 旧块成**孤儿**（v1 不清理，钩子 `removeByChunkIds`/`deleteByDocHash` 已备好） |

---

## 第 2 章：数据摄取流水线（Ingestion Pipeline）

### 2A：Loader 阶段（`src/libs/loader/`）

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 2A-01 | Loader 阶段的职责是什么？输入输出分别是什么？ | ⭐ | Loader职责 | 输入：文件路径（+ collection）；输出 `Document{ text(Markdown), metadata{ source_path, doc_type, title, page_count, images[] } }`；`BaseLoader.readSource` 统一读字节 + 算 SHA256，`titleOf` 取标题；`loader_factory.ts` **按扩展名**选型（`.pdf/.md/.markdown/.txt`），未知扩展名抛错并列出已支持 |
| 2A-02 | 为什么 Loader 输出的格式选择了 Markdown？ | ⭐⭐ | 技术选型 | 让**切分器**能按 Markdown 结构（标题 / 段落 / 代码块）分层切；`unpdf` 只给纯文本 → 我们自己写启发式 Markdown 化（保留标题层级、按页拼接）；原 Python 版用 MarkItDown（TS 生态没有等价物） |
| 2A-03 | 前置去重（File Integrity Check）是怎么工作的？用了什么算法？ | ⭐⭐ | 幂等设计 | `SQLiteIntegrityChecker`（`src/libs/loader/file_integrity.ts`）：`sha256(文件字节)` → 查 `ingestion_history`（主键是 **`(file_hash, collection)` 双键**）→ `shouldSkip` 仅 `success` 时为真 → **在 embedding 之前**就返回 `status: 'skipped'`；`--force` 强制重跑；跳过时 `chunk_count` 读历史而不是 0 |
| 2A-04 | ingestion_history 表结构有哪些字段？status 有哪几种状态？ | ⭐⭐ | 存储设计 | `file_hash` / `collection`（联合主键）/ `file_path` / `file_size` / `status`（`success` / `failed` / `processing`）/ `chunk_count` / `processed_at` / `updated_at` / `error_msg`；`markFailed` 会把 `chunk_count` **清空**（失败那次没有可信块数）；底层 `src/libs/sqlite.ts` 用 `node:sqlite` + WAL + busy_timeout |
| 2A-05 | 使用 MarkItDown 解析 PDF 的核心优势是什么？有什么局限？（TS 版：我们换成了 `unpdf`，你为什么这么选？） | ⭐⭐ | 技术选型 | 选 **`unpdf`**：纯 JS/TS、无 Python 运行时、按页取文本 + 能抽图片；局限与 MarkItDown 同类——不输出 Markdown 结构、复杂表格 / 多栏会乱序 → 自写启发式 + **降级**（图片抽取失败只 warn，不阻塞文本解析） |

### 2B：Splitter 阶段（`src/libs/splitter/` + `src/ingestion/chunking/`）

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 2B-01 | 什么是 RecursiveCharacterTextSplitter？它如何做到"语义感知切分"？ | ⭐⭐ | 切分原理 | 按层级分隔符递归尝试（Markdown 标题 → 段落 → 句子 → 字符），在 `chunk_size` 内尽量保语义完整；实测 `@langchain/textsplitters` 的 **JS 版不含 `"\n# "`、无代码围栏意识** → 我们补 `'\n# '` + 代码块用**占位符先藏后放**（`recursive_splitter.ts`），例外写进契约：含代码块的 chunk 允许超 `chunk_size`（测试钉住）。libs 只懂 `string → string[]`，chunk id / metadata / 图片分发归 `chunking/document_chunker.ts`（两层分工） |
| 2B-02 | Chunk 必须包含哪些定位字段？为什么这些字段很重要？ | ⭐ | 元数据设计 | `Chunk{ id, text, index, start_offset, end_offset, metadata }`；`index + source_path` 用于命中后**溯源**（citation / Dashboard 展示原文位置）；图片走**两张皮**：正文里 `[IMAGE: id]` 占位符（看得见）+ metadata `images[{id,path,offset}]`（找得到） |
| 2B-03 | 固定长度切分 vs 递归字符切分 vs 语义切分的优缺点各是什么？ | ⭐⭐⭐ | 切分策略比较 | 固定长度：简单、破坏语义；递归字符：平衡、**当前选择**；语义切分（按 embedding 相似度断句）：质量最高但要额外 embedding、成本高 → **没做**；补强手段是 transform 阶段的 `ChunkRefiner`（规则去噪 + 可选 LLM 精炼，默认关：本地 32B 实测 ~22s/chunk） |
| 2B-04 | chunk_overlap 参数的作用是什么？太大或太小有什么问题？ | ⭐⭐ | 参数影响 | 让跨边界信息不丢；太小 → 边界语义断裂，太大 → 冗余 + 存储与 embedding 成本；`BaseSplitter` 构造期校验 `overlap < chunk_size`（否则原地打转，抛 `LibsError`）；代价：overlap 一变，切出的块与 `hash8` 都变 → 要 `--force` 重摄取并用 `pnpm evaluate` 验证 |

### 2C：Transform & Enrichment 阶段（`src/ingestion/transform/`）

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 2C-01 | Transform 阶段有哪 3 大增强策略？分别解决什么问题？ | ⭐⭐ | 增强策略 | ①`chunk_refiner.ts`：**规则去噪**（页眉页脚 / 分隔线 / HTML 残留 / 零宽字符）→ 可选 LLM 精炼（合并被物理切断的语义）②`metadata_enricher.ts`：`title` / `summary` / `tags`（规则兜底 → LLM 增强，失败退回规则）③`image_captioner.ts`：Vision LLM 生成图片描述写回 chunk。**不变量**：数量与顺序不变、不改 id / offset、单块失败保原文（`transformEach` 模板方法） |
| 2C-02 | 什么是 Image Captioning？为什么用"图转文"而不是多模态向量？ | ⭐⭐ | 多模态策略 | Vision LLM 把图片描述成文字 → 进 chunk 文本 → 参与 embedding；好处：**复用纯文本检索链路**，不引 CLIP / 多模态向量库，架构统一；`image_captioning.enabled` 默认关（按需才造 Vision 客户端）；DeepSeek flash 也能当 vision 后端（OpenAI 兼容 + data URI，零改码） |
| 2C-03 | image_index.db 的作用是什么？表里存什么？ | ⭐⭐ | 图片存储 | `SQLiteImageStorage`（`src/ingestion/storage/image_storage.ts`）：`image_id → file_path + collection + doc_hash + offset`，带 `idx_collection` / `idx_doc_hash`；**只管登记**，字节由 `pdf_loader` 写到 `images_dir/{collection}/…`；检索命中 `[IMAGE: id]` → 查表拿路径 → 删文档时按 `doc_hash` 反查删文件 |
| 2C-04 | 语义元数据注入产出的 Title/Summary/Tags 存在哪里？如何影响检索？ | ⭐⭐⭐ | 元数据检索 | 写进 chunk metadata（入库前**压平**：标量同名保留、非标量 → `{key}_json`、`undefined` 跳过）；检索侧可做 **metadata 过滤**（`applyMetadataFilters`：多键 AND / 数组 IN / 严格相等，且是**后置**过滤）与 Dashboard 展示；**v1 没把 summary 拼进 embedding 文本**（`embeddingTextOf` 只剥 `[IMAGE: id]` 占位符 + 折叠空白）——面试要主动说清「没做 + 为什么」 |
| 2C-05 | Transform 为什么要设计为"原子化 + 幂等操作"？ | ⭐⭐⭐ | 工程健壮性 | LLM 不稳定（超时 / 空返回 / JSON 解析失败）→ `transformEach` **单块 try/catch，失败保留原文**，一块坏不拖垮整篇；幂等靠 chunk id 稳定（同内容同 id，重跑覆盖）不会堆重复块；成本三重控制：开关默认关 + 按需造客户端 + 失败退回规则版 |

### 2D：Embedding 阶段（`src/ingestion/embedding/` + `src/core/query_engine/bm25_scorer.ts`）

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 2D-01 | 什么是 Dense Embedding？什么是 Sparse Embedding？各自的优势是什么？ | ⭐ | 向量基础 | Dense：高维浮点向量（我们用 `BAAI/bge-m3`，1024 维）→ 捕捉语义、解决「词不同意同」，但专有名词/代号不敏感；Sparse：词权重（BM25）→ 精确匹配 API 名、产品代号、错误码；两者互补，所以**两路都要** |
| 2D-02 | 为什么要做差量计算（Incremental Embedding）？是怎么实现的？ | ⭐⭐ | 成本优化 | 我们做的是**文件级**幂等（`(file_hash, collection)` 命中就跳过，跳过发生在 embedding 之前），**没做逐 chunk 差量**；chunk id 含内容哈希 → 同内容同 id，天然可 upsert 覆盖。已知上限（可主动讲）：文档改一行 → 整篇重新 embedding 收费 |
| 2D-03 | 批处理（Batch Processing）在 Embedding 阶段如何优化性能？ | ⭐⭐ | 工程优化 | `BatchProcessor`（`batch_processor.ts`）：`splitBatches` 纯函数切批 → dense / sparse 两路编码汇合 → 每批一个 trace 段；**批数由它定**，所以 F5 进度回调也由它报（`onStart` / `onBatch`）；减 RTT；当前批间**串行**（没做并发 + 限流重试，属已知上限） |
| 2D-04 | BM25 是什么算法？为什么叫"稀疏向量"？ | ⭐⭐ | BM25原理 | `bm25_scorer.ts`：`idf = ln(1 + (N − df + 0.5)/(df + 0.5))`（**Lucene 恒正版**——spec 原式在 `df > N/2` 为负、小语料几乎必现 → 排序反常；ADR：只改打分侧、不动索引格式）· `score = idf * tf*(k1+1) / (tf + k1*(1 − b + b*dl/avgdl))`，`k1=1.2` / `b=0.75` 进 `settings.retrieval`；「稀疏」= 词表维度上绝大多数权重为 0 |
| 2D-05 | Embedding 存储时和什么一起原子化写入？为什么要原子化？ | ⭐⭐⭐ | All-in-One存储 | `vector_upserter.ts` 把 `ChunkRecord` → `VectorRecord`（**id + vector + text + metadata** 一次写进 LanceDB，`mergeInsert` 幂等 upsert），同批再写 BM25 索引 + 图片登记；命中后正文靠 `getByIds` 一次回库（**倒排表故意不存正文**，正文只有一份）。**注意**：不是数据库事务——三个存储各自写，失败由 `IngestionError{stage}` 表达并 `markFailed` 以便重试 |

### 2E：文档生命周期管理（`src/ingestion/document_manager.ts`）

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 2E-01 | DocumentManager 的职责是什么？和 IngestionPipeline 有什么区别？ | ⭐⭐ | 模块边界 | Pipeline 管**摄取流**（幂等 → load → split → transform → encode → store）；`DocumentManager` 管**摄取后的管理**：`listDocuments` / `getDocumentDetail` / `deleteDocument` / `getCollectionStats` / `resolveChunks`；依赖写成 `Pick<…>` 的结构化子集（方便注入 Fake）；它**不改 VectorStore 契约**（chunk 名册来自 `BM25Indexer.listChunkIds` + doc_id 前缀） |
| 2E-02 | 删除一个文档需要同时清理哪 4 个存储？为什么需要协调删除？ | ⭐⭐⭐ | 跨存储协调 | ①LanceDB `deleteByIds`（chunk 名单 = BM25 postings 里 `doc_id` 前缀匹配）②BM25 `removeByChunkIds` ③图片：`SQLiteImageStorage` 登记 + 磁盘文件 ④SQLite 历史 `removeRecord`（`substr(file_hash,1,16)` = doc_id）。**不抛异常**：返回 `DeleteResult{ vector_deleted, bm25_removed, images_deleted, history_removed, errors[], complete }`，并区分「幂等没得删（complete=true）」与「该删却找不到 chunk（complete=false）」。代价：**没进 BM25 的 chunk 删不掉**（正文没有可索引词 → 没有 posting）。不清历史则下次摄取 `shouldSkip` 为真、文件永远进不来 |
| 2E-03 | on_progress 回调的设计目的是什么？签名是怎样的？ | ⭐⭐ | 接口设计 | `IngestProgress{ stage, current, total }`，`ingest(input, { onProgress })`；每阶段先报 `0/total`，encode 的 total 由 `BatchProcessor` 报（唯一真相）；`emitProgress` 内部 try/catch + warn —— **旁路不抛**（回调抛错不能把摄取弄坏）；不传 `onProgress` 时行为完全不变；它是课 8 Dashboard 进度条与 `jobStore` 轮询的数据源 |

---

## 第 3 章：检索查询流水线（Query Pipeline）

### 3A：查询预处理（`src/core/query_engine/query_processor.ts`）

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 3A-01 | 为什么 Query Engine 假设"输入 Query 已完成会话上下文补全"？这个职责在哪里完成？ | ⭐⭐ | 职责分离 | 多轮指代消解归**上游**（MCP Host / Client 侧的模型）；`QueryProcessor` 只产出 `{ original, keywords, filters }` 三件套；好处：职责单一 + **可离线评估**（golden set 每条都是独立问句）。同理「不做查询改写」也写进了 ADR |
| 3A-02 | 关键词提取（Keyword Extraction）在查询预处理中起什么作用？ | ⭐⭐ | 稀疏检索优化 | 与建索引**共用同一份分词口径** `src/core/tokenizer.ts`（`Intl.Segmenter`）——两端切法不一致 = 「索引里明明有却查不到」的经典事故；规则：丢单字符与纯数字、小写、**去重保序**、上限 64 个；**不做停用词表**（`minLength=2` 已挡大部分噪声，要不要词表得靠评估说话） |
| 3A-03 | Query Expansion（同义词/别名扩展）的策略是什么？为什么稠密路不扩展？ | ⭐⭐⭐ | 扩展策略 | **v1 没做**（要诚实说）：`original` 给 dense、`keywords` 给 sparse，都来自同一问句；不做扩展的理由——同义词表要长期维护、LLM 扩展要花钱且得进评估；`expected_keywords` 字段已进 golden set 契约但**未参与打分**。可讲「如果要做」：扩展词只并入稀疏路（OR 扩展），dense 保持单次调用（原句语义已够，多次调用成本高） |

### 3B：混合检索（`src/core/query_engine/{dense_retriever,sparse_retriever,fusion,hybrid_search}.ts`）

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 3B-01 | Hybrid Search 的 Dense Route 和 Sparse Route 分别是什么？各解决什么问题？ | ⭐ | 混合检索基础 | Dense：`dense_retriever.ts` 问句 → embedding → LanceDB `vectorSearch`（cosine）→ 语义匹配（词不同意同）；Sparse：`sparse_retriever.ts` 读 `{bm25_dir}/{collection}.json` 打分 → **`getByIds` 回向量库取正文**（倒排表不存正文）。真机数据：`dense.embed` ≈ 285~295ms（第三方 API 一次请求），`sparse.*` 合计 ~28ms（本地读索引 + 打分 + 取正文）→ 这就是「本地那路便宜一个数量级」的工程理由 |
| 3B-02 | RRF 算法的公式是什么？为什么用排名而不是分数直接融合？ | ⭐⭐⭐ | RRF原理 | `fusion.ts`：`score = Σ 1/(k + rank)`，`k = settings.retrieval.rrf_k`（默认 60）；**只吃排名不吃分数**（cosine ∈ [0,1]，BM25 无上界，量纲不可比）；三条确定性约定：同分按 `chunk_id` 码位升序（不用 `localeCompare`）、同一路里重复 id 只按最好名次计一次、**不截断**（`top_k` 是 D5 的事）；`fusion_algorithm` 只实现 `rrf`，配别的值 fail-fast 抛错（不写没数据支撑的 `weighted_sum`） |
| 3B-03 | 两路检索是并行执行还是串行执行的？为什么？ | ⭐⭐ | 性能设计 | 并行：`hybrid_search.ts` 用 **`Promise.allSettled`**（不是 `all`）→ 单路失败**降级丢掉**，两路都失败才抛 `LibsError`（消息带两侧错因）；顺序固定 `[dense, sparse]`（RRF 里先出现的那路决定 text/metadata 用谁的）；trace 里靠 `AsyncLocalStorage` 父子 span 让两路在瀑布图上**并排**而不是首尾相接 |
| 3B-04 | RRF 中的平滑因子 k 起什么作用？k 值越大越小怎么影响结果？ | ⭐⭐⭐ | 参数理解 | 平滑：`k` 越大 → 头部（rank 1）优势被削弱、分数分布更均匀；`k` 越小 → 名次差异被放大、对排名更敏感；`k=60` 出自 Cormack 2009 的经验值；我们是**配置项**，调它得用 `pnpm evaluate` 看 `mrr` / `ndcg`（真机基线 hit_rate 1.0000 / mrr 0.9038 / ndcg 0.9010）；跨集合 fan-out 合并名次时也用同一把 k |

### 3C：过滤与重排（`hybrid_search.ts` / `src/core/query_engine/reranker.ts` / `src/libs/reranker/`）

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 3C-01 | Metadata Filtering 的"先解析、能前置则前置"原则是什么意思？ | ⭐⭐ | 过滤策略 | 现状：`filters` 只做「校验 + 浅拷贝」，**数组值单独挡**（`typeof [] === 'object'`，不挡就会「过滤静默失效」）；过滤顺序固定 **融合 → 过滤 → 截断**（反了会在「滤掉第一名」时白给空结果）；稀疏路的 `collection` **已经是前置**（索引按集合分文件）；dense 侧下推是**已知上限**：要给 `VectorQueryOptions` 加 `filter` + LanceDB 把 `collection`/`doc_type` 提升为列（**不能**对 `metadata_json` 做 `LIKE` 子串匹配），`applyMetadataFilters` 永远保留做兜底 |
| 3C-02 | Reranker 支持哪 3 种后端？默认是哪种？不可用时如何降级？ | ⭐⭐ | Reranker设计 | ①`none`（保序 + **透传上游分数**）②`cross_encoder`（本地 ONNX，`@huggingface/transformers`，`dtype:'q8'` ~23MB，`sigmoid(logit)`）③`llm`（一次 chat、`0-10 → /10`、`maxCandidates=20`）；三态都归一到 `[0,1]`；**降级在 core**：`CoreReranker` 返回 `{ results, fallback, fallback_reason?, backend }`，失败 / 超时 / 返回候选集外的 id 都回退融合顺序并 warn；libs 层解析失败**抛 `LibsError`**（回退是 core 的决策） |
| 3C-03 | Cross-Encoder 和 Bi-Encoder（Dense Embedding）在架构上有什么区别？ | ⭐⭐⭐ | 模型原理 | Bi-Encoder：Query 与 Doc **分别**编码 → 向量可比、Doc 向量可离线预算 → 适合百万级粗排；Cross-Encoder：`[Query, Doc]` **拼接**后联合编码 → 交互特征更准、但要 O(n) 实时推理 → 只适合 10~30 条精排。真机代价：cross-encoder 联网冷启动 8.59s / 本地权重 112ms；本地 LLM rerank（32B 权重 30GB 冷加载）一次查询 47s → **所以必须有 timeout + fallback** |
| 3C-04 | 为什么 LLM Rerank 的候选数量要比 Cross-Encoder 更小（M<=20）？ | ⭐⭐⭐ | 成本控制 | token 成本随候选数线性增长且 LLM 慢（本地 32B `tg≈15 tok/s`）→ `maxCandidates=20` 硬限制；输出当**不可信输入**：`extractJsonBody` 剥 ```json 围栏 + 认裸数组 + zod 校验 + **五重容错**（幻觉 id 忽略 / 重复 id 取第一次 / 漏 id 补 0 / 越界 clamp / 解析失败抛错）；prompt 只写「怎么判断相关性」，输出格式说明在代码里（`OUTPUT_FORMAT_HINT`）；本地档必须 `llm.think: false`（思考会把 `num_predict` 吃满、正文被截断：25s → 2s） |

---

## 第 4 章：MCP 服务设计

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 4-01 | MCP 是什么协议？和普通 REST API 相比有什么优势？ | ⭐ | MCP基础 | MCP（Model Context Protocol）基于 **JSON-RPC 2.0**：`initialize` 握手/能力协商 + `tools/list`（Server 自描述，**类比自动生成的 Swagger**）+ `tools/call`；我们直接用官方 TS SDK `@modelcontextprotocol/sdk@1.32.3`（`src/mcp_server/server.ts` 的 `Server` + `StdioServerTransport`），自己只写协议编排（`ProtocolHandler`）与业务；优势：任何合规 Client（Copilot / Claude Desktop）即插即用，不用自建 Chat UI；与 OpenAI Function Calling 是上下游（模型「想调谁」vs Host「怎么去调」） |
| 4-02 | 为什么选择 Stdio Transport 而不是 HTTP？Stdio 的工作方式是什么？ | ⭐⭐ | 传输选型 | Client 以**子进程**启动 Server，stdin/stdout 就是 JSON-RPC 管道（一条消息一行 JSON）；零端口、零鉴权、隐私不出本机；局限：只能本地、单 Client 并发，要远程/多租户才换 HTTP；Client 侧的接入只是「配置里写启动命令」（`node dist/index.js` 或 `modular-rag-mcp`） |
| 4-03 | Stdio Transport 有什么严格约束必须遵守？ | ⭐⭐ | 实现约束 | **stdout 就是协议帧**：混一行日志/banner，对方的 `JSON.parse` 就炸、会话断；我们的做法：`src/main.ts` 的 banner 用 `console.error`、logger 一律写 stderr（课 0 就定的规矩）；兜底有一条 e2e 用**裸 JSON-RPC** 喂 stdin，断言 stdout 纯净 + 未知方法返回 `-32601`（`tests/e2e/mcp-client.test.ts`） |
| 4-04 | Server 对外暴露哪 3 个核心工具（Tools）？分别是什么？ | ⭐ | 工具设计 | `src/mcp_server/tools/`：**`query_knowledge_hub`**（`query` 必填 + `top_k?` / `collection?` / `filters?`，主检索入口）· **`list_collections`**（无参，数据源 = sqlite 摄取历史聚合 `listCollectionStats`，`document_count` 只数 `success`）· **`get_document_summary`**（`doc_id` = `sha256(文件)[:16]`，`normalizeDocId` 兼容误传的 chunk_id）。注册表 `registerBuiltinTools(handler, { settingsPath })`，**配置路径从 `main.ts` 透传**（服务器与工具读同一份配置） |
| 4-05 | `query_knowledge_hub` 的返回格式是什么？如何体现"引用透明"？ | ⭐⭐ | 返回设计 | 两份**同源**（`ResponseBuilder` 一次算出来）：`content[0]` = Markdown 正文带 `[n]` 标注（片段截断 400 字）+ `structuredContent{ answer, citations[], query, status, trace_id }`；**citation 编号 = citations 数组下标**（防止「正文写着 [3] 而 citations 只有 2 条」）；来源三级兜底 `source_path` → `title` → 「未知来源」；`status: 'not_found'` 走 `isError: true` 而**不是**协议错误（那是业务答案，Agent 该换思路而不是重试同一调用） |
| 4-06 | 多模态图片是怎么通过 MCP 返回给 Client 的？Client 侧如何处理？ | ⭐⭐⭐ | 多模态返回 | **我们 v1 明确没做**（spec 的 E6 主动砍掉）：检索命中含图 chunk 时，正文里有 `[IMAGE: id]`、metadata 有 `images[{id,path,offset}]`，但不读文件、不 base64；理由：响应会从几 KB 涨到几百 KB，且多数 MCP Client 不渲染。可讲「要做怎么做」：`ImageStorage` 查路径 → 读字节 → base64 → 返回 `{ type: 'image', data, mimeType }` 内容块（Client 自行决定渲染策略） |
| 4-07 | 为什么 MCP 返回的 content 数组第一项要始终是纯文本/Markdown 版本？ | ⭐⭐ | 兼容性设计 | 最低兼容性兜底：不同 Client 的多模态/结构化支持能力不同，纯文本永远读得懂，也是给**模型**读的那份；`structuredContent` 是给**程序**读的那份（citations、trace_id）。两份同源是硬约束——否则模型引用的编号会和 citations 错位 |

---

## 第 5 章：可插拔架构设计

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 5-01 | 工厂模式在这个项目里是怎么实现的？举一个具体文件名 | ⭐⭐ | 工厂模式 | 六张注册表 + 六个**纯函数**工厂：`src/libs/provider_registry.ts`（名字 → 创建函数）+ `src/libs/{llm/llm_factory,embedding/embedding_factory,splitter/splitter_factory,vector_store/vector_store_factory,reranker/reranker_factory,evaluator/evaluator_factory}.ts`；统一 **async**、只吃**子配置段**（`settings.llm` / `settings.embedding` / `settings.ingestion`）；未注册一律抛 `UnsupportedProviderError`（消息带已支持列表），**不静默兜底**；注册表**可注入**（`createXxx(cfg, registry = defaultRegistry)`）→ 测试注入 Fake 表不污染生产表 |
| 5-02 | 要新增一个 LLM Provider（如 Claude），需要修改哪些文件？不需要修改哪些？ | ⭐⭐⭐ | 扩展点 | 只改 **3 处**：①新建 `src/libs/llm/your_llm.ts`，继承 `BaseLLM` 实现 `chat()`；②`llm_factory.ts` 里在默认注册表加一行；③`config/settings.yaml` 改 `llm.provider`（凭据放 `settings.local.yaml`）。**不用改**：`src/ingestion/`、`src/core/`、`src/mcp_server/` 任何一行（业务只依赖 `BaseLLM`）。设计要点：provider 差异收敛在**工厂阶段**（Azure 靠部署名、Ollama 协议不同单独实现但共用 `ollama_http.ts`），`chat()` 逻辑只写一份 |
| 5-03 | `settings.yaml` 里的 `retrieval.rerank_backend` 字段有哪几个合法值？ | ⭐ | 配置结构 | 我们的 rerank 是**独立 section**（ADR：便于工厂按 section 路由，而不是塞在 `retrieval` 里）：`rerank.backend` 合法值 `none` / `cross_encoder` / `llm`；另外注意两个命名差异：`vector_store.backend`（不是 provider，按 spec 3.3.5）、splitter 的配置段是 `settings.ingestion` + 选型键 `cfg.splitter` |
| 5-04 | Chroma 相对于 Qdrant/Milvus 的核心优势是什么？什么场景考虑换掉它？ | ⭐⭐ | 存储选型 | 原版是 Chroma（嵌入式、零部署）；我们换成 **`@lancedb/lancedb`**：TS 原生、可内嵌（JS 版 chromadb 需要独立 server）、HuggingFace 出品；踩过的坑：**维度不一致会静默 pad `null`** → 自己从 `table.schema()` 解析 `FixedSizeList[n]` 记维度、写前拦截；`collection_name` = 表名、metadata 存 `metadata_json` 字符串列、懒建表、`mergeInsert` 幂等 upsert；什么时候换：要分布式/多租户、要把 metadata 提升成列做过滤下推、高并发写入 |
| 5-05 | BaseEmbedding 接口最核心的方法是什么？签名是怎样的？ | ⭐⭐ | 接口设计 | `embed(texts: string[]): Promise<number[][]>`；基类还放**共享实现** `embedOne()`（`src/libs/embedding/base_embedding.ts`），并有 3 条契约：**按 `index` 排序**（服务端返回顺序不保证，不排会「第 i 条文本的向量」错位）、空输入不发请求、条数与维度运行时校验；参数名与 `config/settings.yaml` 同名（snake_case：`max_tokens`、`chunk_size`）；抽象用 `abstract class` 而不是 `interface`，就是为了能放这些共享实现 |
| 5-06 | 配置驱动切换的流程是什么？需要重启服务吗？ | ⭐ | 配置管理 | `config/settings.yaml`（模板，入库）+ `config/settings.local.yaml`（本地覆盖，gitignore）→ `loadSettings()` **深合并**后统一 zod 校验（`{ withLocal: false }` 可关）→ **需要重启进程**（懒加载会**缓存 promise**，不会热更新）；也可以整档切换：`pnpm dashboard --settings config/settings.ollama.yaml` 走本地模型档（数据根 `data/local/`，与云端互不污染）；MCP 侧靠 `settingsPath` 从 `main.ts` 一路透传，服务器与工具读同一份配置 |

---

## 第 6 章：可观测性与 Dashboard

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 6-01 | 项目里的 Trace 分哪两类？分别记录什么链路的数据？ | ⭐ | Trace设计 | 实际是 **3 类**（`TraceType`）：`query`（查询链路）/ `ingestion`（摄取链路）/ `evaluation`（课 7 加的评估）；每条以 `trace_id` 为核心，落 `logs/traces.jsonl`（`src/observability/jsonl.ts` 的 `appendJsonl`，一行一 JSON、append-only）；`TraceContext`（`src/core/trace/trace_context.ts`）靠**显式传参**而不是全局单例（并发会串味），落盘由 `TraceCollector`（`createTraceCollector(settings.observability)`）决定：**旁路不抛**、自己补 `finish()`、`WeakSet` 幂等、`trace_enabled:false` 一条都不写 |
| 6-02 | Query Trace 记录了哪 5 个阶段？每阶段记录了什么关键数据？ | ⭐⭐ | Query Trace | 我们的段名（不改课 3/4 既有名字，用父子 + 映射表对齐 spec 5 段）：`query_processing`（`keyword_count` / `filter_keys`）· `hybrid.recall`（**父 span**）▸ `dense.embed` + `dense.query` / ▸ `sparse.load` + `sparse.score` + `sparse.fetch`（空则写 `sparse.skip{reason}`）· `fusion`（`method:'rrf'`, `k`, `candidates`, `fused`, `filtered`, `limit`）· `rerank.rank`（`backend` / `fallback` / `candidates`）；课 8 又加了**排名快照** `dense.query.top` / `sparse.score.top` / `fusion.top` / `rerank.rank.{before,after}`（保序 + 截断 10 条 + 6 位小数）与 `meta`（问句、collection）；`structuredContent.trace_id` 把 id 回给调用方 |
| 6-03 | Ingestion Trace 记录了哪 5 个阶段？各阶段记录了什么？ | ⭐⭐ | Ingestion Trace | 段名：`integrity`（+ `integrity.skip`）/ `load`（图片数、解析器）/ `split`（chunk 数）/ `transform`（各 transform 处理量）/ `encode`（内含 `dense_encoder` / `sparse_encoder`，**按批多次**）/ `store`（`bm25_upsert` / `image_register`）；另有 `ingestion.failed`；**注意名字与 spec 的 embed / upsert 不同**（已知差异，映射表写在 `docs/lessons/lesson-06.md` 第三节）；三条出口（`skipped` / `success` / 失败）都会 collect |
| 6-04 | Dashboard 有哪 6 个功能页面？各页面的核心功能是什么？ | ⭐⭐ | Dashboard设计 | 前端 `web/src/pages/`：`OverviewPage`（配置卡 + 集合统计 + trace 计数）· `DataBrowserPage`（文档/Chunk 详情 + 删除）· `IngestionManagerPage`（上传 + 摄取 + 进度）· `IngestionTracesPage`（阶段瀑布图）· `QueryTracesPage`（两路对比 + Rerank 前后 + 文件名反查）· `EvaluationPage`（跑评估 + 历史）；后端 `src/dashboard/server/server.ts`：**`node:http` + 12 条正则路由** + zod 校验 + 统一错误体 + 静态托管；长任务 = `JobRegistry`（起任务 + 800ms 轮询，不用 SSE）；**只绑 `127.0.0.1`**、无鉴权；前端 React 19 + Ant Design 6，不引 router（`location.hash`）和图表库（手写瀑布图） |
| 6-05 | 为什么说 Dashboard 可以"自动适配"更换组件？具体机制是什么？ | ⭐⭐⭐ | 动态渲染 | 页面不写死组件名，只读 trace 里的 `data.backend` / `method` / `provider` 与通用形状的 `stages[]`（`stage / span_id / parent_span_id / started_ms / duration_ms / data`）→ 换 reranker 或换 embedding provider，页面**不用改代码**就能显示；前端可视化逻辑抽成 `web/src/lib/*.ts` 纯函数（`waterfallLayout` 用 `started_ms` 让并行两路并排 / `rankDiff` 名次升降 / `sparseEmptyText` / `progressPercent`）并用 node 环境 vitest 单测 |
| 6-06 | 全链路白盒化解决了 RAG 系统的什么核心痛点？ | ⭐ | 可观测价值 | 传统 RAG 是「黑盒」，说不清「为什么选了这个文档」；trace + 瀑布图 + 排名快照把每个中间状态摊开，能精准定位 bad case。**我们自己的真实例子**（面试很好讲）：Query 追踪页显示 Sparse 召回恒为 0，但因为空的时候没有 `sparse.skip` 段、页面只有一句「这一路没有召回」，**可观测性缺失把真 bug 伪装成了正常现象** —— 补上 `reason` 四档（`no_keywords` / `no_index` / `no_match` / `no_store_record`）后一眼看出原因，并顺手修了「不传 collection 就跳过稀疏路」的真 bug |

---

## 第 7 章：评估体系

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 7-01 | Hit Rate@K 是什么指标？衡量什么？ | ⭐ | 评估指标 | `hit_rate`（`src/libs/evaluator/custom_evaluator.ts`）：Top-K 里**至少命中一条** ground truth 的样本比例 → 衡量**能不能找到**（对排名完全不敏感，第 1 名和第 3 名一样算命中）；`@K` = 显式 `topK`，没给就用**实际返回条数**（否则「返回 1 条且命中」会被算成 0.63 分，但那是召回少、不是排序差）；真机 `golden` 集合 13 条样本 → **hit_rate 1.0000**（阈值 0.90） |
| 7-02 | MRR（Mean Reciprocal Rank）是什么？和 Hit Rate 的区别？ | ⭐⭐ | 评估指标 | `mrr` = 每条样本 `1/rank`（**只看第一个命中**）的均值 → 衡量「找到的排第几」；和 `hit_rate` 的区别 = 位置敏感；真机 **mrr 0.9038**（阈值 0.80）。课 7 又补了 **`ndcg`**（二值相关性 `DCG = Σ rel_i/log2(i+1)`，`IDCG` 按 `min(|相关|, K)` 截断）→ 真机 **0.9010**（阈值 0.85）：只有 NDCG 对「其余相关项的位置」敏感。三个指标回答三件事：找到没 / 第一个排第几 / 整个排序好不好 |
| 7-03 | Faithfulness 指标衡量什么？和 Answer Relevancy 有什么区别？ | ⭐⭐ | Ragas指标 | 概念上：Faithfulness = 生成的答案是否**有检索文档支撑**（防幻觉）；Answer Relevancy = 答案是否**回答了问题**。TS 侧按 `LEARNING_PLAN §4` 把 Ragas 换成**自研 LLM-as-judge**：`LlmJudgeEvaluator`（`libs/evaluator/llm_judge_evaluator.ts`）只实现 **`context_precision`**（把「问题 + k 个片段」交 LLM 逐条判相关，分值 = 相关数 / k，**不需要参考答案、也不用生成答案**）；`faithfulness` / `answer_relevancy` **刻意不做**——它们要评「生成的答案」，而本链路不生成答案（MCP 返回拼接引用）；`CustomEvaluator` 构造期遇到 `faithfulness` 会抛 `LibsError`（配了会 fail-fast，不静默跳过） |
| 7-04 | 项目支持哪几个评估框架？如何同时启用多个？ | ⭐⭐ | 评估框架 | 原版是 Ragas / DeepEval / 自定义指标；我们注册的是 **`custom_metrics`**（hit_rate / mrr / ndcg）和 **`llm_judge`**（context_precision），`ragas` / `deepeval` 枚举值**保留但未注册**（配了会 `UnsupportedProviderError`，比静默跳过诚实）；同时启用：`evaluation.backends: [custom_metrics, llm_judge]` → `createEvaluators()` 返回**数组**、全有或全无；并行执行 + 汇总归 `CompositeEvaluator`（`src/core/evaluation/composite_evaluator.ts`，自己也是 `BaseEvaluator` → 跑同一份契约）：`Promise.all`、子 evaluator 抛错**整体抛**、同名指标冲突抛 `LibsError`、空数组构造期 fail-fast |
| 7-05 | 评估闭环的核心价值是什么？"凭感觉调优"有什么风险？ | ⭐ | 评估价值 | 它是**唯一能回答「改了到底有没有变好」的东西**：改 `chunk_size` / 调 `rrf_k` / 换 reranker 之后看 `hit_rate` / `mrr` / `ndcg` 的变化（真机基线 1.0000 / 0.9038 / 0.9010）；没有它，改一个指标往往会悄悄破坏另一个。落地点：`src/core/evaluation/{golden_test_set,eval_runner,thresholds}.ts` + `scripts/evaluate.ts`（`pnpm evaluate`，退出码 **0 通过 / 1 阈值未达标或评估失败 / 2 参数·配置·golden set 读不了**，CI 里能 `if pnpm evaluate; then`）；阈值进配置 `settings.evaluation.thresholds`（`>=` 语义、**配了阈值但报告里没这个指标 = 不通过**）；ground truth 是**双轨**（`expected_chunk_ids` ∪ `expected_sources` 文件名 —— chunk id 含内容哈希，改 `chunk_size` 会全变，把 id 写死等于「调参即全红」） |

---

## 第 8 章：测试体系与工程质量

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 8-01 | 项目测试分哪三层？各层的职责是什么？ | ⭐ | 测试分层 | `tests/unit/`（纯逻辑 + Fake，例：`bm25-scorer` / `trace-context` / `custom-evaluator`）· `tests/integration/`（组件协作，例：`ingestion-pipeline` / `hybrid-search` / `dashboard-server` / `vector-store-contract`）· `tests/e2e/`（真子进程与真链路，例：`mcp-client`（spawn 真 MCP Server）/ `ingest-cli` / `query-cli` / `evaluate-cli` / 门控的 `recall` 与 `corpus-tools`）；当前 `pnpm test` = **80 files（74 passed / 6 skipped）/ 1038 tests（1029 passed / 9 skipped）**，默认秒过、离线、不花钱（要联网/花钱的一律 `describe.skipIf(!process.env.RUN_*_TESTS)` 门控） |
| 8-02 | 为什么 BM25 要有"roundtrip"测试？这个名字意味着什么？ | ⭐⭐ | 测试策略 | `tests/unit/bm25-indexer.test.ts`：`build → 落盘（tmp+rename）→ load（zod 校验）→ score` 的**完整往返**，断言数值一致、脏 JSON 抛 `LibsError`（带集合名与路径）；为什么死盯它：序列化最容易悄悄丢精度/丢键 —— 我们的真例子是**实测 zod 4.6.7 的 `z.record` 会丢掉 `__proto__` 键**（内部赋值触发原型 setter），于是 `terms` 改用 `Object.entries` + `Object.fromEntries` 重建；同类还有「手算值钉进测试」：`tf=1, dl=avgdl → 分数 = idf`、`tf 1→2` 比值 1.375（证明饱和）、`dl=20, avgdl=10` → `2.2/3.1`（证明长度归一） |
| 8-03 | `test_ingestion_pipeline.py` 属于哪层测试？应该测什么？ | ⭐⭐ | 测试定位 | TS 对应 `tests/integration/ingestion-pipeline.test.ts`（15 条）→ **集成测试**：注入 Fake embedding / LLM / vision（不打网络、不花钱），跑 `integrity → load → split → transform → encode → store` 的组合行为；断言幂等 skip（第二次 `status: 'skipped'` 且 **embedding 调用次数不增**）、失败带 `IngestionError{stage}`、三条出口都 collect trace；**不 mock 核心业务逻辑** |
| 8-04 | `conftest.py` 在 pytest 中的作用是什么？项目里用它来做什么？ | ⭐⭐ | pytest机制 | vitest 没有 conftest，等价物是 `tests/fixtures/*.ts`（`stub_fetch.ts` / `vector_store.ts` 的 `InMemoryVectorStore` + `runVectorStoreContract` / `reranker.ts` / `evaluator.ts` / `chunk.ts` / `pdf_factory.ts`（手写 PDF 生成器）/ `llm.ts` / `vision.ts`）+ `vitest.config.ts`（`@/` alias、`testTimeout=30s`）；最有价值的一类夹具是**契约函数**：一份 `runVectorStoreContract()` 让内存 Fake 与真 LanceDB **跑同一份断言**，只要它绿，抽象就真的挡住了实现差异 |
| 8-05 | E2E 测试中的 Dashboard Smoke Test 是如何在不启动真实服务器的情况下测试的？ | ⭐⭐⭐ | 测试工具 | 原版用 Streamlit AppTest（进程内无头渲染）；我们没有 Streamlit，对等做法是三层：①`tests/integration/dashboard-server.test.ts` 注入 Fake/真 backend 直接调 HTTP handler（含 upload 的 201/400/413/500、`/api/chunks/resolve` 等）；②前端**逻辑下沉成纯函数**（`web/src/lib/{trace,jobStore}.ts` 的 `waterfallLayout` / `rankDiff` / `sparseEmptyText` / `jobStore` 12 条）用 node 环境 vitest 测，不引 jsdom；③`pnpm web:build`（产物 `web/dist` ~1.1MB）+ `pnpm typecheck:web` 保证能构建；真机 smoke 是人工点页面（`pnpm dashboard --settings config/settings.ollama.yaml`） |

---

## 第 9 章：存储与持久化架构

| # | 题目 | 难度 | 考察要点 | 参考答案要点（TS 版） |
|---|------|------|---------|------------|
| 9-01 | 为什么项目选择 SQLite 而不是 MySQL/PostgreSQL？ | ⭐ | 存储选型 | **零部署**：`node:sqlite` 是 **Node 24 内置**模块（连依赖都不用装，代价是启动会打一条 ExperimentalWarning）；本地优先、单文件；WAL 支持读写并发；两张表 `ingestion_history`（PK `(file_hash, collection)`）与 `image_index`；上云要换 PG 时只需换 `FileIntegrityChecker` / `ImageStorage` 抽象的实现（`src/libs/sqlite.ts` 是唯一碰 sqlite 的地方，统一开 `journal_mode=WAL` + `busy_timeout` + 自动建父目录） |
| 9-02 | WAL（Write-Ahead Logging）在 SQLite 中如何保证并发安全？ | ⭐⭐⭐ | 并发机制 | 写操作先 append 到 `-wal` 日志、再 checkpoint 合并回主库 → **读不被写阻塞**（多 reader + 1 writer 并发），比传统 rollback journal 的读写互斥好；代价是 `-wal` / `-shm` 两个附带文件，且跨进程写要配 `busy_timeout`（我们在 `sqlite.ts` 里设了）；对本项目的实际收益：Dashboard 读统计（`listCollectionStats`）与摄取写历史可以同时进行 |
| 9-03 | ChunkID 的生成算法是什么？为什么选择这种方式？ | ⭐⭐ | ID设计 | 我们的 id = **`{doc_id}_{chunk_index:04d}_{sha256(text)[:8]}`**，其中 `doc_id = sha256(文件字节)[:16]`；**确定性**（无随机）→ 相同内容永远相同 id → 直接当主键做 `mergeInsert` 幂等 upsert；`doc_id` 同时是 tool 侧 `get_document_summary` 的入参（`substr(file_hash,1,16)` 就能反查历史）。代价：内容改一个字符 → id 变 → 旧块成**孤儿**（v1 不清理，清理钩子 `removeByChunkIds` / `deleteByDocHash` 已备好，等「按 metadata 查」的接口到位再做） |
| 9-04 | BM25 索引数据当前用什么格式持久化？有什么升级路径？ | ⭐⭐ | BM25持久化 | 现状：**每集合一个 JSON 文件** `{bm25_dir}/{collection}.json`，形状 `{terms: {term: {idf, df, postings: [{chunk_id, tf, doc_length}]}}}`；**tmp + rename 原子写**（半截 JSON 会让 `load` 直接炸）；`load` 用 zod 校验、坏数据抛 `LibsError`（带集合名与路径）；`upsert` 先按 `chunk_id` 摘旧 postings 再整体重算 N / df / avgdl（不做增量计数器：计数漂移是静默错分）。好处：人可读可 diff、可 `jq`。升级路径：迁 SQLite（倒排 + 统计）或换成真搜索引擎（把 BM25 后端做进 `libs`，对上 `SparseRetriever` 的接口） |
| 9-05 | `delete_document` 操作为什么要清理 FileIntegrityDB？不清理会怎样？ | ⭐⭐⭐ | 数据一致性 | `ingestion_history` 记的是「这个 `(file_hash, collection)` 已经成功摄取过」；不删 ✅ 记录 → 下次摄取同一文件 `shouldSkip` 为真 → **永远被跳过、再也进不来**（而且你会以为删干净了，实际库里还留着 chunk）。我们的实现：`SQLiteIntegrityChecker.removeRecord(docId, collection?)` 按 `substr(file_hash,1,16)` 删；删除是跨 4 个存储（LanceDB / BM25 / 图片 / 历史）的**尽力而为**，返回 `DeleteResult{…, errors[], complete}`——`complete=false` 时页面会明确列出哪里没删掉，而不是只给一个 500 |

---

## 题库统计

> **2027-01-02 更正**：下表按实际行数重新点算 —— 原表把第 2 章写成 18 题 / 合计 71 题，实际是 **第 2 章 22 题（2A 5 + 2B 4 + 2C 5 + 2D 5 + 2E 3）/ 合计 75 题**；难度分布也一并改正。
> 题号与题目本身**一个都没动**（只改写了「参考答案要点」为 TypeScript 本仓库口径），所以 `review_progress.md` 里已完成的 1-01 依然有效。

| 章节 | 题数 | ⭐基础 | ⭐⭐进阶 | ⭐⭐⭐深挖 |
|------|------|--------|----------|----------|
| 第1章：项目全景 | 8 | 3 | 4 | 1 |
| 第2章：摄取流水线 | 22 | 3 | 14 | 5 |
| 第3章：检索流水线 | 11 | 1 | 5 | 5 |
| 第4章：MCP服务 | 7 | 2 | 4 | 1 |
| 第5章：可插拔架构 | 6 | 2 | 3 | 1 |
| 第6章：可观测性 | 6 | 2 | 3 | 1 |
| 第7章：评估体系 | 5 | 2 | 3 | 0 |
| 第8章：测试体系 | 5 | 1 | 3 | 1 |
| 第9章：存储架构 | 5 | 1 | 2 | 2 |
| **合计** | **75** | **17** | **41** | **17** |

---

## 附录：踩坑索引（配合 `references/pitfalls.md` 用）

> 每条坑的完整「现象 / 根因 / 修法 / 一句话讲法」都在 **`references/pitfalls.md`**（单一事实源，44 条）。
> 这里只做**按章索引**：做到哪道题，顺手看它有没有挂坑 —— 「你踩过什么坑」是面试里最能证明真做过的题。

| 章 | 相关题号 | 坑（ID） | 一句话 |
|---|---|---|---|
| 第 1 章 | 1-04 | P-01 | 装不上先查 npm registry（全局还指着失效的内网源） |
| 第 4 章 | 4-01 · 4-03 | P-02 · P-03 · P-04 · P-29 | SDK 结果类型要显式映射 / 联合类型先收窄 / **stdout 只能是协议帧** |
| 第 4~5 章 | 4-04 · 5-06 | P-31 | 懒加载缓存 **promise** 而不是结果（否则并发造两套客户端） |
| 第 5 章 | 5-04 · 5-05 · 5-06 | P-06 · P-07 · P-12 · P-43 | 参数名一致性（tsc 帮我抓过）/ 测试别断言配置取值 / OpenAI 兼容接入 embedding / 换 embedding 要物理隔离数据根 |
| 第 3 章 | 3C-02 · 3C-03 · 3C-04 | P-08 · P-09 · P-13 · P-27 | transformers.js 不读 env / q8 + 本地权重 8.59s→112ms / `think:false` 25s→2s / 精排必须 timeout + fallback |
| 第 2 章 | 2B-01 · 2C-02 · 2D-01 · 2D-04 · 2D-05 | P-11 · P-14 · P-15 · P-16 · P-19 · P-23 | 切分库 **JS 版**和 Python 版不一样 / 向量断言比方向不比元素 / 维度静默 pad null / 「半成功」/ **IDF 负分** |
| 第 2/8/9 章 | 2E-02 · 8-02 · 9-04 | P-17 · P-18 · P-20 · P-21 · P-22 | zod 丢 `__proto__` / BM25 原子写 / 坏 PNG 夹具 / **`startsWith` 判越界** / 真机照的是配置形态 |
| 第 3 章 | 3B-01 · 3B-03 · 3C-01 | P-24 · P-25 · P-39 | allSettled 单路降级 / 过滤顺序不能反 / **稀疏路 fan-out + skip reason** |
| 第 6 章 | 6-01 · 6-02 · 6-04 · 6-06 | P-30 · P-32 · P-33 · P-37 · P-38 · P-40 · P-41 | trace 不能是全局单例 / trace 始终创建 / collector 旁路不抛 / **jobStore** / 默认值不写死 / 轻量反查 / 字节流上传 |
| 第 7 章 | 7-04 · 7-05 | P-34 · P-35 · P-36 | 评估要关掉 LLM 精炼 / 双轨 ground truth / **missing 即不通过** |
| 第 8 章 | 8-01 · 8-04 | P-10 · P-44 | `RUN_*_TESTS` 门控 / 测试路径一律指 tmpdir |
| 环境 | — | P-42 | Clash fake-IP 挡住 `ollama pull` → 走代理的临时 serve + `/api/pull` |
| 课 0 | 1-04 | P-05 | pnpm 10 默认拦依赖 build scripts |

### 面试里怎么用这些坑

- **被问「你遇到过什么难题」**：从 P-39 / P-21 / P-17 里挑一个，讲「现象 → 根因 → 修法 → 回归测试 → 后来怎么防」。
- **主动抛**：答完混合检索可以补一句「稀疏路我们踩过一个坑：不传集合就整路跳过，当时页面还看不出来 —— 后来补了 `sparse.skip{reason}`」。
- **别背合集**：一次只讲 1~2 个，讲透比列清单强；`pitfalls.md` 末尾有 **Top 6 必背**。
