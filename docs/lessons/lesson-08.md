# 课 8 · Dashboard（spec 阶段 G：G1~G6 + H4）

> 一句话：给前七课造出来的东西**装一个能看的界面** —— 用 React + Ant Design 做六页中后台，
> 后端用 `node:http` 暴露 12 个 JSON 接口，长任务走「起任务 + 轮询」。
> 顺手把课 6 欠下的 **F5 `on_progress`** 和「trace 里没有排名数据」两个坑补上。

---

## 一、为什么这一课值得做（原理）

### 1. 前七课的系统是「黑盒」

课 6 把 trace 落成了 `logs/traces.jsonl`，但**看它得会 `jq`**：
`tail -f logs/traces.jsonl | jq '.stages[]'` 是排障手段，不是给「面试官 / 同事」看的界面。
spec 3.4 的原始动机写得很直白：RAG 最大的问题是**「为什么选了这个文档」说不清**。
一个能点开的界面，是把「白盒化」从口号变成事实的最短路径。

### 2. 为什么是「API + React SPA」，不是照抄 Streamlit 六页面

原版是 `streamlit run app.py`：一个 Python 进程同时干「读存储」和「渲染页面」。
TS 侧的对应物有两种：

| 方案 | 形态 | 结论 |
|---|---|---|
| A | `src/dashboard/{services,server}`（Node）+ `web/`（Vite + React） | ✅ 选它 |
| B | Next.js / Remix 一体化 | ❌ 为了 6 个只读页面引全栈框架 |

选 A 的理由：**服务层能被单测、能被别的调用方复用**（MCP 工具 / CLI / 将来的 Agent），
而页面只是它的一层皮。这也是「前后端分离」的教科书形态。

### 3. 三个核心设计问题

**① 长任务怎么办？** 摄取（LLM 精炼 + 逐批 embedding）和评估（本地 7B 精排 11.6s/条）都是分钟级。
HTTP 不能挂着等 → **起任务 + 轮询**：
`POST /api/ingest` 立刻回 `{job_id}`（202），前端 800ms 轮一次 `GET /api/jobs/:id`。
为什么不用 SSE/WebSocket：轮询**断线无状态**（刷新页面照样能拿进度），实现也就 30 行。

**② trace 里没有画图要的数据怎么办？** 课 6 的 stage data 只有**计数**
（`id_count` / `candidates` / `filtered`）—— 「Dense vs Sparse 对比」「Rerank 前后排名」根本画不出来。
所以课 8 给 `TraceContext` 加了**可选 `meta`**，并给四个阶段补了**排名快照**（截断 10 条）：

```json
{ "stage": "rerank.rank", "data": {
    "backend": "llm", "candidates": 10,
    "before": [{ "chunk_id": "abc…", "score": 0.032787 }, …],
    "after":  [{ "chunk_id": "def…", "score": 0.9 }, …] } }
```

**③ 页面上「能不能删数据」？** spec G2 要求跨 4 个存储协调删除（向量库 / BM25 / 图片索引 / 摄取历史）。
难点是**它们不是事务** → 我们的答案是：**不抛异常，返回部分成功**
（`{vector_deleted, bm25_removed, images_deleted, history_removed, errors[], complete}`）。
页面据此告诉你「哪些删了、哪些没删掉」—— 直接 500 的话用户只能猜要不要重试。

---

## 二、架构（一张图）

```
浏览器（web/ · React + Ant Design）
   │  fetch /api/*
   ▼
src/dashboard/server/server.ts     ← node:http + 正则路由表（12 条）+ 静态托管 web/dist
   │  注入 DashboardBackend（接口）
   ▼
src/dashboard/server/backend.ts    ← 生产实现：按 settings 懒造客户端（createLazyProvider）
   ├── ConfigService      describeConfig(settings)        → 总览页的五张卡片（**白名单取值，不含 api_key**）
   ├── TraceService       读 logs/traces.jsonl             → 两个追踪页 + 系统健康
   ├── DocumentManager    跨 4 存储 list/detail/delete     → 数据浏览器 + 删除
   └── JobRegistry        内存任务表（最多 50 个）          → 摄取 / 评估进度
        ├── IngestionPipeline.ingest(input, { onProgress })   ← F5（课 6 欠的）
        └── runEvaluation(settings, req, deps)               ← 与 `pnpm evaluate` 同一函数
```

前端六页（spec 3.4.5 的一一对应）：

| # | 页面 | 文件 | 数据来源 |
|---|---|---|---|
| 1 | 系统总览 | `web/src/pages/OverviewPage.tsx` | `GET /api/overview`（配置卡 + 集合统计 + trace 计数） |
| 2 | 数据浏览器 | `DataBrowserPage.tsx` | `GET /api/documents`、`GET /api/documents/:docId` |
| 3 | Ingestion 管理 | `IngestionManagerPage.tsx` | `POST /api/ingest` + 轮询、`DELETE /api/documents/:docId` |
| 4 | Ingestion 追踪 | `IngestionTracesPage.tsx` | `GET /api/traces?type=ingestion` + 瀑布图 |
| 5 | Query 追踪 | `QueryTracesPage.tsx` | `GET /api/traces?type=query` + 两路对比 + Rerank 前后 |
| 6 | 评估面板 | `EvaluationPage.tsx` | `POST /api/evaluate` + 轮询 + `GET /api/eval-history` |

---

## 三、代码位置地图（行号 ≈ 文件规模）

| 文件 | 职责 | 关键点 |
|---|---|---|
| `src/ingestion/pipeline.ts` | **F5 进度回调** | `ingest(input, { onProgress })`；每阶段先报 `0/total`，`emitProgress` 内部 try/catch（**旁路不抛**）；encode 的 total 由 `BatchProcessor` 自己报（不重算） |
| `src/ingestion/embedding/batch_processor.ts` | 批回调 | `process(chunks, trace, { onStart, onBatch })` —— 批数是它定的，唯一真相 |
| `src/core/trace/rank_snapshot.ts` | 排名快照 | `rankSnapshot(list, limit=10)`：**保序 + 截断 + 6 位小数**，只留 `chunk_id/score` |
| `src/core/trace/trace_context.ts` | trace `meta` | `TraceContextOptions.meta` / `setMeta()`（浅合并）；**没设就没有 `meta` 键**（老 trace 形状不变） |
| `src/core/query_engine/{dense_retriever,sparse_retriever,hybrid_search,reranker}.ts` | 四处埋点补快照 | `dense.query.top` / `sparse.score.top` / `fusion.top` / `rerank.rank.{before,after}` |
| `src/ingestion/document_manager.ts` | **G2 核心** | `listDocuments` / `getDocumentDetail` / `deleteDocument` / `getCollectionStats`；依赖声明成 `Pick<…>` 结构化子集（好注入） |
| `src/libs/loader/file_integrity.ts` | 新增两个方法 | `listDocuments(collection?)`、`removeRecord(docId, collection?)`（按 `substr(file_hash,1,16)` 删） |
| `src/dashboard/services/trace_service.ts` | 读 traces.jsonl | 流式 `readline`；坏行跳过+计数；**新的在前**；`limit` 取最新 N 条；`stats()` 给总览页 |
| `src/dashboard/services/config_service.ts` | 配置卡片 | `describeConfig(settings)` —— **白名单取值**，只回「API Key 已配置/未配置」 |
| `src/dashboard/jobs.ts` | 任务表 | `JobRegistry.start()` 不 await、失败写 `status:'failed'`；`MAX_JOBS=50` 裁剪 |
| `src/dashboard/server/server.ts` | HTTP 层 | 正则路由 + zod 校验 + 统一错误体 + 静态托管；**只绑 127.0.0.1** |
| `src/dashboard/server/backend.ts` | 生产实现 | `createLocalBackend(settings)`：懒造 sqlite / 图片索引 / BM25 / LanceDB / 管线 |
| `src/core/evaluation/evaluate_run.ts` | 评估装配（抽出来） | CLI 与 Dashboard **同一函数**；trace 一定落（失败也落） |
| `scripts/dashboard.ts` | 启动脚本 | `pnpm dashboard [--port] [--host] [--settings] [--no-static]`；退出码 0/1/2 |
| `web/src/lib/trace.ts` | 前端纯函数 | `waterfallLayout`（用 `started_ms` 让并行两路并排）/ `rankDiff`（名次升降）/ `formatDuration` |
| `web/src/components/{Waterfall,RankDiffTable,TraceExplorer}.tsx` | 复用组件 | 两个追踪页共用列表+详情骨架 |

---

## 四、这一课立住的决策（已进 `AGENTS.md` ADR 表）

1. **落位 `src/dashboard/`（不是 spec 的 `src/observability/dashboard/`）**：`observability` 在本仓库 = 旁路（日志/trace）；
   Dashboard 会跑摄取、跑评估、删数据=编排（同课 7 的 `core/evaluation/` 迁移）。
2. **HTTP 用 `node:http`**：12 条路由、零中间件、零鉴权 —— 引 express/fastify 只为了少写 60 行。
   面试还能顺带讲清「HTTP 服务器本质是 (req,res) + 路由分发」。
3. **长任务 = job + 轮询**（不是 SSE）：断线无状态；`JobRegistry` 在内存里（进程重启丢历史，写进已知上限）。
4. **trace 加 `meta` + 排名快照**：不改 stage 名字（课 6 的 6 条断言、lesson-06 口径全部保住）；
   快照**截断 10 条**（jsonl 是 append-only、课 6 已把「文件一直长」记为上限，不能再放大 4 倍）。
5. **不改 `BaseVectorStore` 契约**（同课 5 E5）：chunk 名册来自 `BM25Indexer.listChunkIds` + `doc_id` 前缀。
   代价：**没进 BM25 的 chunk 删不掉**（正文没有可索引词 → 没有 posting）。
6. **删除不抛、返回部分成功**；且区分「没得删（幂等，complete=true）」与「该删却找不到 chunk（数据不一致，complete=false）」。
7. **配置卡白名单取值**（不是「取出来再删 api_key」）：漏字段的方向从「泄露」变成「少显示一行」。
8. **只绑 `127.0.0.1`**：这个面板能花钱、能删数据，默认不该在局域网可见。
9. **不加 `DataService`**：spec 里它是「封装 Chroma/ImageStorage 读取」的薄壳，而我们的 `DocumentManager`
   已经把这两件事做完了 —— 再加一层纯转发没有价值（面试能讲「我们砍掉了哪一层、为什么」）。
10. **前端不引 router / 图表库**：6 个页面用 `location.hash`；瀑布图是「一行一个绝对定位色块」（`left%`/`width%`）。
    **但引了 Ant Design**（`antd` 6 + `@ant-design/icons`）：它是企业级中后台的事实标准，
    表格 / 抽屉 / 进度条 / 描述列表都是现成的 —— 这部分的「轮子」没必要自己造。
11. **`runEvaluation` 抽到 core**：CLI 与 Dashboard 共用装配（trace、evaluator、阈值判定、meta），
    否则「评估面板的结果」和「`pnpm evaluate` 的结果」迟早会出现两套口径。

---

## 五、实测（2027-01-02）

- `pnpm test`（默认、离线）→ **78 files（72 passed / 6 skipped）/ 969 tests（960 passed / 9 skipped）**，EXIT=0。
- `pnpm typecheck` → 0 错；`pnpm typecheck:web` → 0 错（Node 侧与浏览器侧两份 tsconfig）。
- `pnpm web:build` → `web/dist`（`index.html` 0.41 kB / CSS 4.35 kB / JS 1,099.64 kB，gzip 346.62 kB）。
- 真机烟测（`pnpm dashboard --port 8611 --settings config/settings.ollama.yaml`）：
  - `GET /api/overview` → 五张配置卡（`llm: ollama / qwen2.5:7b`、`embedding: ollama / bge-m3`、`API Key: 未配置`）；
  - `GET /api/collections` → `local: 8 篇 / 110 chunk / 0 图`；
  - `GET /api/documents?collection=local` → 真实文档（`docs/lessons/lesson-07.md`，17 chunk）；
  - `GET /api/traces?type=query&limit=1` → 真实 trace（56ms，含 `started_ms`）；
  - 未知路径 → `404`（统一错误体）。

---

## 六、已知上限（诚实地写下来）

1. **没有浏览器上传文件**：`POST /api/ingest` 只吃**服务器本地路径**（spec 用的 `st.file_uploader` 需要 multipart）。
2. **`JobRegistry` 在内存里**：进程重启丢历史；也不跨进程（两个 Dashboard 实例各记各的）。
3. **评估没有 per-case 进度**：`EvalRunner` 没有逐样本回调 → 进度条只报「开始了 / N 条样本」。
4. **删除不是事务**：4 个存储逐个删，半途失败要再点一次（页面会把 `errors` 列出来）。
5. **没进 BM25 的 chunk 看不见也删不掉**（课 5 E5 的老代价，在删除路径上同样成立）。
6. **trace 文件会一直长**：这一课又加了 `meta` 与快照（每个满 10 条），v1 仍不轮转；
   `TraceService.list` 每次全量流式读（已用 `readline` 而不是 `readFile`，至少不爆内存）。
7. **前端 bundle 1.1 MB（gzip 347 KB）**：Ant Design 全量引入，没做按需/分包；
   真上生产该配 `manualChunks`（这一课没做）。
8. **没有鉴权**：只靠「绑 loopback」这一层；要给别人用得先加 token。
9. **图片预览只显示路径**（没有把 PNG 读进 `<img>`）：`/api/documents/:docId` 返回的是 `file_path`。

---

## 七、面试题速览（详解见 `docs/INTERVIEW_QA.md` 课 8 那 5 题）

| 问题 | 一句话 |
|---|---|
| 长任务（摄取/评估）在 Web 里怎么处理？为什么不用 SSE？ | 起任务 + 轮询：`POST` 回 `job_id`，800ms 轮 `GET /api/jobs/:id`；断线无状态、实现 30 行 |
| 进度条的数据从哪来？回调里抛错会不会把摄取弄坏？ | F5 `on_progress`（`{stage, current, total}`）；`emitProgress` 内部 catch + warn —— **旁路不抛** |
| 跨 4 个存储删除怎么做？为什么返回「部分成功」而不是抛异常？ | BM25 名册 + doc_id 前缀枚举 chunk → `deleteByIds` → `removeByChunkIds` → `deleteByDocHash` → 删历史；不是事务，半失败要能说清 |
| 配置里就有 api_key，怎么保证它不进浏览器？ | **白名单取值**（只抄要显示的字段），不是「取出来再删」；漏字段的方向从泄露变成少显示 |
| 为什么 trace 要加 `meta` 和排名快照？为什么不改 stage 名字？ | 页面要「是哪次问句」+「谁被捞上来」；改名会打破课 6 的断言与 lesson-06 的 5 段口径映射 |

---

## 八、下一课

**课 9 · Agent Client（加分，DEV_SPEC 第 7 章）**：用 TS 写一个 tool-calling 循环的客户端调自己的 MCP Server
（`query_knowledge_hub` → 基于检索结果回答），Fake LLM 也能测。

仍待办（不属于课 8）：
- 课 4 遗留：metadata 过滤下推（`VectorQueryOptions` 加 `filter` + LanceDB 把 `collection/doc_type` 提升为列）；
- 课 7 遗留：`llm_judge` 的真机验收测试；
- 课 8 可加练：Dashboard 的图片预览（读 PNG）、前端分包（`manualChunks`）、评估的 per-case 进度。

