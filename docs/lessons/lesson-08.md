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
| 5 | Query 追踪 | `QueryTracesPage.tsx` | `GET /api/traces?type=query` + 两路对比 + Rerank 前后；补丁后加 `GET /api/chunks/resolve`（文件名）与 `GET /api/documents/:docId`（点 chunk_id 开抽屉） |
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
| `src/dashboard/services/upload_service.ts` | **切片 10 上传** | `sanitizeUploadName`（净化+白名单）；`save()` 流式写 `.tmp` + sha256 + 上限，`rename` 成 `{sha12}-{名}` |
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

- `pnpm test`（默认、离线）→ **80 files（74 passed / 6 skipped）/ 1007 tests（998 passed / 9 skipped）**，EXIT=0
  （含切片 10 的 16 条 upload 单测 + 8 条 upload HTTP 集成用例、切片 11 的 12 条 jobStore 单测、
  `llm.think` 的 2 条透传断言）。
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

1. ~~**没有浏览器上传文件**~~ → **已在切片 10 补上**（见第九节）：`POST /api/uploads` 收原始字节流，
   落盘到 `ingestion.paths.uploads_dir`，返回的 `path` 再喂给 `POST /api/ingest`。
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

---

## 九、切片 10（补上限 ①）：浏览器上传 PDF

> 起因：自己把「只吃服务器路径、不做浏览器上传」写进已知上限之后，还是想把它补上 ——
> 面试官问「那用户怎么把 PDF 传进去？」时，「填服务器路径」不是个好答案。

### 1. 为什么用「原始字节流」，不用 `multipart/form-data`

`<input type="file">` 拿到的是 `File`（一个 `Blob`），而 `fetch(url, { method: 'POST', body: file })`
**天然就是把文件当 body 发原始字节**。三条对比：

| 方案 | 要什么 | 代价 |
|---|---|---|
| `multipart/form-data` | Node **没有**内置解析器 → 自己按 boundary 切 / 引 `busboy` | 多一个依赖或多 100 行解析 |
| base64 塞 JSON | 零依赖 | 体积 **+33%**，还要把整个文件读成字符串再 `JSON.parse`（内存翻倍） |
| **原始字节流**（选它） | `fetch(url, { body: file })` + 文件名走 `?filename=` | 一次只能传一个文件（这个场景够用） |

### 2. 契约

```
POST /api/uploads?filename=report.pdf        （也认 X-Upload-Filename 头；非 ASCII 名字必须走 query 编码）
body: 文件原始字节（application/octet-stream）
→ 201 { "path": ".../data/uploads/04350d166dc6-dog.pdf",
        "filename": "dog.pdf", "size": 5294286, "sha256": "04350d16…" }
→ 400 文件名缺失 / 扩展名不支持   → 413 超过上限（默认 50MB）
→ 500 uploads_disabled（服务端没注入 UploadService）
```

**上传与摄取是两个接口**：上传只负责「落到服务器磁盘并回一个 `path`」，
摄取仍然走 `POST /api/ingest { path, collection }` —— 复用 F5 进度、幂等跳过、任务轮询。
页面上合成一个「上传并摄取」按钮，但**契约上分开**（传坏了能单独重试，不用重传 5MB）。

### 3. 安全四条（面试重点）

1. **文件名不入路径**：落盘名 = `{sha256 前 12 位}-{净化后的 basename}`；
   净化 = 先把 `\` 统一成 `/` 取 `basename`，再只留 `[A-Za-z0-9 中文 _ -]`、空白折叠成 `-`
   → 「上传到 `../../etc/cron.d/evil`」这条路**在结构上就不存在**（没有目录部分可穿越）。
   兜底再断言一次 `dirname(finalPath) === dir`。
2. **扩展名白名单 = loader 能吃的**（`supportedExtensions()` → `.pdf/.md/.markdown/.txt`）：
   传上来解析不了的文件，等到摄取才炸就太晚了（那时已经花过 embedding 的钱）。
3. **边读边计数**：超限立刻中断、把 `.tmp` 删掉（不「先落盘再判断」，否则磁盘会被打满）；
   响应 413 之后 `req.resume()` 把剩余请求体排掉，客户端才不会看到 `ECONNRESET`。
4. **sha256 前缀 = 内容寻址**：同名同内容重复上传落到同一个 path（幂等）；
   同内容不同名 → 两个文件（不去重别人的东西）。

### 4. 代码位置

| 文件 | 做了什么 |
|---|---|
| `src/dashboard/services/upload_service.ts` | `sanitizeUploadName`（净化 + 白名单）、`UploadService.save`（流式落盘 + sha256 + 上限）、两个错误类型 |
| `src/dashboard/server/server.ts` | `POST /api/uploads` 路由（400 / 413 / 500 三档映射；`uploads` 从 server options 注入） |
| `src/core/settings.ts` + `config/settings*.yaml` | 新增 `ingestion.paths.uploads_dir`（**带 default**，老配置照样校验通过） |
| `scripts/dashboard.ts` | 按配置造 `UploadService` 并注入 server |
| `web/src/api.ts` / `web/src/types.ts` | `api.uploadFile(file)`：`fetch(url, { body: file })` |
| `web/src/pages/IngestionManagerPage.tsx` | 「浏览器上传」卡片：选文件 → 上传并摄取（复用同一个 job 进度条） |
| `tests/unit/upload-service.test.ts` | 16 条：净化 / 穿越 / 白名单 / 流式 / 上限 / 幂等 / 未规范化 dir |
| `tests/integration/dashboard-server.test.ts` | 末尾 8 条：201 / header 名 / 穿越 / 400×2 / 413 / 500 / path 直接喂 ingest |

### 5. 真机实测（`config/settings.ollama.yaml`，`data/corpus/*.pdf`）

```
POST /api/uploads?filename=dog.pdf
→ 201 {"path":".../data/local/uploads/04350d166dc6-dog.pdf","filename":"dog.pdf",
        "size":5294286,"sha256":"04350d166dc6e247…"}
POST /api/ingest {path: 上面那个, collection: "uploadtest"} → 202 {"job_id":"aed49964-…"}
→ job 2.66s 后 succeeded：chunk_count 2 / vector_count 2 / bm25_term_count 252 / image_count 9
   进度事件序列：integrity 0/1→1/1、load 0/1→1/1、split 0/1→1/1、transform 0/3→3/3、encode/store …
DELETE /api/documents/<doc_id>?collection=uploadtest → 四处（向量/BM25/图片/历史）都清干净
```

### 6. 踩到的坑（值得记）

**相对路径 + `join` 规范化 → 我的越界检查误判**：配置里写的是 `./data/local/uploads`，
`join('./data/local/uploads', 'x.pdf')` 会把开头的 `./` 规范化掉，于是
`finalPath.startsWith(this.dir)` 恒为 false → 上传永远 400「落盘路径越界」。
修法：构造函数里 `resolve(options.dir)` 统一成绝对路径，并把校验收紧成 `dirname(finalPath) === this.dir`
（`startsWith` 对「同前缀的兄弟目录」也会放行，本来就不够严格）。已加回归用例。

> 教训：**单测里我用的都是 `mkdtempSync` 得到的绝对路径**，所以这条 bug 只有真机烟测（配置里的相对路径）才照得出来 ——
> 「真机跑一遍」不是形式，它照的是**配置形态**的差异。

### 7. 还能再改的（v2）

- **上传进度条**：现在只有一个 loading；要百分比得换 `XMLHttpRequest`（`fetch` 拿不到上传进度）。
- **多文件 / 分片续传**：现在一次一个文件；多文件要 `multipart` 或多次请求。
- **上传目录清理**：`uploads_dir` 只进不出（页面删文档不会删上传的源文件）—— 要不要联动删是策略问题（同一份文件可能被多个集合共用）。

---

## 十、切片 11：两个「真用起来才发现」的问题

> 用户反馈的两条，都是**功能能跑但不好用**的那类 bug —— 单测抓不到，得自己当用户点一遍。
> 记在这里是因为它们各对应一个 React 概念：**受控默认值** 与 **状态归属**。

### 问题 ①：上传「默认摄入到 docs」，而且没得选

**症状**：点「上传并摄取」，页面上从没出现过集合选项，文档却进了 `docs`。
真机日志直接照出来了：

```json
{"message":"ingestion 开始","file_path":".../data/uploads/90e0701ba038-….pdf","collection":"docs"}
```

**根因**：`const [collection, setCollection] = useState('docs')` —— 默认值写死，而且集合选择器只长在
**下面**那张「触发摄取」卡片里，用户在上传卡片里根本看不见它。

**修法**（两处）：
1. 默认值**不写死**：`useState('')`，加载完集合列表后取「第一个已有集合」兜一次
   （用 `defaultedRef` 保证只兜一次，之后用户清空就尊重他的清空）；
   一个集合都没有就留空 + 按钮变灰「先选目标集合」——
   **不替用户创建一个他不知道的集合**，这是纪律不是洁癖。
2. 集合选择器抽成 `CollectionPicker`，**两张卡片各放一份、共用同一份 `collection` state**
   （上面改了下面跟着变），并且两个提交按钮在集合为空时 disabled。

### 问题 ②：切换到别的路由，摄入进度条消失

**症状**：进度条只在 Ingestion 管理页有；切去「Query 追踪」再回来，进度条空了 —— 而任务还在跑。

**根因**：`useJob()` 把 job 存在**组件自己的 `useState`** 里，轮询定时器也在组件的 `useEffect` 里。
`App.tsx` 按 hash 渲染单页 → 切路由 = **组件卸载** → 状态与定时器一起没了。
本质上搞错了**状态归属**：一个跑 30s 的任务，生命周期比任何一次页面渲染都长。

**修法**：把「谁在轮询、现在跑到哪」搬到**模块级 store**（`web/src/lib/jobStore.ts`），
组件只订阅（`useSyncExternalStore`）。不引 zustand/redux —— 需求只有「一个可变快照 + 通知」，40 行够用。

```
store: { ingest: {job,error}, evaluation: {job,error} }  ← 按 kind 分槽（两页互不串台）
        ↑ subscribe / getSnapshot / start(kind, launch) / reset(kind) / resume()
```

三个必须注意的点（都有单测钉住）：
1. **`getSnapshot()` 引用必须稳定**（否则 `useSyncExternalStore` 会死循环）→ 状态是**不可变 record**，
   只换被改的那个槽位；另一个 kind 的槽位保持原引用（另一个页面不白重渲染）。
2. **generation 守卫**：重新起任务后，旧任务**迟到的响应**不能覆盖新状态
   （`bump(kind)` 一次，`refresh` 回来先比对代数，不一致就丢）。
   顺带：旧任务若还在 `launch()` 阶段就被顶掉，它**根本不会去 fetch**（不浪费请求）。
3. **`sessionStorage` 记 job_id** → 刷新页面也能接上还在跑的任务；
   但如果那个 job **已经结束/服务端重启过**，就不显示陈旧结果、静默清掉 key
   （否则刷新会弹一次假「摄取完成」）。

**顺带两件收尾**：
- 新增 `web/src/components/JobIndicator.tsx`：头部常驻显示「谁在跑 + 百分比 + 当前阶段」，
  点「查看」跳到对应页面 —— 用户在**任何**页面都能看到后台在忙什么；
- 「任务完成/失败」的 toast 从页面 effect **收敛到指示器**（页面没挂载时也该收到提示，且只弹一次）。

### 代码位置（切片 11）

| 文件 | 改动 |
|---|---|
| `web/src/lib/jobStore.ts`（新） | `createJobStore`（分槽状态 / 订阅 / 轮询 / generation / resume）+ `jobStorageKey` |
| `web/src/lib/useJob.ts`（重写） | `useJob(kind)` = `useSyncExternalStore` 薄包装；`jobStore` 单例（`api.job` + `sessionStorage`）；`useJobStates()` 给指示器用 |
| `web/src/components/JobIndicator.tsx`（新） | 头部后台任务指示器 + 完成/失败 toast（按 `${id}:${status}` 去重） |
| `web/src/App.tsx` | Header 挂 `<JobIndicator onOpen={…}>`；抽出 `navigate(key)` |
| `web/src/pages/IngestionManagerPage.tsx` | `useJob('ingest')`；`CollectionPicker` 两处共用；默认集合改成「第一个已有集合」；完成 toast 移走 |
| `web/src/pages/EvaluationPage.tsx` | `useJob('evaluation')`；完成 toast 移走（不再 import `App`） |
| `tests/unit/job-store.test.ts`（新） | 12 条：轮询/停止/错误 / 引用稳定 / 竞态 / reset / 刷新恢复 / 无 storage |

### 真机确认（`config/settings.ollama.yaml`）

- 构建产物里能搜到 `先选目标集合` / `rag.dashboard.job.`（说明新前端真的进包了）；
- 显式指定集合上传 + 摄取 → `smoke2`（2 chunk / 9 图，2.17s succeeded）；
  `GET /api/collections` 里只有 `local` 与 `smoke2` —— **没有多出一个 `docs`**；
- 删除 `smoke2` 文档：`vector 2 / bm25 2 / images 9 / history 1`，`complete: true`；uploads 目录清空。

### 面试题速览（详见 `docs/INTERVIEW_QA.md` 课 8 Q7）

- 为什么 `useState` 存的任务状态切路由会丢？状态该归谁？
- `useSyncExternalStore` 是干什么的？为什么 `getSnapshot` 必须引用稳定？
- 长任务状态放模块单例，代价是什么？（不随路由销毁 → 要自己管清理；服务端 job 表重启即失）

---

## 十一、课 8 补丁：两个「用着用着才发现」的问题

> 起因：用户截图 —— Query 追踪页 **`Sparse / BM25 召回（0）`**，而且三条快照只显示 `chunk_id`。
> 第一件是真 bug（不是显示问题），第二件是「信息不够用」。

### 问题 ①：Sparse 召回一直是空的

**症状**：`集合 =（不限）` 的查询，Dense 有 10 条、Sparse 0 条。

**证据**（`logs/traces.jsonl` 那条 query trace 的原文）：

```jsonc
"meta": { "query": "mcp", "collection": null, ... }
"stages": [ query_processing, dense.embed, dense.query, hybrid.recall, fusion, rerank.rank ]
            ↑ 没有 sparse.load / sparse.score / sparse.fetch —— 稀疏路**一次都没跑**
```

**根因**：两路存储形态本来就不对称 ——

| | 存储形态 | 不指定集合时 |
|---|---|---|
| Dense | 所有 chunk 在**同一张 LanceDB 表**里（集合名只是 chunk metadata） | 查全表 → 有结果 |
| Sparse | **每集合一个 JSON 文件** `{bm25_dir}/{collection}.json`（C11 契约） | 不知道读哪个文件 → 跳过 |

而 `collection` 在 MCP 工具里是**可选**参数 → 只要不传，就必然走
`hybrid_search.ts` 里那句 `if (collection === undefined) { warn; return [] }`。
真实数据里 `data/db/bm25/` 明明有 `corpus.json` 和 `golden.json` 两个索引，一个都没被读取。

**为什么躺了这么久没人发现**：页面上这一路只有一句「这一路没有召回（或没有排名快照）」，
分不清「没索引 / 没提取到关键词 / 关键词没命中」——**可观测性缺失把 bug 伪装成了正常现象**。

**修法 A（真修）**：没有集合名 → 枚举所有索引、各查一遍、按名次合并

1. `BM25Indexer.listCollections()`：读 `bm25_dir` 里的 `*.json`（`.json.tmp` 不算、名字过
   `COLLECTION_NAME_RE` 才认、目录不存在 → `[]`）。名单取自**索引目录**而不是 sqlite 历史 ——
   索引文件才是「能不能查」的事实来源。
2. `SparseRetriever.retrieveAll()`：逐集合 `load + score` → **按名次合并**（`mergeRankedLists`，RRF `k=rrf_k`）。
   **不能按分数排**：每个集合的 N / avgdl / df 各算各的 → BM25 分数跨集合**量纲不可比**
   （8 篇文档的集合里随便一个词分都很高）。合并后的 score 是 RRF 分（≈0.01 量级），
   所以 trace 里显式写 `merged_by: 'rrf-rank'`，页面也加了一句提示「不能与 Dense 分数比大小」。
3. `HybridSearch.retrieveSparse`：`collection === undefined` → 走 `retrieveAll`；
   `SparseRetrieverLike.retrieveAll` 设为**必选**（可选会让「替身忘记实现 → 测试还是绿的」重演）。
4. trace：`sparse.load` 记 `{collections, collection_count}`，`sparse.score` 记合并后的 `top`
   —— 页面 `readSnapshot(stageOf(trace,'sparse.score'),'top')` **零改动**就显示出来了。

**修法 B（让空因可见）**：`sparse.skip` 段 + `reason`

| reason | 含义 |
|---|---|
| `no_keywords` | 问句没提取到关键词（QueryProcessor 只留长度 ≥2 的非数字词） |
| `no_index` | 该集合没索引 / 一个索引都没有（先 `pnpm ingest`） |
| `no_match` | 索引读到了，但关键词在语料里没命中 |
| `no_store_record` | 倒排表命中了，但向量库里已没有这些 chunk（刚被删过） |

前端 `sparseEmptyText(reason)` 按这四种给不同文案（纯函数，有单测）；有命中时**不写**这一段落。

**代价（写在明处）**
- M 个集合 = M 次读盘 + M 次打分（当前语料 2 个集合，毫秒级）；
- 合并分不是 BM25 分 → 不能与 dense 分数直接比（靠 trace 字段 + 页面提示说清）；
- 改掉了一条钉住旧行为的测试（`hybrid-search.test.ts`「没有 collection → 跳过稀疏路」）——
  这是**有意的契约变更**。

### 问题 ②：只显示 `chunk_id` → 文件名 + 点开看文档详情

**约束**：trace 的排名快照只有 `chunk_id` + `score`（课 8 契约：正文与 metadata 绝不进
append-only 的 jsonl）。所以文件名只能**反查**，不能靠 trace 自带。

**方案**：`chunk_id` 第一段就是 `doc_id`（`{doc_id}_{index:04d}_{hash8}`）→ 复用
`integrity.listHistoryByDocId`（`substr(file_hash,1,16)`）拿 `file_path` / `collection`。

```
GET /api/chunks/resolve?ids=a,b,c     （去重；> 200 个 → 400）
→ 200 [{ chunk_id, doc_id, file_path, collection, chunk_index }]   file_path: null = 未知来源
```

**为什么不直接把 file_path 写进 trace**：jsonl 是 append-only，10 条 × 4 段 × 每条几十字节
会让文件涨 3~5 倍；而且 `rankSnapshot` 的契约就是「只留 id + 分数」。

**为什么不调 `/api/documents/:docId` 取文件名**：那个接口会拉整篇文档的全部 chunk 正文 + 图片，
20 行表格会放大成几十次重查询。所以专门给了一个**轻量**（不取正文）的批量反查。

**前端**（`QueryTracesPage`）
- `useChunkRefs`：**一条 trace 只发一次请求**（key = 去重排序后的 id 串）；
  **失败静默降级成空 Map**（反查挂了只是文件名显示「未知来源」，不能把整页 trace 打崩）；
  `cancelled` 守卫丢掉迟到响应。
- 表格新增「文件」列（`file_path`，超长省略 + 原生 title），`chunk_id` 变可点链接。
- 点开 → 右侧抽屉（把 `DataBrowserPage` 里那份 `DocumentDetailDrawer` **抽成公共组件**），
  传 `highlightChunkId` → 命中那一块左边框高亮 + `scrollIntoView` 滚到它。
- `RankDiffTable` 也接了（同一个 `refs` + `onSelect`），Rerank 前后那张表同样能看文件名 / 开抽屉。
- 反查还没回来 / 挂了时，`docIdOfChunkId()` 从 `chunk_id` 本地解析 `doc_id` 兜底 —— 抽屉照样能开。

### 代码位置（补丁）

| 文件 | 改动 |
|---|---|
| `src/ingestion/storage/bm25_indexer.ts` | 新增 `listCollections()`（只认合法集合名的 `*.json`，目录不存在 → `[]`） |
| `src/core/query_engine/sparse_retriever.ts` | 新增 `retrieveAll()` + `mergeRankedLists()`（RRF 名次合并）+ `sparse.skip`（`SparseSkipReason` 四档）；抽出 `scoreIndex` / `toResults` 给两条路共用 |
| `src/core/query_engine/hybrid_search.ts` | `SparseRetrieverLike.retrieveAll`（必选）；`retrieveSparse` 无集合名时走 fan-out |
| `src/core/query_engine/query_engine.ts` | 把 `retrieval.rrf_k` 传进 `SparseRetriever`（与 D4 同一把口径） |
| `src/ingestion/document_manager.ts` | 新增 `resolveChunks()` + `parseChunkId()`（轻量反查，同一个 doc 只查一次） |
| `src/dashboard/server/{routes,server,backend}.ts` | `GET /api/chunks/resolve`（400 / 去重 / 上限 200） |
| `web/src/lib/trace.ts` | 新增纯函数 `sparseEmptyText()` / `docIdOfChunkId()`（都有单测） |
| `web/src/components/DocumentDetailDrawer.tsx`（新） | 从 `DataBrowserPage` 抽出的公共抽屉 + `highlightChunkId` |
| `web/src/components/RankDiffTable.tsx` | 可选 `fileOf` / `onSelect`（文件列 + 可点） |
| `web/src/pages/QueryTracesPage.tsx` | `useChunkRefs` + 「文件」列 + 点 `chunk_id` 开抽屉 + 跨集合合并提示 |
| `web/src/pages/DataBrowserPage.tsx` | 改用公共抽屉（删掉本地那份重复实现） |
| `web/src/types.ts` / `web/src/api.ts` | `ChunkRef` + `api.resolveChunks` |

测试：`bm25-indexer`（+3 listCollections）、`sparse-retriever`（+8 retrieveAll / +6 sparse.skip）、
`hybrid-search`（改 1 条 + 新增 2 条）、`document-manager`（+5 resolveChunks）、
`dashboard-server`（+4 路由）、`dashboard-web-lib`（+2 sparseEmptyText / +2 docIdOfChunkId）。

### 面试题速览（补 2 题，详见 `docs/INTERVIEW_QA.md` 课 8 Q8/Q9）

- 不指定集合时，为什么 Dense 有结果、Sparse 没有？跨集合为什么不能直接比 BM25 分数？
- trace 里只有 `chunk_id`，页面怎么显示文件名？为什么不把文件路径写进 trace？

