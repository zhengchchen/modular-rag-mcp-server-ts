# 课 7 · 评估体系（spec 阶段 H：H1~H5）

> 一句话链路：`golden_test_set.json` → `loadGoldenTestSet`（zod 校验）→ `EvalRunner`
> （逐 case 走 `QueryEngineLike`：`search` → 可选 `rerank` → 投影成 `EvalCase`）
> → `BaseEvaluator`（`custom_metrics` 纯计算 / `llm_judge` LLM-as-judge）
> → `evaluateThresholds`（Hit@K ≥ 0.9 / MRR ≥ 0.8 / NDCG@K ≥ 0.85）
> → `pnpm evaluate` 退出码 0/1/2 + `trace_type: 'evaluation'` 落盘。

课 4 之后，「换 `rrf_k` / 换 reranker / 改 chunk_size」全靠感觉 —— 课 7 是**唯一能回答
「改了到底有没有变好」的东西**（DEV_SPEC L144「拒绝凭感觉调优」）。

---

## 一、代码位置（背下来能指给人看）

| 关注点 | 文件 | 关键设计 |
|---|---|---|
| golden set 契约 | `src/core/evaluation/golden_test_set.ts` | `GoldenTestCaseSchema` + `parseGoldenTestSet`（纯函数）/ `loadGoldenTestSet`（读文件）；**双轨 ground truth** |
| 跑检索 + 算分 | `src/core/evaluation/eval_runner.ts` | `EvalRunner`：逐 case 跑 `QueryEngineLike`、双轨投影、`useRerank` 开关、`eval.*` 埋点 |
| 多后端汇总 | `src/core/evaluation/composite_evaluator.ts` | `CompositeEvaluator`（组合模式，自己也是 `BaseEvaluator` → 跑同一份契约） |
| 阈值门控 | `src/core/evaluation/thresholds.ts` | `DEFAULT_EVAL_THRESHOLDS`（0.9 / 0.8 / 0.85）+ `evaluateThresholds` 纯函数 |
| 纯计算指标 | `src/libs/evaluator/custom_evaluator.ts` | `hit_rate` / `mrr` + **课 7 新增 `ndcg`**（二值相关性 NDCG@K） |
| LLM-as-judge | `src/libs/evaluator/llm_judge_evaluator.ts` | `backend = 'llm_judge'`，指标 `context_precision`；输出解析五重容错 |
| 评估器工厂 | `src/libs/evaluator/evaluator_factory.ts` | 注册 `custom_metrics` + `llm_judge`；`ragas` / `deepeval` 保留但未注册（fail-fast） |
| 配置 | `src/core/settings.ts` · `config/settings.yaml` | `evaluation.backends` 加 `llm_judge`；`evaluation.thresholds` 进 zod（默认值单一来源） |
| prompt | `config/prompts/context_judge.txt` | 只写「怎么判断相关性」；**输出格式说明在代码里**（`OUTPUT_FORMAT_HINT`） |
| CLI | `scripts/evaluate.ts`（`pnpm evaluate`） | `runEvaluateCli(argv, deps)` 可注入；退出码 0/1/2；stdout 一行 JSON |
| 门控回归（H5） | `tests/e2e/recall.test.ts` | `RUN_EVAL_TESTS=1` 门控；真语料 13 条样本，阈值读配置 |

**测试**：`tests/unit/golden-test-set.test.ts`（8）、`tests/unit/eval-runner.test.ts`（8）、
`tests/unit/composite-evaluator.test.ts`（11，含契约 6 条）、`tests/unit/custom-evaluator.test.ts`（17，含 ndcg 4 例）、
`tests/unit/eval-thresholds.test.ts`（10）、`tests/unit/llm-judge-evaluator.test.ts`（17，含契约 6 条）、
`tests/unit/evaluator-factory.test.ts`（12）、`tests/e2e/evaluate-cli.test.ts`（9）、
`tests/e2e/recall.test.ts`（1，门控）。

### 切片与提交

| 切片 | 内容 | 提交 |
|---|---|---|
| 1 | golden test set 契约与加载器（双轨 ground truth） | `07d24dc` |
| 2 | `EvalRunner`（检索 → `EvalCase` → 指标 + `eval.*` 埋点） | `7658507` |
| 3 | `CompositeEvaluator`（并行汇总 + 同名指标冲突 fail-fast） | `f896d70` |
| 4 | `ndcg` 指标 + `settings.evaluation.thresholds` 与阈值判定 | `ec1b590` |
| 5 | 自研 LLM-as-judge（`llm_judge` / `context_precision`）替代 ragas | `53a400f` |
| 6 | `pnpm evaluate` CLI（退出码 + evaluation trace） | `c149b32` |
| 7 | Recall 回归门控（真语料 13 条） | `a4b9615` |
| 8 | 本文件 + 面试题 5 题 + ADR + 会话日志 + 进度表 | 收口提交 |

---

## 二、原理（前端类比版）

### 1. 为什么要有评估：log / trace / metric 的第三块

| | 回答什么问题 | 本项目里的东西 |
|---|---|---|
| **log** | 这一刻发生了什么 | `logger`（JSON Lines → stderr，课 0） |
| **trace** | **这一次**请求每一步慢在哪、错在哪 | `logs/traces.jsonl`（课 6） |
| **metric** | **整体**质量怎么样、改了有没有变好 | 本课：`hit_rate` / `mrr` / `ndcg` / `context_precision` |

前端类比：log = console.log，trace = Performance 面板里那一次加载的瀑布图，
metric = 埋点平台上的「首屏耗时 P75 / 转化率」。前两个告诉你「这次怎么了」，
第三个才能回答「版本 A 和版本 B 哪个好」——**没有第三个，前两个只能救火，不能决策**。

### 2. 三个无 LLM 指标各自回答什么（都能手算）

| 指标 | 回答 | 3 条样本（命中第 1 / 第 3 / 未命中） |
|---|---|---|
| `hit_rate`（Hit@K） | **能不能找到** | `(1+1+0)/3 ≈ 0.667` |
| `mrr` | 找到的**排第几**（只看第一个命中） | `(1 + 1/3 + 0)/3 ≈ 0.444` |
| `ndcg` | **整个排序**好不好（看重所有相关项的位置） | 二值相关性 `DCG=Σ rel_i/log2(i+1)`，`IDCG` 按 `min(|相关|,K)` 截断 |

为什么三个都要：`hit_rate` 对排名完全不敏感（第 1 名和第 3 名一样算命中）；
`mrr` 只认第一个命中，第 2 个相关项排第 5 也看不出来；**只有 NDCG 对「其余相关项的位置」敏感**。
DEV_SPEC 4.3 L1216 给的三条达标线正好是这三个（0.9 / 0.8 / 0.85）。

两个极易写错的点（都有测试钉住）：
- **K 是什么**：显式 `topK` 就用它；没给就用「系统实际返回的条数」。
  否则「返回 1 条但命中」会被算成 0.63 分 —— 那是**召回少**（`hit_rate` 已经表达），不是排序差。
- **IDCG 要按 `min(|相关|, K)` 截断**：相关 3 个但只允许排 2 个时，分母不能按 3 算。

### 3. ground truth 为什么要「双轨」（本课最容易被忽略的一条）

spec H3 只给了 `expected_chunk_ids`，但我们课 3 的 chunk id 是 `{doc_id}_{index:04d}_{hash8}`：
**内容或 `chunk_size` 一改，id 全变**。把 chunk id 写死进 golden set = 「调一次 `chunk_size`，全部样本变红」
——那不是回归，是噪音。

所以本仓库的 golden set 有两条轨（`golden_test_set.ts`）：
- `expected_chunk_ids`：精确，适合「我就是要这一块」的回归样本；
- `expected_sources`：**文件名**（来自 chunk metadata 的 `source_path`），**稳定**，适合「相关的那篇文档有没有被召回」。

判命中 = 两轨取并集。落地方式很讲究：**不改 `libs/evaluator` 的契约**（`EvalCase` 只有 ids），
而是在 `EvalRunner` 里做**投影** —— 召回结果里来自期望文件的那些 chunk，其 `chunk_id` 就地并入 `expectedIds`，
于是 `hit_rate/mrr/ndcg` 的位数（尤其是 MRR 的 `1/r`）不会被多加的假 id 挤歪。

一个必须兜的边界：**一条都没召回到期望文件时 `expectedIds` 会是空**，
而 Evaluator 契约 3 规定「`expectedIds` 空 → 抛错（没有标准答案）」。
但这明明是**合法的 0 命中**，不是「样本没写 ground truth」→ 兜 `source:<文件名>` 这种永不匹配的占位，
于是老老实实评 0 分（契约 2），而不是把整次评估炸掉。

### 4. LLM-as-judge 为什么只做 `context_precision`

原 spec H1 是「封装 Ragas」，TS 生态没有等价物 → 按 `LEARNING_PLAN §4` 走「自研指标 + LLM-as-judge」。
`LlmJudgeEvaluator` 只实现 **`context_precision`**（把「问题 + k 个片段」交 LLM 逐条判相关，
分值 = 相关数 / k）：它**不需要参考答案、也不需要生成答案**。

**刻意不做 `faithfulness` / `answer_relevancy`**：它们要评「生成的答案」，
而本仓库这条链路**不生成答案**（课 5 的 MCP 响应是拼接引用，不是 LLM 生成）。
没有答案就没法评答案 —— 与其先编一个答案再评它，不如老实不做，并在错误消息里写清（配 `faithfulness` 会被
`CustomEvaluator` 的构造期 `LibsError` 拦住）。

### 5. 阈值为什么进配置、门控测试为什么门控

- **阈值进配置**（`settings.evaluation.thresholds`）：调阈值是评估的日常动作，
  写死在测试里等于「调参 = 改测试」（同 `retrieval.k1/b` 的先例）。
- **`>=` 语义**：刚好等于阈值算达标（阈值是底线，不是「要超过」）。
- **配了阈值但报告里没这个指标 → 整体不通过**（`missing`）：
  闸门根本没关上不能默认放行（比如配了 `ndcg` 阈值却只算了 `hit_rate/mrr`）。
- **门控测试默认 skip**（`RUN_EVAL_TESTS=1`）：要真 embedding（花钱）+ 真 `data/`（gitignored），
  同课 5 的 `RUN_MCP_CORPUS_TESTS` 纪律 —— 默认 `pnpm test` 必须秒过、离线、不花钱。

---

## 三、真机验收（`golden` 集合：`docs/lessons/*.md` 摄取产物）

**摄取**（关闭 LLM 精炼，只跑 embedding，避免 16s/次的 LLM 调用）：

```bash
pnpm ingest --collection golden --path docs/lessons   # 7 文件 → 93 chunk / 1841 BM25 词项 / 0 失败（~2s）
```

**门控回归**：

```bash
RUN_EVAL_TESTS=1 pnpm exec vitest run tests/e2e/recall.test.ts
```

| 项 | 真机结果 |
|---|---|
| 样本数 | 13 条（覆盖 7 篇 lesson；ground truth 只用 `expected_sources`） |
| 指标（`topK=5`，`rerank.backend: none`） | **hit_rate = 1.0000**（阈值 0.90）· **mrr = 0.9038**（0.80）· **ndcg = 0.9010**（0.85）→ **通过** |
| 耗时 | 1.77s（13 次 embedding ≈ 290ms/次，其余本地） |
| 未排第 1 的样本 | 「rerank 后端失败或超时怎么回退」→ rank 2（召回 lesson-02/04/06/04/03）；「MCP 工具出错时返回协议错误还是 isError」→ rank 4（前 3 名都是 lesson-01 的其他 chunk） |

结论：**混合检索在这套语料上能把 13 条问题都命中（hit_rate 1.0），排序质量 ~0.90**；
两条非第一位的样本都是「语义很近的兄弟文档」（lesson-01 抢了 lesson-05 的位置）——
这正是将来换 reranker / 调 `rrf_k` 时**该看它有没有变好**的那两个数字。

---

## 四、关键取舍（面试官最爱问「为什么不」）

1. **`EvalRunner` / `CompositeEvaluator` 放 `src/core/evaluation/` 而不是 spec 写的 `src/observability/evaluation/`**：
   本仓库的 `observability` = 旁路（日志 / trace），而评估是**要跑检索、可能花钱**的分析任务；
   编排层放 `core/` 与 `core/query_engine/` 对齐。`libs/evaluator/` 只放「可插拔后端」。
2. **`BaseEvaluator` 用批量签名**（课 2 就定的）→ 课 7 的 `EvalRunner` 只做「翻译 + 聚合」，
   指标算法一份不重写；`details` 逐 case 对齐，坏样本能定位到具体问题。
3. **评估不生成答案**：MCP 工具返回拼接引用，所以不评 `faithfulness`（见第二节 4）。
4. **`ragas` / `deepeval` 枚举值保留但未注册**：配了会 `UnsupportedProviderError` fail-fast，
   比「静默跳过」诚实（否则你以为评了 faithfulness）。
5. **`CompositeEvaluator` 同名指标冲突直接抛错**：合并后 `hit_rate` 到底是哪个后端的？
   分不清就别合。且**子 evaluator 抛错整体抛**（半份报告会被读成「都评过了」）。
6. **LLM 输出按「不可信输入」处理**（沿用课 2 LLMReranker 的容错）：剥 ```json 围栏、认裸数组、
   **漏评 index 当不相关、幻觉 index 忽略**、解析失败抛 `LibsError`
   （**不静默给 0 分** —— 0 分是「评出来不相关」，解析失败是「没评成」）。
7. **没有片段可评（`retrievedIds: []`）→ 0 分且一次 LLM 都不调**（一分钱不该花）；
   `EvalCase` 新增**可选** `retrievedTexts`（判相关性必须看正文），纯计算指标忽略它。
8. **评估也留 trace**（`trace_type: 'evaluation'`，成功与失败都 `collect`）：
   「哪条样本慢」和「检索哪一段慢」是同一类问题。
9. **CLI 退出码语义**：0 通过 / 1 阈值未达标或评估失败 / 2 参数、配置或 golden set 读不了
   —— 与 ingest（C15）、query（D7）同一套，CI 里能直接 `if pnpm evaluate; then`。

---

## 五、已知上限 / 刻意不做

1. **只评检索，不评生成**：没有「答案」就没有 `faithfulness` / `answer_relevancy`；
   等真正加了生成环节（课 9 Agent Client 或将来加 answer 合成）再补。
2. **golden 真实语料只覆盖 `docs/lessons/*.md`**（93 chunk / 13 条样本）：
   对「调参有没有效」够用，对「上线质量」远远不够；真正的 golden set 要长期攒坏 case（spec 4.3 L1208）。
3. **`expected_keywords` 只进了契约、还没参与打分**：它是给人工标注留的旁证字段，
   「命中片段是否含关键词」的校验属后续（要么做进 `CustomEvaluator`，要么让 `llm_judge` 用）。
4. **`NDCG` 是二值相关性**（命中=1 / 未命中=0）：没有分级标注（0/1/2/3）——
   分级 NDCG 需要人工给「部分相关」打分，本仓库没有这种标注。
5. **`llm_judge` 没有真机验收测试**（只有桩 LLM 的单测 + 契约）：要花钱且抖动大，
   v1 只保证「解析与降级正确」；真机跑法 = 把 `evaluation.backends` 改成
   `[custom_metrics, llm_judge]` 后 `pnpm evaluate --collection golden`。
6. **metadata 过滤下推仍未做**（课 4 遗留）：评估里若叠加 `doc_type` 这类高选择性过滤，
   会复现「融合后过滤可能不足 top_k」的老问题（lesson-04 第五节）。
7. **`pnpm evaluate` 默认读仓库 `config/settings.yaml`**（含 local 覆盖）：
   真机跑请确保 embedding key 可用；离线试跑看 `tests/e2e/evaluate-cli.test.ts` 的注入方式。

---

## 六、面试题速览（详解见 `docs/INTERVIEW_QA.md` 课 7 那 5 题）

| 问题 | 一句话 |
|---|---|
| hit_rate / MRR / NDCG 有什么区别，为什么都要？ | 找到没 / 第一个排第几 / 整个排序好不好；只留一个都会漏掉一类退化 |
| 为什么 ground truth 要 chunk id + 文件名双轨？ | chunk id 含内容哈希，改 `chunk_size` 就全变；文件名稳定，回归不至于一改就全红 |
| LLM-as-judge 怎么防它乱说？为什么不评 faithfulness？ | 一次一 chat 评全部片段、编号 + JSON + zod；漏评算不相关、幻觉忽略、解析失败抛错；没生成答案就不评答案 |
| 评估阈值为什么进配置？为什么门控测试默认 skip？ | 调阈值是日常动作；真机要花钱 + 依赖 gitignored 的 `data/`，默认必须秒过 |
| `EvalRunner` 为什么单独一层，不塞进 CLI？ | 检索（`QueryEngineLike`）与算分（`BaseEvaluator`）两拨组件，粘合只有一处；注入 Fake 就能离线测 |

---

## 七、下一课

**课 8 · Dashboard（spec 阶段 G，选做）**：React 轻量版六页面（系统总览 / 数据浏览 / Ingestion 管理 /
Ingestion 追踪 / Query 追踪 / 评估面板），含课 6 欠下的 **F5 `on_progress`**（进度条要用）
与读 `logs/traces.jsonl` 的 TraceService。评估面板那一页今天的数据已经齐了：
`EvalRunner` → 指标表 + 逐样本明细 + 历史对比（`trace_type: 'evaluation'` 的记录里就有指标）。
