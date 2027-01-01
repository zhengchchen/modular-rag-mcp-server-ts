# 课 2 学习总结 · Libs 可插拔层（对应 DEV_SPEC B1~B7）🔶 进行中

> **状态**：🔶 进行中（约 70%）。已完成 **LLM**（B1 + B7.1/B7.2）、**Embedding**（B2 + B7.3/B7.4）、**Splitter**（B3 + B7.5，仅 recursive）。
> **还差**：B4 + B7.6 VectorStore（LanceDB）、B5 + B7.7/B7.8 Reranker、B6 Evaluator。
> 本文随切片推进更新；面试题详细版见 `docs/INTERVIEW_QA.md` 课 2。

---

## 一、今天学到的原理（8 条）

1. **可插拔的三件套**：`抽象基类`（契约）+ `配置驱动工厂`（选型）+ `注册表`（名字 → 创建函数）。
   「改一行配置换后端」= 业务层只依赖抽象，具体实现由 `settings.*.provider` 决定。
2. **不静默兜底**：未注册的 provider 一律抛 `UnsupportedProviderError`（消息里列出已支持项）。
   只有**显式配置**（如 `rerank.backend: none`）才算合法回退。
3. **注册表要可注入**：`createLLM(cfg, registry = defaultLLMRegistry)` —— 测试用 Fake 表、生产用默认表。
   否则 vitest 同进程里一个 `register('fake')` 会污染其它测试。
4. **抽象用 `abstract class`**：能装**共享实现**（`BaseEmbedding.embedOne`、`BaseSplitter.isEmpty`）
   和**基类构造器统一校验**（`chunk_size > 0` 且 `0 ≤ overlap < size`）；TS 结构化类型让 Fake 天然兼容。
5. **错误分两层**：`ProviderConfigError`（构造期 fail-fast：缺 api_key/endpoint）vs
   `ProviderCallError`（运行期：HTTP 状态码 / 连接失败 / 超时 / 响应形状不对）；**统一脱敏出口** `describeProviderError()`。
6. **命名一致**：Libs 层参数名与 `config/settings.yaml` **同名**（snake_case：`max_tokens`），
   函数名/局部变量仍 camelCase —— 避免「同一概念两个名字」（被 tsc `TS2561` 抓过一次）。
7. **契约要写进测试**：Embedding 三条（长度对齐 / 空输入短路 / 维度稳定）、Splitter 四条；
   违反契约的实现会被 `embedOne` 或运行时校验挡住，而不是产生脏数据。
8. **第三方库行为先验证再采信**：同一个库的 Python 版与 JS 版可能完全不同（见下「踩坑」）。

---

## 二、代码地图（截至切片 8）

| 文件 | 作用 | 关键点 |
|---|---|---|
| `src/libs/provider_registry.ts` | 6 个工厂共用的路由表 | `register/create/has/names`；未注册 → `UnsupportedProviderError`；统一 `async` |
| `src/libs/errors.ts` | Libs 层错误 + 两个工具 | `LibsError` → `UnsupportedProviderError` / `ProviderConfigError` / `ProviderCallError`；`statusOfError()`、`describeProviderError()`（脱敏） |
| `src/libs/fetch.ts` | `FetchLike` 类型 | 避免 Ollama 为了一个类型去 import `openai` 包 |
| `src/libs/azure_config.ts` | Azure 必填字段检查 | `missingAzureFields()` 被 LLM 与 Embedding 共用 |
| `src/libs/ollama_http.ts` | Ollama POST + 错误翻译 | `postOllamaJson()`：连接失败 / 超时（`AbortSignal.timeout`）/ HTTP 非 2xx / 非 JSON |
| `src/libs/llm/base_llm.ts` | LLM 契约 | `ChatMessage/ChatOptions/ChatUsage/ChatResponse`；`abstract BaseLLM`（provider/model/chat） |
| `src/libs/llm/llm_factory.ts` | LLM 工厂 | `LlmSettings = Settings['llm']`；默认表注册 4 个 provider |
| `src/libs/llm/openai_llm.ts` | OpenAI / DeepSeek 共用实现 | 构造期校验 api_key；`fetch`/`client` 可注入；错误脱敏 |
| `src/libs/llm/azure_llm.ts` | Azure 实现 | `AzureOpenAI`（`api-key` 头 + `/deployments/{部署名}` + `api-version`），复用上面那份 `chat()` |
| `src/libs/llm/ollama_llm.ts` | Ollama 实现 | `/api/chat`；`max_tokens → options.num_predict`；zod 校验响应；`usage` 两计数齐才给 |
| `src/libs/embedding/base_embedding.ts` | Embedding 契约 | 3 条契约 + `embedOne()` 共享实现（并挡住违反契约的实现） |
| `src/libs/embedding/embedding_factory.ts` | Embedding 工厂 | 默认表注册 openai / azure / ollama |
| `src/libs/embedding/openai_embedding.ts` | OpenAI（+Azure 复用） | 批量 `input`；**按 `index` 排序**（服务端不保证顺序）；空输入不发请求；`dimensions` 可选 |
| `src/libs/embedding/azure_embedding.ts` | Azure Embedding | 校验 3 字段 → `AzureOpenAI` → 注入同一个实现类 |
| `src/libs/embedding/ollama_embedding.ts` | Ollama Embedding | `/api/embed`；**运行时校验**「条数一致」「维度一致」 |
| `src/libs/splitter/base_splitter.ts` | Splitter 契约 | 基类构造器校验 chunk_size/overlap；`isEmpty()` |
| `src/libs/splitter/splitter_factory.ts` | Splitter 工厂 | 配置段是 **`settings.ingestion`**，选型键是 `cfg.splitter` |
| `src/libs/splitter/recursive_splitter.ts` | recursive 实现 | 补 `'\n# '` 分隔符 + 代码块占位符保护（见下） |

测试：`tests/fixtures/stub_fetch.ts`（fetch 桩夹具）+ 8 个 LLM/Embedding/Splitter 测试文件。

---

## 三、验证结果（当时真实输出）

- `pnpm test` → **13 files / 125 passed**（会话开始是 33 passed）
- `pnpm typecheck` → 0 错
- `pnpm build` → `dist/index.js` 14.50 KB（libs 尚未被 cli 引入，体积不变）
- 提交：`728d7d9`（批 1：切片 1~7）、`237a1a1`（批 2：切片 8）
- 新依赖：`openai@7.83.0`、`@langchain/textsplitters@1.0.2` + `@langchain/core@1.5.7`（peer）

---

## 四、面试题速览（详细版见 `docs/INTERVIEW_QA.md` 课 2）

| # | 题目 | 一句话答案 |
|---|---|---|
| Q1 | AI/文档说「LangChain 内置 `\n#{1,6} ` 已处理全部标题、代码块也内置保护」——怎么判断对不对？ | 看安装版本源码 + 最小实验：JS 版**不含 `"\n# "`**、**无围栏意识**（那是 Python 版）；附打印分隔符表 + 反例实验 + 源码行号 |
| Q2 | 代码块保护为什么用「占位符」而不是「切完再合并修复」？ | 先替换成无分隔符的占位符再还原，最简；代价是含代码块的 chunk 会超 `chunk_size`（契约第 3 条显式例外，有测试钉住） |
| Q3 | 怎么做到「改一行配置换 LLM / Embedding / 切分策略」？注册表为什么要可注入？ | 抽象基类 + 配置驱动工厂 + 注册表；注入表让测试隔离，未知 provider 一律报错不兜底 |
| Q4 | 为什么用 `abstract class` 而不是 `interface`？举自己代码里的收益 | `embedOne()` / `isEmpty()` 共享实现 + `BaseSplitter` 构造器统一校验 |
| Q5 | provider 要打 HTTP，怎么测才既不打网络又能证明请求形状对？ | 注入 `fetch` 桩（记录 + 回放），SDK 组装逻辑真实执行；不用 `vi.mock('openai')` |

### 延伸问答（可能被追问）

- **换 LLM 要改什么？** 只改 `config/settings.yaml` 的 `llm.provider`（+ 对应凭据），业务代码零改动；四个 provider 都已注册并有测试盯「注册表 ↔ 枚举一致」。
- **为什么 Embedding 必须按 `index` 排序？** 服务端返回顺序不保证，不排序会导致「第 i 条文本的向量」错位 —— 这种 bug 极难查。
- **向量空间能混用吗？** 不能。换了 embedding 模型，查询向量与库里的向量不可比（维度可能也不同），必须重灌。
- **为什么 `chunk_overlap` 必须小于 `chunk_size`？** 否则切分原地打转（`BaseSplitter` 构造器直接抛 `LibsError`）。
- **Ollama 为什么不复用 `OpenAICompatibleLLM`？** 协议不同（`/api/chat`、无鉴权、`options.num_predict`、响应结构不同、需要超时）；但它和 Ollama Embedding 共用 `ollama_http.ts`。

---

## 五、下一步

- **切片 9**：`B4 + B7.6 VectorStore` —— `BaseVectorStore`（upsert / query / getByIds / delete；`VectorRecord` 属 libs 层）+ 工厂 + 内存 Fake 契约测试 + `@lancedb/lancedb` 首个 `tests/integration/` roundtrip（临时目录）。
- 之后：切片 10 Reranker（B5 + B7.7 LLM reranker + B7.8 cross-encoder）、切片 11 Evaluator（B6 + CustomEvaluator hit_rate/MRR）、切片 12 收口（课 2 → ✅）。
