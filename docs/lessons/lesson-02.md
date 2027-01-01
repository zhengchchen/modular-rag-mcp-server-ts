# 课 2 学习总结 · Libs 可插拔层（对应 DEV_SPEC B1~B7）✅

> **状态**：✅ 完成（2027-01-01）。B1~B7 全落地：**LLM** 4 provider、**Embedding** 3 provider、**Splitter** recursive、**VectorStore** lancedb、**Reranker** none / llm / cross_encoder、**Evaluator** custom_metrics。
> 面试题详细版：`docs/INTERVIEW_QA.md` 课 2（**9 题**）。决策记录：`AGENTS.md` §6 ADR；过程记录：`docs/SESSION_LOG.md` 会话 3~4。

---

## 〇、spec 出处速查（我们做的 ↔ DEV_SPEC 位置）

| 我们做的 | DEV_SPEC 出处 |
|---|---|
| 六个 `Base*` 抽象 + 配置驱动工厂（`provider_registry`） | §3.3.1~§3.3.5；B1~B6（L1962~1967） |
| LLM 四 provider（openai / deepseek / azure / ollama） | B7.1（L1968）、B7.2（L1969） |
| Embedding 三 provider（openai / azure / ollama） | B7.3（L1970）、B7.4（L1971） |
| Recursive Splitter（+ 代码块保护） | B7.5（L1972） |
| VectorStore（spec 的 Chroma → TS 版换 **LanceDB**） | B7.6（L1973）；表/查询语义见 §3.3.x |
| LLM Reranker / Cross-Encoder Reranker | B7.7（L1974）、B7.8（L1975）；Rerank Backend 三种模式见 §3.3.x（L341~346） |
| CustomEvaluator（hit_rate / MRR） | B6（L2202~2209）；「自定义指标」一栏 §3.3.4 L587；达标阈值 §4.3 L1216 |
| **本课不做**：golden_test_set / EvalRunner / Ragas / Composite / 阈值门禁 | 课 6 的 H1~H5（L3033~3103） |
| **本课不做**：Vision LLM（B8/B9） | 归课 3 的 C7（ImageCaptioner） |

---

## 一、今天学到的原理（12 条）

1. **可插拔三件套**：`抽象基类`（契约）+ `配置驱动工厂`（选型）+ `注册表`（名字 → 创建函数）。「改一行配置换后端」= 业务层只依赖抽象。
2. **不静默兜底**：未注册的 provider/backend 一律抛 `UnsupportedProviderError`（消息带已支持列表）。
   只有**显式配置**（如 `rerank.backend: none`）才算合法回退。
3. **注册表要可注入**：`createXxx(cfg, registry = defaultRegistry)` —— 测试用 Fake 表、生产用默认表；否则 vitest 同进程里一个 `register('fake')` 会污染其它测试。
4. **抽象用 `abstract class`**：能放**共享实现**（`embedOne`、`toRanked`、`validateRecords`、`validateCandidates`、`validateCases`）和**基类统一校验**；TS 结构化类型让 Fake 天然兼容。
5. **错误分层 + 统一脱敏**：`ProviderConfigError`（构造期 fail-fast）vs `ProviderCallError`（运行期，带 provider + status）；`describeProviderError()` 把 api_key 抹成 `***`。
6. **命名一致**：Libs 层参数名与 `config/settings.yaml` 同名（snake_case：`max_tokens`、`chunk_size`），函数名仍 camelCase。
7. **契约写进测试**：先写「契约函数」`runVectorStoreContract / runRerankerContract / runEvaluatorContract`，让 Fake 与真实实现跑**同一份**；只要它绿，抽象就真的挡住了实现差异。
8. **第三方库行为：先看源码 + 最小实验，再采信文档/AI 结论**。本课三个案例：LangChain JS≠Python、LanceDB 静默 pad `null`、transformers.js 的 pipeline 不支持 `text_pair`。
9. **向量库契约**：后端只给 `distance`，`score = 1 - distance` 换算只在基类；metadata 存 **JSON 字符串列**（不锁 schema，代价是不能直接 where）；**懒建表**（没数据推不出 schema）；维度不一致必须自己拦。
10. **Reranker 三态归一化 + LLM 输出容错**：`none` 透传上游分（不伪造）/ `cross_encoder` `sigmoid(logit)` / `llm` `0-10 → /10`；LLM 输出要剥围栏、认裸数组、忽略幻觉 id、重复取第一次、漏的补 0 分、越界 clamp；**解析失败抛错**（回退是课 4 的决策）。
11. **Evaluator 是「集合指标」**：hit_rate（能不能找到）/ MRR（排得靠不靠前）都是平均值 → **批量签名**；不支持的 metric（如 `faithfulness`）**抛错不跳过**。
12. **凭据与模板分离 + 门控真机测试**：`settings.yaml`（模板，入库）+ `settings.local.yaml`（gitignore，深合并）；要联网/花钱的测试用 `RUN_MODEL_TESTS` / `RUN_LLM_TESTS` 门控，默认 `pnpm test` 秒过。

---

## 二、代码地图（24 个源文件 + 4 个夹具）

| 模块 | 文件 | 一句话 |
|---|---|---|
| 共享骨架 | `libs/provider_registry.ts` | 名字 → 创建函数；未注册抛 `UnsupportedProviderError`；可注入、统一 async |
| | `libs/errors.ts` | `LibsError` / `UnsupportedProviderError` / `ProviderConfigError` / `ProviderCallError` + `statusOfError` / `describeProviderError`（脱敏） |
| | `libs/fetch.ts` · `libs/azure_config.ts` · `libs/ollama_http.ts` | `FetchLike` 类型 · Azure 必填字段检查 · Ollama POST + 超时/连接失败翻译 |
| LLM | `llm/base_llm.ts` · `llm_factory.ts` | 契约 `ChatMessage/ChatOptions/ChatUsage/ChatResponse`；默认表注册 4 provider |
| | `llm/openai_llm.ts`（DeepSeek 复用）· `azure_llm.ts` · `ollama_llm.ts` | 差异收敛在工厂阶段；`fetch` 可注入；`max_tokens → options.num_predict` |
| Embedding | `embedding/base_embedding.ts` · `embedding_factory.ts` | 3 条契约 + `embedOne()` 共享实现 |
| | `embedding/openai_embedding.ts`（Azure 复用）· `azure_embedding.ts` · `ollama_embedding.ts` | 按 `index` 排序；空输入不发请求；条数/维度运行时校验 |
| Splitter | `splitter/base_splitter.ts` · `splitter_factory.ts` · `recursive_splitter.ts` | 基类校验 chunk_size/overlap；**配置段 `settings.ingestion`、选型键 `cfg.splitter`**；补 `'\n# '` + 代码块占位符保护 |
| VectorStore | `vector_store/base_vector_store.ts` | `VectorRecord{id,vector,text,metadata}` / `VectorHit{distance,score}`；`upsert/query/getByIds/deleteByIds/count`；共享 `validateRecords` + `scoreOf` |
| | `vector_store/lancedb_store.ts` | 懒建表 + `mergeInsert` 幂等 + cosine `vectorSearch` + `metadata_json` 列 + schema 维度守卫 + `run()` 错误翻译 |
| | `vector_store/vector_store_factory.ts` | 选型键 **`cfg.backend`**；只注册 `lancedb`（chroma/qdrant/pinecone 报错） |
| Reranker | `reranker/base_reranker.ts` | `RerankCandidate{id,text,score?}` / `RerankResult{candidate,score,rank}`；共享 `validateCandidates` + `toRanked` + `clamp01` |
| | `reranker/none_reranker.ts` | 保序 + 透传上游分数（显式配置的「关闭」） |
| | `reranker/llm_reranker.ts` | 一次 chat 打分；`maxCandidates=20`；`OUTPUT_FORMAT_HINT` 在代码里；`extractJsonBody` + zod + 五重容错 |
| | `reranker/cross_encoder_reranker.ts` | 注入 scorer + 懒加载默认 scorer（`AutoTokenizer(text,{text_pair})` + `AutoModelForSequenceClassification`）；`sigmoid`；`dtype:'q8'`；`resolveModelHost`（`HF_ENDPOINT`/endpoint） |
| | `reranker/reranker_factory.ts` | 注册表吃**上下文对象** `{cfg,llm,promptTemplate,scorer,endpoint,localModelPath,dtype}`；只有 llm 后端读 prompt 文件 |
| Evaluator | `evaluator/base_evaluator.ts` | `EvalCase{query,expectedIds,retrievedIds}` / `MetricScore` / `EvalReport`；共享 `validateCases` |
| | `evaluator/custom_evaluator.ts` | `hit_rate`（Hit@K）+ `mrr`（1/rank）；`topK` 截断；不支持的 metric 抛错 |
| | `evaluator/evaluator_factory.ts` | `createEvaluators()` 按 `evaluation.backends`（数组）返回数组；全有或全无 |
| 配置 | `core/settings.ts` | zod schema + `validateSettings` + **`loadSettings(path,{withLocal})` 深合并 `*.local.yaml`** + `mergeConfig` |
| 其它 | `config/prompts/rerank.txt` · `config/settings.yaml` | 真模板（只写相关性判断，格式在代码里）· 配置模板（真凭据放 `settings.local.yaml`） |

测试夹具（`tests/fixtures/`）：`stub_fetch.ts`（fetch 桩）、`vector_store.ts`（`InMemoryVectorStore` + 契约函数）、`reranker.ts`（契约函数）、`evaluator.ts`（`FakeEvaluator` + 契约函数）。

---

## 三、验证结果（当时真实输出）

- `pnpm test` → **26 files（24 passed / 2 skipped）/ 286 tests（284 passed / 2 skipped）**（课 2 起点是 33 passed）
- `pnpm typecheck` → 0 错；`pnpm build` → `dist/index.js` **15.55 KB**
- 真机（门控，默认 skip）：
  - `RUN_MODEL_TESTS=1 … cross-encoder-model.test.ts` → ✅ 8.59s（q8 权重 24MB，缓存于 `node_modules/@huggingface/transformers/.cache/`）
  - `RUN_MODEL_TESTS=1 CROSS_ENCODER_LOCAL_MODEL_PATH=./data/models …` → ✅ **112ms**（离线本地权重，权重已放 `data/models/Xenova/ms-marco-MiniLM-L-6-v2/`，`data/` 不入库）
  - `RUN_LLM_TESTS=1 … llm-reranker-model.test.ts` → ✅ 3.15s / 1.9s（deepseek，一次 chat）
  - `RUN_EMBEDDING_TESTS=1 … embedding-model.test.ts` → ✅ 494ms（硅基流动 `BAAI/bge-m3`，1024 维；语义相近 cosine 更近）
- 依赖：`openai@7.83.0`、`@langchain/textsplitters@1.0.2`（+ peer `@langchain/core@1.5.7`）、`@lancedb/lancedb@0.42.1`、`@huggingface/transformers@4.3.2`

---

## 四、面试题速览（详细版见 `docs/INTERVIEW_QA.md` 课 2，共 9 题）

| # | 题目 | 一句话答案 |
|---|---|---|
| Q1 | AI 说「LangChain 内置 `\n#{1,6} ` 与代码块保护」——如何判断对错？ | 看安装版本源码 + 最小实验：JS 版**不含 `"\n# "`**、**无围栏意识**（那是 Python 版）；给证据不给定性 |
| Q2 | 代码块保护为什么用「占位符」？ | 先藏后放最简；代价是含代码块的 chunk 超 `chunk_size`（契约显式例外，测试钉住） |
| Q3 | 怎么做到改一行配置换后端？注册表为什么要可注入？ | 抽象基类 + 配置驱动工厂 + 注册表；注入表让测试隔离，未知 provider 报错不兜底 |
| Q4 | 为什么 `abstract class` 而不是 `interface`？ | `embedOne` / `toRanked` / `validate*` 共享实现 + 基类统一校验 |
| Q5 | provider 要打 HTTP，怎么测才不打网络又能证明请求形状对？ | 注入 `fetch` 桩（记录 + 回放），SDK 组装逻辑真实执行；不用 `vi.mock('openai')` |
| Q6 | VectorStore 契约怎么定？为什么「共享契约函数 + 两套实现」？ | 5 方法 6 契约；`distance→score` 只在基类换算；Fake 与真 LanceDB 跑同一份契约函数 |
| Q7 | 接 LanceDB 踩了哪些坑？ | 维度不一致**静默 pad null** → 自己按 schema 拦；读出的 `vector` 是 Arrow `Vector`；`interface` 无隐式索引签名（用 `type`）；`mergeInsert` 做 upsert；`connect()` 会自动建目录 |
| Q8 | Reranker 三态怎么算分？LLM 输出不可信怎么办？为什么解析失败抛错？ | 归一化到 [0,1]（透传 / sigmoid / ÷10）；五重容错；**回退是课 4 core 的决策** |
| Q9 | hit_rate / MRR 怎么算？为什么不评答案质量？为什么批量签名？ | 命中 0/1 与 1/rank 的平均；faithfulness 要 LLM-as-judge（课 6）；集合指标 → 批量 API |

### 延伸问答（可能被追问）

- **换 LLM 要改什么？** 只改 `config/settings.yaml`（或 `settings.local.yaml`）的 `llm.provider` + 凭据，业务代码零改动。
- **为什么 Embedding 必须按 `index` 排序？** 服务端返回顺序不保证，不排序会导致「第 i 条文本的向量」错位（极难查）。
- **向量空间能混用吗？** 不能。换 embedding 模型 → 维度/空间都变了，必须重建集合（LanceDB 的 schema 维度守卫会拦住）。
- **为什么 `chunk_overlap` 必须小于 `chunk_size`？** 否则切分原地打转（`BaseSplitter` 构造器直接抛 `LibsError`）。
- **Ollama 为什么不复用 `OpenAICompatibleLLM`？** 协议不同（`/api/chat`、无鉴权、`options.num_predict`、响应结构不同、需超时），但与 Ollama Embedding 共用 `ollama_http.ts`。
- **cross-encoder 为什么不能用 `pipeline('text-classification')`？** 读源码确认它只把 `texts` 给 tokenizer、没有 `text_pair` 位 → 必须 `AutoTokenizer` + `AutoModelForSequenceClassification`。
- **为什么真实凭据不写进 `settings.yaml`？** 凭据不该进版本库；且改了模板会让「读真实配置」的测试变红（只能断言「按配置值路由」，不能断言取值）。

---

## 五、下一步

- **课 3 · Ingestion 管线（spec C1~C14）**：`core/types.ts`（Document / Chunk / ChunkRecord）→ SHA256 幂等 → Loader（`unpdf`）→ DocumentChunker（调 libs `splitter`）→ Transform（ChunkRefiner / MetadataEnricher）→ ImageCaptioner（**B8/B9 Vision LLM** 在这里落地）→ DenseEncoder / SparseEncoder → BM25Indexer → VectorUpserter（调 libs `vector_store`）→ Pipeline 编排 + `scripts/ingest`。
- 课 4 会用本课的 `VectorStore.query`（D2）、`getByIds`（D3）、`Reranker`（D6，含 fallback + trace）。
- 课 6 会用本课的 `BaseEvaluator`（H1 注册 `ragas`、H2 `CompositeEvaluator` 并行汇总、H3 `EvalRunner` + `golden_test_set.json`、H5 阈值门禁）。

