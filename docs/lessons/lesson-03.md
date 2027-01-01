# 课 3 学习总结 · Ingestion 管线（对应 DEV_SPEC C1~C15）✅

> **状态**：✅ 完成（2027-01-01）。`pnpm ingest --collection docs --path docs/` 可跑通；重复运行第二次自动跳过。
> 面试题详细版：`docs/INTERVIEW_QA.md` 课 3（**6 题**）。决策记录：`AGENTS.md` §6 ADR；过程记录：`docs/SESSION_LOG.md` 会话 5。

---

## 〇、spec 出处速查（我们做的 ↔ DEV_SPEC 位置）

| 我们做的 | DEV_SPEC 出处 |
|---|---|
| 核心数据模型（Document / Chunk / ChunkRecord + `[IMAGE: id]`） | C1（L2344~2367） |
| SHA256 幂等 + SQLite 历史（`(file_hash, collection)` 主键） | C2（L2369~2387） |
| Loader（`unpdf` 解析 PDF + 文本 + 图片落盘） | C3（L2389~2410） |
| DocumentChunker（id / 元数据继承 / 图片分发 / offset） | C4（L2412~2443） |
| ChunkRefiner（规则去噪 → 可选 LLM） | C5（L2445~2518） |
| MetadataEnricher（title / summary / tags） | C6（L2520~2529） |
| ImageCaptioner（B8/B9 Vision LLM 归在这里落地） | C7（L2531~2548） |
| DenseEncoder / SparseEncoder / BatchProcessor | C8~C10（L2550~2564） |
| BM25Indexer（倒排索引落盘） | C11（L2577~2591） |
| VectorUpserter（调 libs vector_store） | C12（L2593~2607） |
| ImageStorage（`image_index` 登记） | C13（L2609~2632） |
| Pipeline 编排 + 失败处理 | C14（L2634~2653） |
| `scripts/ingest` CLI（`--collection/--path/--force`） | C15（L2655~2661） |
| **本课不做**：BM25 **查询打分**（`search()`） | 课 4 的 D3（L2698~）—— C11 只建索引 |
| **本课不做**：`RetrievalResult` / dense/sparse 检索 / RRF | 课 4 的 D1~D10 |
| **本课不做**：traces.jsonl 落盘（只做 `TraceContext` 最小兼容层） | 课 5 的 F1~F2 |
| **本课不做**：孤儿清理（文档变了留下的旧 chunk id） | v1 明确不删（钩子已备好，见 ADR） |

---

## 一、今天学到的原理（12 条）

1. **幂等设计的第一原则：省钱的判断要放在花钱之前**。`(file_hash, collection)` 双键 + `shouldSkip` 只在 `success` 时为真；算完 SHA256 就决定 skip，**不能等到编码之后**（embedding 按 token 计费）。
2. **`failed` 必须能重试**：`shouldSkip` 只在 success 时为真 ⇒ 失败记 success 等于把这份文件永久拉黑。所以 `markSuccess` 放在**最后一步**。
3. **id 里放内容哈希 = 换来幂等，也要付孤儿清理的代价**。`{doc_id}_{index:04d}_{sha256(text)[:8]}`：同内容同 id（可覆盖），内容一改 id 就变（旧块残留）。清理要「按 source_path 反查」，当前 `BaseVectorStore` 没有这个能力 → v1 宁可不删。
4. **两层结构：纯文本工具 vs 业务适配器**。libs 的 `splitter` 只懂 `string → string[]`；`DocumentChunker` 才知道 chunk id、metadata、图片分发、offset。换切分策略不动业务，改业务不动切分。
5. **每层只做自己看得见的事**：Sparse 编码期只看得到一块 chunk ⇒ 只给 `tf + doc_length`（且**不归一化**）；N / df / avgdl 是语料级 ⇒ 归 `BM25Indexer` 在整批上算。
6. **Transform 是「原地增强」的不变量**：数量与顺序不变、不改 id/offset、单块失败保原文（`transformEach` 模板方法）。身份字段一改，重跑就会多一套记录。
7. **占位符 + metadata 两张皮**：文本里 `[IMAGE: id]` 让结果**看得见**图，metadata 里 `path/offset` 让程序**找得到**图；二进制进不了 embedding 输入。
8. **降级是硬要求**：PDF 图片抽取失败只 warn、不阻塞文本解析；LLM 去噪失败退回规则版；Vision 关闭时不读 prompt、不需要客户端。
9. **原子写（tmp + rename）**：直接写目标文件，进程中途挂掉会留半截 JSON，下次 `load` 就炸；同目录 rename 是原子的。
10. **校验落盘数据，别信它**：`BM25Indexer.load` 用 zod 校验 + 坏 JSON 直接抛 `LibsError`（带集合名与路径），不让脏索引流进课 4 的打分。
11. **第三方库行为先实测再采信**：本课实测 **zod 4.6.7 的 `z.record` 会丢掉 `__proto__` 键**（内部赋值走原型 setter）→ `terms` 改用 `Object.entries` + `Object.fromEntries`。
12. **可测的 CLI**：逻辑写成「返回退出码的函数」+ 底部判断 `import.meta.url === pathToFileURL(argv[1]).href` 才执行；这样 e2e 能注入 Fake（不联网不花钱），命令行又不受影响。

---

## 二、代码地图（15 个新文件 + 9 个 libs/core 增补）

| 模块 | 文件 | 一句话 |
|---|---|---|
| 契约 | `src/core/types.ts` | `Document` / `Chunk` / `ChunkRecord`（zod 单一来源）+ 占位符正则与 `extractImageIds` / `stripImagePlaceholders` |
| | `src/core/tokenizer.ts` | `Intl.Segmenter` 统一分词口径（C6 的 tags 与 C9 的 sparse 共用一份） |
| | `src/core/trace/trace_context.ts` | 最小兼容层：`measure()` 包「计时 + 异常留痕 + 原样抛出」；课 5 只换实现 |
| 基础设施 | `src/libs/sqlite.ts` | `node:sqlite` 封装（父目录自动建 + WAL + busy_timeout） |
| | `src/libs/loader/file_integrity.ts` | `FileIntegrityChecker` 抽象 + `SQLiteIntegrityChecker`（`computeSha256` 放基类） |
| | `src/libs/json_output.ts` | `extractJsonBody` 剥掉 ``` 围栏 + zod 校验（LLM 输出不可信） |
| Loader | `src/libs/loader/base_loader.ts` | 共享 `readSource`（读字节 + SHA256）/ `titleOf` |
| | `src/libs/loader/pdf_loader.ts` | `unpdf`：按页取文本、图片落盘、占位符追加页尾 + 失败降级 |
| | `src/libs/loader/text_loader.ts` | Markdown / 纯文本 |
| | `src/libs/loader/loader_factory.ts` | **按扩展名**选型（不是按配置段）；未知扩展名抛错并列出已支持 |
| Vision | `src/libs/vision/{base_vision_llm,openai_vision_llm,vision_factory}.ts` | 最小 Vision LLM（图片 base64 → 文本描述），`fetch` 可注入 |
| 切分 | `src/ingestion/chunking/document_chunker.ts` | id 生成 / 元数据继承 / 按占位符分发图片 / offset 定位（overlap 回退） |
| 变换 | `src/ingestion/transform/base_transform.ts` | 契约：数量顺序不变 + 单块异常隔离（`transformEach`） |
| | `chunk_refiner.ts` | 规则去噪（页眉页脚、分隔线、HTML 残留、零宽字符）→ 可选 LLM |
| | `metadata_enricher.ts` | `title/summary/tags` 规则兜底 → LLM 增强（失败退回规则） |
| | `image_captioner.ts` | 按 `ImageRef.path` 读图 → Vision → 写回 chunk（`enabled=false` 零成本） |
| | `prompt_template.ts` | prompt 文件加载 + `{text}` 占位符校验 + 渲染 |
| 编码 | `src/ingestion/embedding/dense_encoder.ts` | `embeddingTextOf`（剥占位符 + 折叠空白）→ embedding；条数/维度校验 |
| | `sparse_encoder.ts` | 只产 `{terms: tf, doc_length}`（**不归一化**） |
| | `batch_processor.ts` | `splitBatches` 纯函数 + 两路编码汇合 + 每批 trace |
| 存储 | `src/ingestion/storage/bm25_indexer.ts` | 倒排索引 `{terms: {idf,df,postings}}`；`build/upsert/load/removeByChunkIds`；tmp+rename 原子写 |
| | `vector_upserter.ts` | `ChunkRecord → VectorRecord`；复用 `chunk.id`；metadata 压平（`{key}_json`）；先转换再写 |
| | `image_storage.ts` | `image_index` 表 + `idx_collection/idx_doc_hash`；只登记不写字节 |
| | `collection_name.ts` | `assertCollectionName`（防路径穿越，C11/C13 共用） |
| 编排 | `src/ingestion/pipeline.ts` | 六阶段 + 幂等前置 + `IngestionError{stage}` + `stage()` 模板 + `createIngestionPipeline` 按需造客户端 |
| CLI | `scripts/ingest.ts` | `parseIngestArgs` / `collectFiles` / `runIngestCli`；退出码 0/1/2；`pnpm ingest` |

测试夹具（`tests/fixtures/`）新增：`chunk.ts`（`makeChunk/makeChunks`）、`splitter.ts`（`FakeSplitter`）、`pdf_factory.ts`（手写 PDF 生成器，含图片页）、`embedding.ts`（`FakeEmbedding`）、`llm.ts`、`vision.ts`、`noisy_chunks.json`。

---

## 三、验证结果（当时真实输出）

- `pnpm test` → **49 files（45 passed / 4 skipped）/ 605 tests（601 passed / 4 skipped）**（课 2 结束时是 26 files / 286 tests）
- `pnpm typecheck` → 0 错
- 本课新增测试文件 21 个：unit 19（`core-types` / `trace-context` / `file-integrity` / `ingestion-settings` / `pdf-loader` / `loader-factory` / `document-chunker` / `transform-contract` / `chunk-refiner` / `metadata-enricher` / `image-captioner` / `vision-llm` / `tokenizer` / `dense-encoder` / `sparse-encoder` / `batch-processor` / `bm25-indexer` / `vector-upserter` / `image-storage`）+ integration 1（`ingestion-pipeline`，15 条）+ e2e 1（`data-ingestion`，12 条）
- CLI 冒烟：`pnpm ingest --help` → 退出码 0（用法里列出支持类型 `.markdown, .md, .pdf, .txt`）
- 幂等证据：e2e 第二次运行 `status: skipped` 且 `embedding.calls.length` 不增；集成测试同样断言
- 新增依赖：`unpdf@3.1.1`

---

## 四、面试题速览（详细版见 `docs/INTERVIEW_QA.md` 课 3，共 6 题）

| # | 题目 | 一句话答案 |
|---|---|---|
| Q1 | 怎么做到重复摄取不花第二次钱？幂等键为什么带 collection？ | SHA256 + `(file_hash, collection)` 主键；`shouldSkip` 只在 success 为真；**跳过在编码之前** |
| Q2 | chunk id 怎么生成？为什么它又是孤儿问题的根源？metadata 为什么压平？ | `{doc_id}_{index:04d}_{hash8}`；含内容哈希 → 改文变 id；VectorStore metadata 只吃标量 → `{key}_json` |
| Q3 | 图片怎么进 RAG？为什么占位符 + metadata 两张皮？ | 文本看得见、metadata 找得到；字节由 loader 写盘、chunker 按占位符分发、ImageStorage 只登记 |
| Q4 | BM25 索引存什么？为什么 Sparse 只给 tf + doc_length？IDF 为什么为负？ | N/df/avgdl 是语料级 → 归 C11；`ln((N−df+0.5)/(df+0.5))` 在 `df>N/2` 为负；`upsert` 摘旧后整体重算 |
| Q5 | 失败怎么定位？为什么异常带 stage？为什么 markSuccess 放最后？ | `stage()` 五件套 + `IngestionError{stage}`；记早了会让失败变「永远跳过」 |
| Q6 | CLI 怎么既真能跑又好测？退出码怎么定？ | `runIngestCli(argv, deps)` 返回退出码 + 底部判断是否直接执行；0/1/2 三态；目录过滤、显式文件不过滤 |

### 延伸问答（可能被追问）

- **为什么 `markFailed` 要把 `chunk_count` 清成 null？** 失败那次没有可信块数，留着旧数字会误导排障。
- **跳过时为什么还返回 `chunk_count`？** 从历史里读（`getHistory`），让 CLI 摘要仍然有意义。
- **含代码块的 chunk 为什么会超过 `chunk_size`？** 代码块保护用占位符「先藏后放」，占位符不可再切 → 契约第 3 条的显式例外（有测试钉住）。
- **为什么 Sparse 编码要剥掉 `[IMAGE: id]` 占位符？** 否则 `IMAGE` 变成全语料高频词，污染 BM25 权重（分词默认已剥，且不区分大小写、丢单字符与纯数字）。
- **`--force` 与 `--settings` 为什么必须存在？** `--force` 换分词/embedding 策略后要重算；`--settings` 让 e2e 把所有路径指到 `os.tmpdir()`，不碰仓库 `data/`。
- **v1 不做孤儿清理，会不会导致检索召回重复内容？** 会（旧块还在库里），但这是**可观测的**（多出来的结果正文是旧版）；悄悄删错数据更难查。等课 4 有了按 metadata 查的能力再做「重摄取清理」。

---

## 五、下一步

- **课 4 · 检索链路（spec D1~D10）**：`QueryProcessor`（关键词 + filters 结构）→ `DenseRetriever`（query embedding + `VectorStore.query` → `RetrievalResult`）→ `SparseRetriever`（读 `{bm25_dir}/{collection}.json` 打分，`getByIds` 补 text/metadata）→ `RRFRanker` 融合 → `HybridSearch`（单路失败降级）→ `CoreReranker`（D6：`Reranker` + fallback + trace 标记）。
- 开课前要定的两件事：**BM25 打分的 IDF 版本**（spec 原式会为负 → 排序可能反常）与 `k1` / `b` 取值（spec §3.x）。
- 课 4 会直接用本课的产物：`BM25Indexer.load()`、`VectorStore.getByIds()`、`ChunkRecord` 的 metadata（含 `{key}_json`）。
