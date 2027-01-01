# 课 4 学习总结 · 检索链路（对应 DEV_SPEC D1~D7）✅

> **状态**：✅ 完成（2027-01-01）。`pnpm query --query "..." --collection corpus` 可跑通（真机 312ms，两路召回 + RRF）。
> 面试题详细版：`docs/INTERVIEW_QA.md` 课 4（**5 题**）。决策记录：`AGENTS.md` §6 ADR；过程记录：`docs/SESSION_LOG.md` 会话 7。

---

## 〇、spec 出处速查（我们做的 ↔ DEV_SPEC 位置）

| 我们做的 | DEV_SPEC 出处 | 代码 |
|---|---|---|
| D1 查询预处理（分词 / 去重保序 / filters 规范化） | D1（L2667~2673） | `src/core/query_engine/query_processor.ts` |
| 检索结果统一形状 `RetrievalResult` | D2（L2675~2696） | `src/core/types.ts`（§4、`parseRetrievalResult`） |
| D2 稠密检索（问句 → 向量 → 向量库 → 统一形状） | D2 | `src/core/query_engine/dense_retriever.ts` |
| BM25 打分公式（恒正 IDF + k1/b） | D3（L2698~2720） | `src/core/query_engine/bm25_scorer.ts` |
| D3 稀疏检索（倒排表打分 → `getByIds` 补正文） | D3 | `src/core/query_engine/sparse_retriever.ts` |
| D4 RRF 融合（只看排名、k 可配、确定性） | D4（L2722~2728） | `src/core/query_engine/fusion.ts` |
| D5 混合编排（并行 + 降级 + 后置过滤） | D5（L2730~2745） | `src/core/query_engine/hybrid_search.ts` |
| D6 精排编排（top_k 截断 + fallback 标记） | D6（L2747~2754） | `src/core/query_engine/reranker.ts` |
| D7 查询脚本（`pnpm query`） | D7（L2756~2765） | `scripts/query.ts` + `src/core/query_engine/query_engine.ts` |

## 一、链路总图

```
用户问题
  │
  ├─ D1 QueryProcessor ── keywords ─▶ D3 SparseRetriever ─┐
  │      (original / keywords / filters)                   ├─ D4 RRF ─▶ D5 后置过滤 ─▶ D6 CoreReranker ─▶ top_k
  └──────────────────────── original ─▶ D2 DenseRetriever ─┘
                                        （并行 = Promise.allSettled，失败那一路被丢掉 = 降级）
```

## 二、每个切片的关键取舍（原理 + 代价）

### D1 QueryProcessor
- **为什么不能自己 `split(' ')`**：BM25 的 tf 是「词项」计数；建索引（C9）与查询（D1）必须共用同一份 `core/tokenizer`（`Intl.Segmenter`。两端切法不一致 = 「索引里明明有却查不到」的经典事故。
- 产出**两种输入**：`original` 给 dense（embedding 自带语义，改写反而丢信息）、`keywords` 给 sparse（去重保序、已小写、≤ 64 个）。
- 三个「不做」：不做停用词表（`minLength=2` + 丢纯数字已够）、不抛「关键词为空」的错（空查询是输入问题，返回 `keywords: []`）、不做查询改写（属课 8）。
- filters 只「校验 + **浅拷贝**」；**数组要单独挡**（`typeof [] === 'object'` → 不挡就会「过滤静默失效」）。

### 配置前置（非 spec 要求但必须补）
- `settings.retrieval.k1/b`（默认 **1.2 / 0.75**）：调参是评估（课 6）的日常动作，写死等于「调参 = 发版」。
- pipeline **给 chunk metadata 盖 `collection`**：BM25 索引与图片按集合分文件，但向量库是**全集合共用一张表**；没有 `collection`，D5 就无法按集合精确过滤。代价写在测试里：`chunk.id` 不含 collection → 同一文件摄取进两个集合会互相覆盖（v1 接受）。

### D2 DenseRetriever
- 薄，但三步各有一个「不花钱 / 不重复 / 不串味」的机会：**topK 校验 fail-fast、空查询短路（0 次 embedding 请求）、一次检索只 embed 一次**。
- **不接 filters**：`BaseVectorStore.query` 只按相似度取 top-k（课 2 契约 4），过滤统一在 D5 后置。
- **不吞异常**：谁有备选方案谁 catch —— 降级策略归 D5。

### D3 BM25 打分（本课最核心）
```
idf(N, df)    = ln(1 + (N − df + 0.5) / (df + 0.5))            ← Lucene 恒正版（ADR）
score(tf, dl) = idf * (tf*(k1+1)) / (tf + k1*(1 − b + b*dl/avgdl))
```
- **恒正 IDF 改在打分侧**：spec 原式 `ln((N−df+0.5)/(df+0.5))` 在 `df > N/2` 时为**负**（小语料几乎必然）→ 含该词的 chunk 反被扣分。选「只改打分公式、不动索引格式」是因为索引是课 3 的契约（测试钉着确切数值与负值）；代价 = 索引里的 `idf` 字段弃用。
- 手算值钉进测试：`tf=1,dl=avgdl → 分数 = idf`；`tf 1→2` 比值 **1.375**（`2*2.2/(2+1.2)`，证明饱和）；`dl=20,avgdl=10` 比值 `2.2/3.1`（证明长度归一）；`b=0` 时长短同分。
- **命中后回向量库 `getByIds`**：倒排表**故意不存正文**（正文只有一份），缺记录的 chunk 直接丢弃、不伪造空 text。
- 退化输入全返 0（`NaN` 混进排序会让顺序随机）；同分按 `chunk_id` 升序 → 可复现。

### D4 RRF
- 只吃**排名**不吃分数：cosine ∈ [0,1]，BM25 无上界，两者量纲不可比。`score = Σ 1/(k + rank)`，`k = settings.retrieval.rrf_k`（默认 60）。
- 两条确定性约定：同分按 `chunk_id` 升序（`<`/`>` 码位比较，不用 `localeCompare`）；**同一路里重复出现的 id 只按最好名次计一次**。
- 不截断（`top_k` 是 D5 的事）、不读输入里的 `score`（有测试钉住「改分数不改顺序」）、不实现 `weighted_sum`（没数据支撑的分支先不写，配置里出现就 fail-fast）。

### D5 HybridSearch
- **`Promise.allSettled` 而不是 `all`**：all 是「一崩全崩」，allSettled 才能「收下成功的那一路」；**两路都失败才抛**（消息里带两侧错因）。
- 顺序固定 `[dense, sparse]`：RRF 里先出现的那一路决定 text/metadata 用谁的。
- **过滤后置**：两路共用一份过滤代码；代价是候选多取一点（`dense/sparse_top_k=20` > `fusion_top_k=10`），所以**先过滤再截断**（反了会在「滤掉第一名」时白给空结果）。
- `collection` 来源：`filters.collection` > `defaultCollection`；都没有 → **跳过稀疏路**（不知道该读哪个 `{collection}.json`）+ warn。
- 过滤语义三条：多键 **AND**、数组值 **IN**、`undefined/null` = 无约束；metadata 里没这个键 = 不匹配；比较是**严格相等**（`3` 不匹配 `'3'`）。

### D6 CoreReranker
- 三件事：`RetrievalResult → RerankCandidate`、**截断 top_k**（libs 契约是「只排序不截断」）、**失败/超时回退**。
- 返回 `{results, fallback, fallback_reason?, backend}` 而不是裸数组：不标记的话「线上后端挂了三天没人知道」。
- 超时也算回退：LLM rerank 串在用户请求路径上；`withTimeout` 里对迟到的 promise 挂 `catch` 防 unhandledRejection（底层没有 signal，无法真正取消）。
- 后端返回**候选集之外的 id** → 当异常回退（不同源的结果不可信）；空候选 → 一次后端调用都不发。

### D7 查询 CLI
- `pnpm query --query ... [--collection] [--top-k] [--no-rerank] [--verbose] [--settings]`
- 逻辑全在 `runQueryCli(argv, deps)`（可注入 Fake engine），底部才判断「是否被直接执行」；装配在 `createQueryEngine(settings, deps)`（与 C14 的 `createIngestionPipeline` 对称）。
- **退出码语义**：`0` 有命中 / `1` 检索失败或 0 命中 / `2` 参数或配置错。「0 命中」给 1 是为了脚本能 `if pnpm query ...` 判断，同时 stderr 提示先 `pnpm ingest`。
- 结果走 stdout（JSON Lines，`| jq` 友好），诊断走 stderr；`--verbose` 打 `TraceContext`（`dense.embed` / `sparse.*` / `rerank.rank` 各段耗时）。

## 三、真机验收（`corpus` 集合，6 chunk + 769 BM25 词项）

| 查询 | 耗时 | trace 要点 |
|---|---|---|
| 混合检索是怎么做的 | 312ms | `sparse.load 31ms` / `dense.embed 285ms` / `dense.query 20ms` / `rerank.rank 0ms`；`candidates=6` |
| Agent 上下文的六个层次 和 工具 分类 | 314ms | 多出 `sparse.score keyword_count=5` + **`sparse.fetch id_count=3`** → 稀疏路真命中并回库取正文 |

结论：耗时几乎全在 `dense.embed`（第三方 embedding API，一次请求 ~290ms）；本地 BM25（读索引 + 打分 + 取正文）合计 ~28ms，**比一次网络 embedding 便宜一个数量级** —— 这就是「两路都要」的工程理由。

## 四、面试题速览（详细答案见 `docs/INTERVIEW_QA.md` 课 4）

| # | 问题 | 一句话答案 |
|---|---|---|
| 1 | 为什么 dense + sparse 都要，最后还要 RRF？ | 语义 vs 词面互补；两路分数**量纲不可比**，RRF 只吃排名 |
| 2 | BM25 的 `k1` / `b` 各管什么？ | k1 = 词频饱和速度，b = 长度归一强度；手算 1.375 倍验证饱和 |
| 3 | spec 的 IDF 会出负分，你怎么处理？ | 换 Lucene 恒正版，**只改打分侧不动索引**（索引是课 3 契约） |
| 4 | 检索任一路挂了怎么办？ | `Promise.allSettled` + 丢掉失败路（降级）；两路都挂才抛 |
| 5 | rerank 挂了 / 超时怎么保证不影响返回？ | 回退融合顺序 + `fallback: true` + 原因 + warn 日志 |

## 五、已知上限 / 待优化（复盘时明确记下的）

1. **metadata 过滤是「后置」，选择性很高时会被浪费候选**
   - 现状：`dense_top_k=20 / sparse_top_k=20 → 融合 → 过滤 → 截断 fusion_top_k=10`。若过滤条件很挑（如 `doc_type=pdf` 只占语料 1%），20 条候选里可能一条都不合格 → 返回不足 `top_k`，甚至 0 命中（`pnpm query` 退出码 1）。
   - 为什么现在只能后置：`VectorQueryOptions` 只有 `{ topK }`（课 2 契约 4：后端只按相似度取 top-k）；C11 的 BM25 索引里**没有任何 metadata**（只有 `{idf, df, postings:[{chunk_id, tf, doc_length}]}`）。注：`collection` 这一维在稀疏路**已经是前置**（索引按集合分文件）。
   - 若将来要下推：① `VectorQueryOptions` 加 `filter`；② LanceDB 侧把 `collection` / `doc_type` **提升为独立列**再用 `.where()`（**不要**用 `metadata_json LIKE '%…%'`，子串匹配会误命中）；③ InMemory Fake 同步 + 契约测试加两条；④ `applyMetadataFilters` **保留**作为正确性兜底（前置是优化，后置是保证）。
   - 零契约改动的临时缓解：有 `filters` 时把 `dense_top_k` / `sparse_top_k` 放大（如 ×5）再滤。
   - 结论：已记入 `AGENTS.md §6` ADR 的「已知上限」，**排在课 5（Trace）之后再做**（它会碰课 2 的表结构）。
2. **`chunk.id` 不含 `collection`**：同一文件摄取进两个集合会互相覆盖（切片 4.3 的代价，测试写明）。
3. **`weighted_sum` 融合未实现**：`fusion_algorithm` 配非 `rrf` 会 fail-fast 抛错（不静默降级）。
4. **`rerank.timeoutMs` 不在配置里**：目前只能是构造参数；`pnpm query` 未设置它（超时行为只在单测覆盖）。
5. **查询侧没做缓存**：同一 query 重复会重复 embed（真机 ~290ms/次）—— 属课 5/6 之后的事。
