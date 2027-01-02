# 课 6 · 可观测性 Trace（spec 阶段 F：F1~F4）

> 一句话链路：`一次请求` → `new TraceContext({traceType})`（`trace_id`）→ 各阶段 `trace.measure(stage, fn, data)`
> （自动长出 span 树，含 `started_ms` / `duration_ms` / `parent_span_id`）→ `finish()`
> → `TraceCollector.collect(trace)` → `appendJsonl(logs/traces.jsonl)`；
> MCP 响应把 `trace_id` 回给调用方 → 「线上答错了」凭一个 id 回查整条耗时瀑布图。

课 3 只做了「最小兼容层」（`recordStage` / `measure` / `toDict`），因为 C5 的 `transform(chunks, trace)`
只需要一个 trace 参数。课 6 把它补成真的：**能算总耗时、能聚合看最慢段、有父子 span、能落盘、
MCP 响应带 trace id**。spec F5（`on_progress` 回调）**本课不做**，留给课 8（Dashboard 进度条要用）。

---

## 一、代码位置（背下来能指给人看）

| 关注点 | 文件 | 关键设计 |
|---|---|---|
| trace 数据结构 + 计时 | `src/core/trace/trace_context.ts` | `recordStage` / `measure` / `elapsedMs(stage?)` / `summarize()` / `finish()` / `toDict()` |
| 父子 span | 同上（`AsyncLocalStorage`） | `span_id` / `parent_span_id` / `depth` / `started_ms`：**并行安全**（原因见第二节 3） |
| 落盘决策 | `src/core/trace/trace_collector.ts` | `createTraceCollector(settings.observability, {sink,logger})`：旁路不抛、自己补 `finish()`、幂等 |
| 写文件 | `src/observability/jsonl.ts` | `appendJsonl(path, record)`：一行一 JSON，`mkdir -p` 按需建目录 |
| Query 打点（F3） | `src/core/query_engine/hybrid_search.ts` | 新增 `query_processing` / `hybrid.recall`（父 span）/ `fusion` 三段；`timed()` 薄封装 |
| Ingestion 打点（F4） | `src/ingestion/pipeline.ts` | 既有 5 段 + **三条出口**（`skipped` / `success` / 失败）都 `collectTrace` |
| CLI | `scripts/query.ts` | trace **始终创建**；`--verbose` 只负责「打到 stderr」+ 打 `summarize()` |
| MCP 工具 | `src/mcp_server/tools/query_knowledge_hub.ts` | 每次调用一条 trace + 懒加载 collector + 失败也留痕 |
| 响应字段 | `src/mcp_server/response/response_builder.ts` | `structuredContent.trace_id`（**不进 Markdown**） |

**测试**：`tests/unit/trace-context.test.ts`（26 例：耗时 / 汇总 / 嵌套 / 并发 / 异常）、
`tests/unit/jsonl.test.ts`（4）、`tests/unit/trace-collector.test.ts`（6）、
`tests/integration/hybrid-search.test.ts` 里的「F3 Query 链路打点」5 例、
`tests/integration/ingestion-pipeline.test.ts`（三条出口落盘 4 例）、
`tests/unit/mcp-tools.test.ts`（`trace_id` 4 例）、`tests/e2e/query-cli.test.ts`（3 例）、
`tests/e2e/data-ingestion.test.ts`（trace 落盘 1 例）。

> 夹具纪律：**所有测试的 `trace_file` 都指到 tmpdir**（`ingestion-pipeline` / `data-ingestion` /
> `query-cli` / `mcp-client` 四处 settings 覆盖），`mcp-tools.test.ts` 里手动建的 query 工具
> 注入 no-op collector —— 否则跑一次 `pnpm test` 就会在仓库根建一个 `logs/` 脏目录
> （默认 provider 读的是仓库 `config/settings.yaml`）。

### 切片与提交

| 切片 | 内容 | 提交 |
|---|---|---|
| 1（F1） | `TraceContext` 增强：`elapsedMs` / `total_elapsed_ms` / `summarize` / ALS 父子 span | `c876357` |
| 2（F2） | `jsonl.ts` + `trace_collector.ts` | `8f1bade` |
| 3（F3） | HybridSearch 三段打点 + `measure` 支持「结果驱动 data」 | `9176c1e` |
| 4（F4） | pipeline 三出口 collect + 工厂按 `settings.observability` 造 collector | `2c22ea5` |
| 5 | `pnpm query` 始终建 trace + 落盘 + `--verbose` 打耗时小结 | `ef8c57b` |
| 6 | MCP `query_knowledge_hub`：trace + `structuredContent.trace_id` | `5917012` |
| 7 | 本文件 + 面试题 5 题 + ADR + 会话日志 + 进度表 | 收口提交 |

---

## 二、原理（前端类比版）

### 1. trace / log / metric 不是一回事

| | 回答什么问题 | 本项目里的东西 |
|---|---|---|
| **log** | 这一刻发生了什么 | `logger`（JSON Lines → **stderr**，课 0 就有） |
| **metric** | 整体水位怎么样 | 课 7 的评估指标（hit_rate / MRR） |
| **trace** | **这一次**请求的每一步慢在哪、错在哪 | `TraceContext` → `logs/traces.jsonl` |

面试类比：log 是 `console.log`，trace 是 Chrome DevTools 的 Performance 面板（一次操作的火焰图）。

### 2. 为什么「显式传 `TraceContext`」而不是全局单例 / 魔法中间件

- 全局单例在**并发**下会串：两个请求共用一个 `currentTrace`，A 的阶段会记到 B 头上。
- 显式传参 = 依赖注入的同一套思路（课 5 的工具 handler 也是）：**谁用谁传、测试可注入、无隐式状态**。
- 代价：签名多一个可选参数（`trace?: TraceContext`）。`hybrid_search.ts` 的 `timed()` 把它收敛成一行 ——
  注意**不能**写 `trace?.measure(...)`：`trace` 是 `undefined` 时整个表达式短路，`run()` 根本不会执行。

### 3. 扁平 stages 为什么还要父子 span（本课最值钱的一段）

一次查询里 dense 和 sparse 是 `Promise.allSettled` **并行**跑的。只有扁平的
`[{stage, duration_ms}]` 时，你画不出「它们并排」——只能按完成顺序画成两条首尾相接的条，
**看起来像串行**，误导排障。

所以要 `parent_span_id` + `started_ms`（相对 trace 起点的偏移）：

```
query_processing  ███
hybrid.recall     ██████████████████
  ├ dense.embed        ██████████
  ├ dense.query                  ██
  ├ sparse.load     ███
  ├ sparse.score        █
  └ sparse.fetch              ████
fusion                               █
rerank.rank                           ███
```

**关键坑：父子关系不能用实例里的一个数组当栈。** 栈是单点的，并行时会串：

```
dense 压栈 → await（让出）→ sparse 压栈 → 此时栈顶是 dense 的 span ⇒ sparse 的父认错了
```

正确解法是 `AsyncLocalStorage`（`node:async_hooks`，Node 内置零依赖）：把「当前活跃 span」挂在
**异步上下文**上，`await` 之后各条流还能找回自己的父。这正是 OpenTelemetry JS 关联 span 的做法。
代价：一条「并行不串味」的测试必须钉住（`tests/unit/trace-context.test.ts` 里那条会先失败）。

### 4. 落盘为什么用 jsonl（而不是 sqlite / JSON 数组）

- **append-only 抗崩**：进程半路挂了，最坏丢最后一行；JSON 数组要么整体重写、要么半截非法；
- **可 grep 可 jq**：`tail -f logs/traces.jsonl | jq '.stages[]'` 就是最轻的排障工具；
- **零依赖**：课 8 的 Dashboard 按行读即可。
- 代价：文件会一直长（v1 不做轮转，见第五节）。

### 5. 旁路原则：可观测性组件永远不能成为故障源

`TraceCollector.collect()` 内部 catch 一切 → `logger.warn` → 返回 `false`：

- 磁盘满 / 目录没权限 → 用户的检索**照常返回**；
- MCP 工具里 collector 建不起来 → `collector = undefined`，`trace_id` 照给（id 与「有没有落盘」无关）；
- `trace_enabled: false` → 一条都不写，但 `TraceContext` 照常存在（响应里还有 id 可对日志）。

### 6. 埋点的两种 data：静态 vs 结果驱动

「融合后剩几条 / 过滤后剩几条」跑完才知道，所以 `measure` 的第三参允许给**函数**：

```ts
await timed(trace, 'fusion', () => { ... }, (result) => ({ method: 'rrf', ...result.counts }));
```

抛错时不调用它（没有结果可算），只留 `error` —— 不留半截假数据。

---

## 三、spec 5 段口径 ↔ 我们的段名（对齐表）

F3 验收要求 query trace 含 `query_processing / dense_retrieval / sparse_retrieval / fusion / rerank`；
F4 要求 ingestion 含 `load / split / transform / embed / upsert`。**课 3/4 已经埋好的段名不改**
（`IngestionError.stage` 的 union + 三处测试 + lesson-03 契约），用父子关系与映射表对齐：

| spec | 我们的段名 | 说明 |
|---|---|---|
| Query Processing | `query_processing` | `data: { method: 'rule', keyword_count, filter_keys }` |
| Dense Retrieval | `hybrid.recall` ▸ `dense.embed` + `dense.query` | 父 span = `hybrid.recall` |
| Sparse Retrieval | `hybrid.recall` ▸ `sparse.load` + `sparse.score` + `sparse.fetch` | 同上（与 dense **并排**） |
| Fusion | `fusion` | `data: { method: 'rrf', k, candidates, fused, filtered, limit }` |
| Rerank | `rerank.rank` | 课 4 D6 已有（带 `backend` / `fallback`） |
| （ingestion）Load/Split/Transform | `load` / `split` / `transform` | 课 3 已有 |
| （ingestion）Embed | `encode`（内含 `dense_encoder` / `sparse_encoder`，按批多次） | 名字不同，语义相同 |
| （ingestion）Upsert | `store`（内含 `bm25_upsert` / `image_register`） | 同上；另有 `integrity` / `integrity.skip` / `ingestion.failed` |

---

## 四、关键取舍（面试官最爱问「为什么不」）

| 决策 | 选择了 | 没选 | 理由 |
|---|---|---|---|
| 父子 span 实现 | `AsyncLocalStorage` | 实例级栈 / 给每个调用点加 `parent` 参数 | 栈在并行下串味；加参数要改 20+ 个调用点。ALS 是 OTel JS 的做法，`measure()` 签名不变 |
| 总耗时字段 | `total_elapsed_ms` 未 `finish` 时是 `null` | 每次 `toDict()` 现算「到此刻」 | 没结束就报总数是编数据；`collect()` 会自己补 `finish()` |
| `elapsedMs(未知阶段)` | 返回 `undefined` | 返回 `0` | `0` 会被读成「有这段、耗时 0」，比「没有」更难查 |
| 时间字段名 | 保留 `created_at` | 为对齐 spec 改成 `started_at` | 课 3 契约 + 已有测试 + pipeline 返回值都在用；差异记在这里 |
| 落盘开关 | `observability.trace_enabled`（collector 决定） | 埋点处 `if (enabled)` | 开关、路径都收敛在 collector，埋点代码零条件判断 |
| 落盘失败 | `warn` + 返回 `false`，**永不抛** | 抛给调用方重试 | 可观测性是旁路：写不进 trace 不能把用户的检索变成 `-32603` |
| 幂等 | `WeakSet<TraceContext>`（对象身份） | 按 `trace_id` 字符串去重 | 三条出口都调 `collect` 也不会重复写；不需要额外内存表 |
| 手动构造 pipeline | `collector` 默认 `undefined` = 不落盘 | 默认按 settings 造 | 单测/集成测试不会往仓库 `logs/` 写垃圾；生产由 `createIngestionPipeline` 接上 |
| `measure` 第三参 | `Record \| (result) => Record` | 只能传静态对象 | 候选数 / 过滤后条数只能事后知道；抛错时不调 builder（不留半截数据） |
| MCP 的 `trace_id` | 只进 `structuredContent` | 同时写进 Markdown 正文 | 正文给模型/人读，id 给程序排障；不动课 5 的正文断言 |
| F5 `on_progress` | **本课不做** | 顺带做 | `LEARNING_PLAN` 课 6 是 F1~F4；它是课 8 Dashboard G4 的前置 |

---

## 五、已知上限 / 刻意不做

1. **`traces.jsonl` 不会轮转**：长期跑会一直长（v1 接受）。将来按 `trace_file` 大小/日期切分，
   或加一个 `readTraces(file, {limit})` 的读取器（课 8 的 TraceService 才会需要）。
2. **没有跨进程/跨服务传播**：`trace_id` 只在响应里带出去，没有 `traceparent` 头之类的 W3C 约定；
   MCP 是本地单进程 stdio，v1 不需要。
3. **`evaluation` 类型还没打点**：`TraceType` 预留了 `'evaluation'`，课 7 才会有 `trace_type: 'evaluation'`。
4. **`observability.structured_logging` 仍是不读的遗留字段**（课 0 起 logger 就是 JSON Lines）。
5. **span 没有 `status` 字段**：失败靠 `error` 字段表达（有值即失败），够用且少一个枚举。
6. **并发 `collect` 的失败不重试**：先占占位再写（避免并发重复写），代价是写失败的那条不补写。

---

## 六、面试题速览（详解见 `docs/INTERVIEW_QA.md` 课 6 那 5 题）

1. trace / log / metric 怎么分？RAG 为什么要**显式传** `TraceContext` 而不是全局单例？
2. 扁平 stages 为什么还要父子 span？**实例级栈在并行下为什么会串味**，ALS 怎么解决？
3. 为什么落盘用 jsonl 而不是 sqlite / JSON 数组？代价是什么？
4. 可观测性组件为什么必须「旁路、失败不抛」？`trace_enabled: false` 为什么还保留 `trace_id`？
5. 怎么用 trace 定位「检索慢 30 秒」？（`summarize()` + `dense.embed` 占 90% 的真实数据）

---

## 七、下一课

**课 7 · 评估体系（spec 阶段 H）**：用课 6 的 trace 与既有 `CustomEvaluator`（hit_rate / MRR）
把「检索好不好」变成数字 —— `EvalRunner` + golden test set + 阈值门控（Hit@K ≥ 0.9 / MRR ≥ 0.8），
之后课 8 Dashboard 就有「耗时（trace）+ 质量（评估）」两条线可画。

