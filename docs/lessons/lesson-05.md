# 课 5 · MCP 工具收口（spec 阶段 E：E3~E6）

> 一句话链路：`Client → tools/call query_knowledge_hub` → `tools/index.ts` 注册的三个工具 →
> （懒加载）`createQueryEngine` → `HybridSearch → CoreReranker` →
> `ResponseBuilder`（Markdown + `[n]`）/ `CitationGenerator`（citations）→
> `content`（给模型读）+ `structuredContent`（给程序读）。

课 1 只搭了**协议外壳**（`initialize` / `tools/list` / 占位的 `tools/call`）。这一课把三个工具
接到真数据上：E3 检索真链路、E4 列集合、E5 文档摘要；E6 多模态返回**明确不做**（理由见第四节）。

---

## 一、代码位置（背下来能指给人看）

| 关注点 | 文件 | 关键设计 |
|---|---|---|
| 工具注册 | `src/mcp_server/tools/index.ts` | `registerBuiltinTools(handler, { settingsPath })`：**配置路径从 `main.ts` 透传**，工具读的配置 = 服务器读的配置 |
| E3 检索 | `src/mcp_server/tools/query_knowledge_hub.ts` | `QueryEngineLike` 结构化接口（只要求 `search`）+ `createLazyEngineProvider`，可注入 Fake |
| 引用 | `src/mcp_server/response/citation_generator.ts` | 编号 = citations 下标；`source_path` → `title` → 「未知来源」三级兜底 |
| 响应 | `src/mcp_server/response/response_builder.ts` | Markdown 正文 + 结构化结果**同源**；片段截断 400 字 |
| E4 集合 | `src/mcp_server/tools/list_collections.ts` | 数据源 = sqlite 摄取历史聚合（`listCollectionStats`） |
| E5 摘要 | `src/mcp_server/tools/get_document_summary.ts` | `normalizeDocId` / `summarizeDocument` 纯函数 + `deps.loadDocument` 可注入 |
| 懒加载 | `src/core/lazy.ts` | `createLazyProvider<T>`：**缓存 promise**（不是缓存结果）、并发共享、失败也缓存 |
| 历史聚合 | `src/libs/loader/file_integrity.ts` | `listCollectionStats()`（E4）、`listHistoryByDocId()` = `substr(file_hash,1,16)`（E5） |
| chunk 名册 | `src/ingestion/storage/bm25_indexer.ts` | `listChunkIds(collection)`：倒排 postings 就是 chunk 名册 |
| 启动 | `src/main.ts` | 读 `settingsPath` → 传给 `registerBuiltinTools` |

**测试**：`tests/unit/mcp-tools.test.ts`（三个工具的全部契约）、`tests/unit/response-builder.test.ts`、
`tests/e2e/mcp-client.test.ts`（spawn 真进程 + 离线配置）、`tests/e2e/corpus-tools.test.ts`
（门控 `RUN_MCP_CORPUS_TESTS=1`，跑真实 `data/`）、`tests/unit/bm25-indexer.test.ts`、
`tests/unit/file-integrity.test.ts`。

---

## 二、原理（前端类比版）

### 1. 工具 handler 是「外壳」，依赖是「参数」

把 MCP 工具想成 React 组件：`props`（`deps`）由外部给，组件自己不 `fetch`（不自己读配置、不自己
`new` 客户端）。这样单测可以塞 Fake（离线、不花钱），生产由 `main.ts` 装配。

```
deps 注入 ─┬─ 单测：Fake engine / Fake stats / Fake material（断言纯逻辑）
           └─ 生产：懒加载真客户端（settingsPath 透传，和服务器同一份配置）
```

### 2. 懒加载要缓存 **promise**

```ts
const getEngine = createLazyProvider(async () => createQueryEngine(loadSettings(path)));
```

如果缓存的是「结果」而不是「promise」，两个并发首个请求会各造一套（两份 LanceDB 连接、两次
embedding client 初始化）。缓存 promise → 并发共享同一次构建；失败也缓存 → 不会每个请求都
重试一次慢初始化（由调用方决定要不要重启进程）。

### 3. 错误分档：协议错误 vs 业务答案

| 场景 | 返回 | 为什么 |
|---|---|---|
| 参数不合 schema | JSON-RPC **-32602** | 调用方式错了，客户端/模型改参数就能修 |
| 内部炸了（向量库连不上、索引坏） | JSON-RPC **-32603** + 可读消息「检索失败：…」 | 服务真坏了，该报警、该重试 |
| 工具跑通了但没有这份文档 | 正常结果 + `isError: true` + `status: 'not_found'` | **这是答案，不是故障**；Agent 该换个思路而不是重试 |

### 4. 一份数据两种读者

MCP 的 `content`（Markdown）给模型读，`structuredContent` 给程序读。两份**同源**（`ResponseBuilder`
一次算出来），否则「正文里写着 [3]、citations 只有 2 条」这类错位迟早出现。

---

## 三、关键取舍（面试官最爱问「为什么不」）

| 决策 | 选择了 | 没选 | 理由 |
|---|---|---|---|
| 配置来源 | `settingsPath` 从 `main.ts` 透传 | 工具里各自 `loadSettings('config/settings.yaml')` | 服务器和工具必须读同一份配置（e2e 的离线配置就是靠这个生效的） |
| 引擎生命周期 | 懒加载 + promise 缓存 | `tools/list` 时就构建 / 每次调用新建 | 前者会让「列工具」都变慢；后者每次检索都付一次初始化 |
| E4 数据源 | sqlite 摄取历史聚合 | 扫 `bm25_dir/*.json` / 数 LanceDB 行 | 历史表**同时**有集合名、文档数、最近更新时间；代价：只删 sqlite 会让集合「隐身」（写在文件头） |
| E5 doc_id | `sha256(文件)[:16]`（= chunk id 前缀） | 新造一个 id / 用完整 64 位 hash | C3 loader 契约已经定了；`substr(file_hash,1,16)` 就能反查，且兼容传 chunk_id |
| E5 摘要 | 首块 summary + 合并 tags | 新生成一份文档级摘要 | 知识库里没有「文档级」字段（C6 是按 chunk 的）；避免在检索路径上加 LLM 调用 |
| E5 枚举 chunk | `BM25Indexer.listChunkIds` | 给 `BaseVectorStore` 加「列 id」 | 不改课 2 契约（要同步 Fake + 契约测试 + LanceDB 实现）；代价：没进 BM25 的 chunk 看不见 |
| 单路降级 | E3 靠课 4 的 `HybridSearch`（`allSettled`） | 工具层再兜一层 | 谁有备选方案谁负责 catch；工具层只负责把异常翻译成 -32603 |

---

## 四、已知上限 / 刻意不做

1. **E6 多模态返回没做**：`[IMAGE: id]` → base64 + MIME 需要读 `ImageStorage` 并把图片塞进响应
   （响应体会从几 KB 涨到几百 KB，且多数 MCP Client 不会渲染）。等课 8 Dashboard 真要展示图片时再做。
2. **文档级摘要不存在**：E5 的 `summary` 是首块摘要（近似）。要真的文档级摘要，得在 ingestion 里加一步
   `summarize`（多一次 LLM 调用、要进评估）。
3. **metadata 过滤仍只在融合之后**（课 4 留下的上限）：`top_k` 小时选择性高的过滤可能不足额甚至 0 命中。
4. **跨集合的同一份文件**：`listHistoryByDocId` 可能返回多行（幂等键是 `(file_hash, collection)`），
   工具取最近一条 → 摘要可能来自「最后摄取的集合」。
5. **BM25 看不见的 chunk**：正文没有可索引词的 chunk 没有 posting → 只靠历史信息给出文档信息。

---

## 五、面试题速览（详解见 `docs/INTERVIEW_QA.md` 课 5 那 5 题）

1. handler 为什么写成「纯函数 + 可注入 deps」？懒加载为什么缓存 promise？
2. JSON-RPC error 和 `isError` 怎么分档？`not_found` 为什么不抛 -32603？
3. 为什么返回 Markdown + structuredContent 两份？citation 编号怎么保证和正文对得上？
4. E4 为什么用摄取历史当集合注册表？`document_count` 为什么只数 `success`？
5. E5 的 doc_id 怎么定？「文档摘要」为什么是拼出来的？为什么靠 BM25 枚举 chunk？

---

## 六、下一课

**课 6 · 可观测性 Trace（spec F1~F4）**：把现在「各组件自己 `trace.measure`」的最小兼容层
换成真正的 `TraceContext`（span 树、阶段耗时汇总、`toDict()` 入库/日志），并在 MCP 工具返回里
暴露 trace id —— 这样「检索慢 30 秒」才有据可查。
