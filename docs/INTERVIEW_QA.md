# 面试题库（基于本仓库的 TS 实现）

> 每节课结束时追加 3~5 题。**答案必须落到自己写过的代码 / 踩过的坑上**，不要背通用话术。

## 格式

### 课 N · 主题

**Q1：问题**

- 一句话答案：
- 结合代码：`src/...` 里怎么体现
- 追问 / 陷阱：

---

## 课 0 · 工程骨架 + Settings（配置加载与校验）

**Q1：为什么要在启动时加载并校验配置（fail-fast），而不是用到时再读？**

- 一句话答案：配置错误是「部署期错误」，暴露越早修复成本越低；RAG 链路里 `llm.provider` / `embedding.provider` 决定后续工厂路由，错在这里会变成难懂的运行时异常。
- 结合代码：`src/core/settings.ts` 的 `loadSettings()` → `validateSettings()`（zod `safeParse`，失败抛 `SettingsError`，`issues` 里带字段路径）；`src/main.ts` 捕获后返回退出码 1。
- 追问 / 陷阱：密钥只能运行期拿怎么办？→ 把「结构性校验」（缺不缺、类型对不对）和「凭据有效性」（key 能不能用）分开：前者 fail-fast，后者在首次调用时校验并给出可读错误。

**Q2：TS 里为什么用 zod，而不是只写一个 `interface Settings`？**

- 一句话答案：`interface` 在编译后消失，运行时零校验；zod schema 同时产出**运行时校验**和**静态类型**，是单一事实来源。
- 结合代码：`export const SettingsSchema = z.object({...})` → `export type Settings = z.infer<typeof SettingsSchema>`（改 schema 类型自动跟着变）。
- 追问 / 陷阱：性能？→ 只在启动时 parse 一次；热路径不要反复 parse；必要时 parse 后 `Object.freeze`。

**Q3：哪些字段该 required，哪些该给 default？**

- 一句话答案：**「选择」必填，「调参」可默认**。`llm.provider` / `model` / `vector_store.backend` / `persist_directory` 必填；`rrf_k=60`、`chunk_size=1000`、`top_k` 给默认值。
- 结合代码：`SettingsSchema` 中 provider/backend 无 `.default()`，`retrieval.*`、`ingestion.*` 有。
- 追问 / 陷阱：为什么不能给 provider 一个默认值？→ 等于替使用者做决定，配置写错时会被"静默兜底"掩盖，还可能意外产生线上调用费用。

**Q4：为什么日志必须写 stderr，stdout 不能打日志？**

- 一句话答案：MCP 的 stdio 传输用 **stdout 传 JSON-RPC 消息**，混入日志会让客户端解析到非法 JSON，协议直接坏掉。
- 结合代码：`src/observability/logger.ts` 里用 `process.stderr.write(...)`，输出 JSON Lines。
- 追问 / 陷阱：那启动 banner 呢？→ 课 1 会从 stdout 挪到 stderr（代码里已留 TODO）。

**Q5：路径别名 `@/` 为什么要配两处？**

- 一句话答案：`tsconfig.json` 的 `paths` 管**类型检查/编译器**，`vitest.config.ts` 的 `resolve.alias` 管**测试运行器**；两处不一致就会出现「`tsc` 通过但跑测试找不到模块」。
- 结合代码：`tsconfig.json` → `"@/*": ["./src/*"]`；`vitest.config.ts` → `alias: { '@': ... }`。

---

## 课 1 · MCP 最小 Server（JSON-RPC over stdio / 工具注册 / 错误码）

**Q1：MCP 是什么？它和 OpenAI Function Calling 的区别？**

- 一句话答案：Function Calling 是**模型侧**的约定（「我想调哪个工具、参数是什么」是你的模型输出的结构）；MCP 是**工具侧**的协议（「有哪些工具、参数长什么样、怎么调」是 Server 对外自描述的），两者是上下游：模型输出 tool call → Host 再通过 MCP 去调外部 Server。
- 结合代码：`src/mcp_server/tools/index.ts` 注册 3 个工具；`tools/list` 返回 `name/description/inputSchema`（Client 拿这份 schema 去喂给模型当 function schema），`tools/call` 才是真正执行。
- 追问 / 陷阱：MCP 不止 tools —— 还有 `resources` / `prompts`，传输也不止 stdio（还有 Streamable HTTP）；本项目只做 **stdio + tools**，要主动说清范围。

**Q2：为什么 stdio 传输要求 stdout 只能有 JSON-RPC？你代码里怎么保证？**

- 一句话答案：stdout 就是**协议帧**，混进一行 banner 等于往报文里插垃圾，Client 的 `JSON.parse` 直接失败、会话断掉。
- 结合代码：`src/main.ts` 的 banner 用 `console.error`（课 0 是 `console.log`）；`src/observability/logger.ts` 全程 `process.stderr.write`；`src/mcp_server/server.ts` 的 `StdioServerTransport` 独占 stdout。`tests/e2e/mcp-client.test.ts` 里有一段「裸 JSON-RPC」用例：起子进程逐行 `JSON.parse(stdout)`，任一行不是 JSON-RPC 就红。
- 追问 / 陷阱：第三方库/依赖里偷偷 `console.log` 也会污染 → 症状是「手工能跑、连 Client 就断」，排查办法就是跑那条裸 JSON-RPC 测试。

**Q3：`tools/list` 为什么返回 JSON Schema 而不是直接给 zod schema？「单一事实来源」在哪？**

- 一句话答案：MCP 是跨语言协议，**输入 schema 必须是公开标准**（JSON Schema），任何语言的 Client 都能解析；zod 只是 TS 的实现细节。
- 结合代码：`src/mcp_server/protocol_handler.ts` 的 `toInputJsonSchema()` 用 `z.toJSONSchema(schema)` 生成 `{ type:'object', properties, required }`；同一份 zod schema 又在 `callTool()` 里 `safeParse` 做运行时校验 —— 校验规则与对外文档**不会漂移**。
- 追问 / 陷阱：zod 生成的 JSON Schema 默认带 `$schema` 键（我们剥掉了），`z.number().int()` 还会带很大的 safe-integer 上下界（不影响使用，但要知道那是 zod 加的）。

**Q4：`tools/call` 的错误怎么分？什么时候用 `isError: true`，什么时候用 JSON-RPC error？**

- 一句话答案：**协议级**问题（未知工具、参数不合规范、服务内部崩）→ JSON-RPC `error`（-32602 / -32603），Client 侧表现为 reject；**业务级**失败（检索为空、查不到文档、外部 API 报错）→ 正常 result 里 `isError: true`，因为只有它才是 LLM 能读到、能自我修正的错误。
- 结合代码：`protocol_handler.ts` 的 `callTool()`：未知工具 / zod 校验失败 → `ProtocolError(-32602)`；handler 抛非协议异常 → `ProtocolError(-32603)`；`server.ts` 把 `ProtocolError` 转成 SDK 的 `McpError(code, message)`。测试 `tests/unit/protocol-handler.test.ts` 断言错误码，并断言「内部异常的消息里不含堆栈/路径，真实原因进 stderr 日志」。
- 追问 / 陷阱：内部异常**不要**把 `error.stack` 返回给 Client（泄漏文件路径/内部结构），但服务端日志必须留全（`logger.error('tool execution failed', { tool, reason, stack })`），否则线上没法排查。

**Q5：`initialize` 握手具体协商了什么？Client 拿到 capabilities 后能做什么？**

- 一句话答案：交换协议版本 + 声明各自能力（server：tools / resources / prompts；client：roots / sampling / experimental），之后双方只调用对方声明过的能力。
- 结合代码：`ProtocolHandler.serverInfo` 与 `get capabilities()`（返回 `{ tools: {} }`）传给 `new Server(handler.serverInfo, { capabilities: handler.capabilities })` —— `initialize` 的应答由 SDK 发出，我们只声明「我有哪些能力」。e2e 里用 `client.getServerCapabilities()?.tools` 断言。
- 追问 / 陷阱：没声明就调是违规的；SDK 对 server→client 方向（如 sampling）会 `assertCapabilityForMethod` 直接报错。

---

## 课 2 · Libs 可插拔层 ✅

> 已落地：`ProviderRegistry` 骨架 + LLM（4 provider）+ Embedding（3 provider）+ Splitter（recursive）+ **VectorStore（lancedb）+ Reranker（none / llm / cross_encoder）+ Evaluator（custom_metrics）** —— B1~B7 全完成。

**Q1（案例题）：AI / 文档说「LangChain 内置的 `\n#{1,6} ` 已处理一到六级标题，代码块保护也已经内置」——你怎么判断它对不对？**

- 一句话答案：**不背结论，看安装版本里的源码 + 用最小脚本跑一遍**。实测这两条对我们装的 **JS 版** `@langchain/textsplitters@1.0.2` 都不成立 —— 那是 **Python 版** LangChain 的实现。
- 结合代码：`src/libs/splitter/recursive_splitter.ts:22-26` 的 `MARKDOWN_SEPARATORS`（自己前置 `'\n# '`）、`recursive_splitter.ts:28-46` 的「代码块保护」占位符逻辑。
- 证据 1（分隔符表长什么样）：`RecursiveCharacterTextSplitter.getSeparatorsForLanguage('markdown')` 实际返回
  `["\n## ", "\n### ", "\n#### ", "\n##### ", "\n###### ", "```\n\n", "\n\n***\n\n", "\n\n---\n\n", "\n\n___\n\n", "\n\n", "\n", " ", ""]`
  → **没有 `"\n# "`**，也没有正则形式 `"\n#{1,6} "`（源码 `dist/text_splitter.js:387-400`）。
- 证据 2（为什么 JS 用不了正则分隔符）：`splitOnSeparator()` 在 `keepSeparator: true` 时把分隔符**转义成字面量**再拼正则（`dist/text_splitter.js:27-33`），所以 Python 那套 `"\n#{1,6} "` 正则在 JS 里根本不生效。
- 证据 3（反例实验，证明 `'\n# '` 不是冗余）：构造「标题前正文刚好把一块填满」的 Markdown（chunk_size=120, overlap=0）：
  - 只用内置分隔符 → chunk #0 的**结尾**是 `…\n# 一级标题乙`，chunk #1 成了没有标题的纯正文 ❌
  - 前置 `'\n# '` → chunk #1 的**开头**是 `# 一级标题乙\n…` ✅
- 证据 4（代码块保护必须自己做）：只用内置 markdown 分隔符切「代码块比 chunk_size 长」的文档 → 切出 4 块，其中 2 块的围栏（三反引号）次数是 **1**（单边围栏 = 代码块被拦腰切开）。内置的 `"```\n\n"` 只是个普通分隔符，**没有任何"围栏内不许切"的逻辑**。（Python 版同样不保护：它的 `"```\n"` 只是让围栏行成为边界，超长代码块仍会被 `"\n\n"` / `"\n"` 继续切。）
- 追问 / 陷阱：
  - **Python 与 JS 的 LangChain 不是一套实现**：Python 用 `re.split`（分隔符可为正则），JS 转义成字面量。看文档 / 博客 / 问 AI 时必须说清**语言 + 版本**，否则结论会错位。
  - 最快验证路径：去 `node_modules` 里 grep 出真实的分隔符表，或直接 `console.log(getSeparatorsForLanguage('markdown'))`，成本 30 秒。
  - 「它说不会切代码块」→ 造一个**比 chunk_size 更长**的围栏块跑一次，数每块里三反引号出现次数的**奇偶**：奇数次 = 被切开了。
  - 面试表达要点：不是「AI 说错了」这种情绪判断，而是**给出可复现的证据**（打印分隔符表 + 反例实验 + 源码行号）——这才是工程判断力。

**Q2：代码块保护为什么用「占位符」而不是「切完再合并修复」？**

- 一句话答案：切之前把每个围栏块替换成**不含任何分隔符**的占位符（`\u0000CODEBLOCK0\u0000`），递归切分就切不到它；切完按序号还原。比「切完检测围栏奇数再往后合并」简单，也不会因拼接引入额外字符。
- 结合代码：`recursive_splitter.ts:28-46` —— `FENCED_BLOCK_RE = /```[\s\S]*?```/g` 抓整块 → `protectCodeBlocks()` 替换 → `splitText()` 切完 → `restoreCodeBlocks()` 还原。
- 代价（必须主动说清）：含代码块的 chunk 会**超过 chunk_size** —— 这是 `BaseSplitter` 契约第 3 条的显式例外（"单个不可再分片段本身超长"）。测试 `tests/unit/recursive-splitter-library.test.ts` 里专门断言 `codeChunk.length > 120`，防止以后有人把它当 bug "修掉"。
- 追问 / 陷阱：占位符本身比 chunk_size 还长时，会被字符级切分切断 → 还原失败、chunk 里残留 `\u0000`；所以另有一条用例断言「chunk 里不残留 `\u0000`」。

**Q3：怎么做到「改一行配置就换 LLM / Embedding / 切分策略」？注册表为什么要做成可注入的？**

- 一句话答案：**抽象基类 + 配置驱动工厂 + 注册表（名字 → 创建函数）**；工厂第二个参数允许注入注册表，测试用 Fake 表、生产用默认表，互不污染。
- 结合代码：`src/libs/provider_registry.ts`（`register / create / has / names`，未注册就抛 `UnsupportedProviderError` 并列出已支持项）；`llm_factory.ts` 的 `defaultLLMRegistry.register('deepseek'|'openai'|'azure'|'ollama', …)`；`createLLM(cfg, registry = defaultLLMRegistry)`。
- 为什么不静默兜底：默认表为空时 `createLLM(任何名字)` 直接报错（有测试钉住「空表不兜底」「部分注册也不兜底」）。**只有显式配置**（如 `rerank.backend: none`）才算合法回退。
- 追问 / 陷阱：为什么不写成 `class LLMFactory { static create() }` 或模块级单例？→ vitest 同进程共享模块状态，一个测试 `register('fake')` 会污染其它测试；函数 + 可注入注册表天然隔离（测试断言 `defaultLLMRegistry.has('fake') === false`）。

**Q4：为什么抽象用 `abstract class` 而不是纯 `interface`？举你自己代码里的实际收益。**

- 一句话答案：abstract class 能装**共享实现**和**基类统一校验**，interface 只能定形状；TS 是结构化类型，Fake 类只要形状对就兼容，两边的好处都拿到。
- 结合代码（两处实打实的收益）：
  1. `src/libs/embedding/base_embedding.ts` 的 `embedOne()` —— 把「单条包成长度 1 的批量再取第 0 个」只写一次，并且对「违反契约返回空结果」的实现给出带 provider 名的可读错误。
  2. `src/libs/splitter/base_splitter.ts` 的构造器 —— 统一校验 `chunk_size > 0` 且 `0 ≤ chunk_overlap < chunk_size`（overlap ≥ size 会让切分原地打转），三个策略都不用重写。
- 追问 / 陷阱：抽象类不能被 `new`（仓库里用 `// @ts-expect-error new BaseLLM()` 这类用例让 **tsc 而非注释**守契约）；`noImplicitOverride` 打开后覆写父类方法必须写 `override`（`EmptyResultEmbedding`）。

**Q5：provider 代码要打 HTTP，你怎么测才既不打网络又能证明「请求形状对」？为什么不用 `vi.mock('openai')`？**

- 一句话答案：SDK 与我们的 provider 都支持**注入 `fetch`**（`new OpenAI({ fetch })` 是官方选项），测试里换成一个「记录请求 + 回放响应」的桩；这样 **SDK 的请求组装逻辑仍然真实执行**，只把网络那一层换掉。
- 结合代码：`tests/fixtures/stub_fetch.ts` 的 `stubFetch(status, payload)` 返回 `{ fetch, requests }`，`requests[0]` 里有 `url / method / headers / body`；用例断言 `Authorization: Bearer`、`api-key` 头、`/deployments/{部署名}`、`max_tokens` 透传、`options.num_predict` 映射等。
- 为什么不用 `vi.mock('openai')`：那会把「SDK 怎么拼 URL/body」也跳过，测的就只剩 mock 对 mock；也不用 nock/msw —— 零依赖即可覆盖，且 Node 18+ 自带 `Response` / `Headers` / `AbortSignal.timeout`。
- 追问 / 陷阱：超时怎么测？给一个「只在 abort 时才 reject」的 `fetch` 桩 + `timeout_ms: 10`，断言错误消息含「超时」和 `10ms`。脱敏怎么测？故意让服务端在 401 消息里回显 api_key，断言最终 `ProviderCallError.message` **不含** key。

**Q6：VectorStore 的契约怎么定？为什么用「共享契约函数 + 两套实现」？**

- 一句话答案：先把**后端无关**的部分抽成契约（5 个方法 + 6 条契约），再把契约写成一个函数，让内存 Fake 和真数据库跑**同一份** —— 只要它全绿，就说明换后端没破坏语义。
- 结合代码：`src/libs/vector_store/base_vector_store.ts` —— `VectorRecord{id,vector,text,metadata}`、`VectorHit{distance,score}`、`upsert / query / getByIds / deleteByIds / count`，外加基类共享的 `validateRecords()`（空 id / 空向量 / 同批维度不一致）与 `scoreOf()`（`distance → score` 唯一换算口）。契约函数是 `tests/fixtures/vector_store.ts` 的 `runVectorStoreContract`（6 条），`tests/unit/vector-store-contract.test.ts` 跑内存 Fake、`tests/integration/lancedb-store.test.ts` 跑**真 LanceDB**。
- 为什么对外是 `distance + score` 两个字段：后端只能给距离（LanceDB 的 `_distance`、Chroma 的 distance），`score = 1 - distance` 只在基类换算一次；上层永远按 `score` 排序，不关心后端用什么度量。
- 追问 / 陷阱：`count()` 也必须进契约 —— 否则「幂等 upsert」拿什么断言？（同一 id 再写，`count()` 不能涨）。`getByIds` 也得有，「缺的 id 跳过不报错」是课 4 稀疏检索要用的语义。

**Q7：接 LanceDB 时实测踩到哪些坑？（最能体现「先验证再采信」的一题）**

- ① **维度不一致是静默写脏数据**：往 3 维表写 2 维向量**不报错**，读回来是 `[1, 0, null]`（缺的维度 pad null），要等查询维度对不上才炸 → 我们自己从 `table.schema()` 解析 `FixedSizeList[3]<Float32>` 记住维度，写前 `assertDimension`；有测试断言「抛错 + `count()` 不变（没写脏数据）」。
- ② `toArray()` 返回的 `vector` 列是 **Arrow 的 `Vector` 对象**，不是原生数组 → `z.array(z.number())` 报 `expected array, received Vector`，改成 `z.union([z.array(...), z.custom<Iterable<number>>(...)]).transform(Array.from)`。
- ③ **`interface` 没有隐式索引签名**：LanceDB 的 `createTable(name, rows)` 要 `Record<string, unknown>[]`，`interface LanceRow` 报 TS2345/TS2769，改 `type LanceRow = {...}` 立刻过。
- ④ **概念映射**：LanceDB 没有 collection → `collection_name` 直接当**表名**；没有 upsert 语句 → `mergeInsert('id').whenMatchedUpdateAll().whenNotMatchedInsertAll()`；metadata 不定结构 → 存 **JSON 字符串列** `metadata_json`（代价：不能直接 `where` 过滤，课 4 D5 再处理）；懒建表（没数据推不出 schema）。
- 追问 / 陷阱：为什么不用「先 delete 再 add」做 upsert？多一次写、中间态可见；`mergeInsert` 一次原子操作（返回 `{numInsertedRows, numUpdatedRows, version}`）。另一个坑：`connect()` 会**自动创建目录**，所以集成测试必须用 `os.tmpdir()` 的临时目录，不能指仓库 `data/`。

**Q8：Reranker 三种后端分别怎么算分？LLM 输出不可信怎么处理？解析失败为什么「抛错」而不是「回退」？**

- **三态 + 归一化到 [0,1]**：`none` 保序并透传上游 `score`（缺省 0，不伪造）；`cross_encoder` 逐对 `[query, chunk]` 打出原始 logit → `sigmoid`；`llm` 一次 chat 给所有候选打 0–10 → `/10`（越界 `clamp01`）。输出按 `score` 降序、`rank` 从 1 连续（`BaseReranker.toRanked` 是全项目唯一的排序口径，JS `sort` 稳定 → 同分保持输入相对顺序）。
- **LLM 输出的容错**：剥 ```` ```json ```` 围栏（`extractJsonBody`）→ zod 校验 `{"ranking":[{"id","score"}]}`（**也接受裸数组**）→ 幻觉 id 忽略 / 重复 id 取第一次 / 模型漏掉的补 0 分排最后（**不丢候选**）/ 分数越界 clamp / **一个有效 id 都没有 → 抛 `LibsError`**。
- **为什么抛错不回退**：回退到 `none` 是**业务决策**（还要在 trace 里标 `fallback=true`），属课 4 的 `CoreReranker`（DEV_SPEC D6）；libs 层悄悄回退 = 「精排其实没生效」被掩盖。
- 追问 / 陷阱：**cross-encoder 不能用 `pipeline('text-classification')`** —— 读源码 `src/pipelines/text-classification.js` 发现它只把 `texts` 交给 tokenizer，**没有 `text_pair` 位**；成对打分必须 `AutoTokenizer(texts, { text_pair })` + `AutoModelForSequenceClassification`。模型名也要 ONNX 仓库（`Xenova/ms-marco-MiniLM-L-6-v2`），Python 那套 `cross-encoder/...` 在 JS 侧不适用；默认 `dtype: 'q8'`（23MB）比库默认 fp32（90MB）小得多。

**Q9：Evaluator 的 hit_rate / MRR 怎么算？为什么不评「答案质量」？为什么是批量签名？**

- **算法**（纯计算、无 LLM）：`hit_rate`（Hit@K）= 截断到 Top-K 的 `retrievedIds` 里**有任一** ∈ `expectedIds` 记 1，否则 0，再对所有 case 平均；`mrr` = 第一个命中的排名 `r` → `1/r`，没命中 0，再平均。例：3 条 case 排名分别 1 / 3 / 未命中 → `hit_rate = 2/3≈0.667`、`MRR = (1 + 1/3 + 0)/3≈0.444`（DEV_SPEC §4.3 L1216 的达标线是 Hit@K ≥ 0.9、MRR ≥ 0.8）。
- **为什么不评答案质量**：`faithfulness` / `answer_relevancy` 要 **LLM-as-judge**，属课 6 的 H1（RagasEvaluator）；现在配置里写 `faithfulness` 会被构造期 `LibsError` 拦住并提示（**不静默跳过** —— 否则你以为评了）。
- **为什么批量签名**：hit_rate / MRR 本质是**集合平均**，聚合必须在 libs 层（否则课 6 的 EvalRunner 要把指标算法重写一遍）；DEV_SPEC §3.3.4 L578 的单条签名等价于 `evaluate([oneCase])`。
- 追问 / 陷阱：`retrievedIds: []` 是**合法**输入（系统一条都没召回 → 评 0 分，不报错），但 `expectedIds` 为空必须抛错（没 ground truth 算不了命中）；`evaluation.backends` 是**数组**，所以工厂 `createEvaluators()` 返回**数组**，任一未注册整体失败（不部分成功）；真正的「并行执行 + 汇总」是课 6 的 CompositeEvaluator（H2）。
- 结合代码：`src/libs/evaluator/{base_evaluator,custom_evaluator,evaluator_factory}.ts`、`tests/fixtures/evaluator.ts` 的 `runEvaluatorContract`（6 条契约）。

---

## 课 3 · Ingestion 管线（C1~C15）✅

> 一句话链路：`integrity（SHA256 幂等）→ load（unpdf / 文本）→ split（chunker）→ transform（去噪 → 元数据 → 图片描述）→ encode（dense + sparse 分批）→ store（向量库 / BM25 / 图片登记）→ markSuccess`，入口 `pnpm ingest --collection docs --path docs/`。

**Q1：重复摄取怎么做到「不花第二次钱」？幂等键为什么是 `(file_hash, collection)`？跳过必须放在哪一步？**

- 一句话答案：**SHA256 当文件身份证**，`(file_hash, collection)` 当主键；算完指纹就判断能不能 skip，**必须在编码之前**（embedding 按 token 计费）。
- 结合代码：`src/libs/loader/file_integrity.ts` 的 `ingestion_history` 表 `PRIMARY KEY (file_hash, collection)` + `shouldSkip()`（**只在 `status === 'success'` 时为真**）+ `markSuccess/markFailed`；`src/ingestion/pipeline.ts` 的 `ingest()` 第一步就是算 hash + skip，`skipped` 时 `chunk_count` **从历史里读**（不是 0）。
- 为什么主键要带 collection：spec 原文只写 hash，但那样「同一份文件进两个集合」时第二个集合会被误判成已处理 —— 集合是检索边界，必须进主键。
- 追问 / 陷阱：失败绝不能记成 success（否则这份文件被永久拉黑）；实测断言 `embedding.calls.length` 在第二次运行后**一个都没涨**。

**Q2：chunk id 怎么生成？为什么它既是幂等 upsert 的主键，又是「文档变了会留孤儿」的根源？metadata 为什么还要压平？**

- 一句话答案：id = `{doc_id}_{index:04d}_{sha256(text)[:8]}`（同内容同 id 才能幂等覆盖）；也正因为**含内容哈希**，正文一改 id 就变 → 旧块成为孤儿。
- 结合代码：`src/ingestion/chunking/document_chunker.ts` 的 `generateChunkId()`；`src/ingestion/storage/vector_upserter.ts` 直接复用 `chunk.id`（spec 原稿还要再 hash 一次，AGENTS.md ADR 决定不复用马甲）；`pipeline.ts` **v1 不做孤儿清理**（清理要「按 source_path 反查旧 id」，而 `BaseVectorStore` 只有按 id 查；`removeByChunkIds` / `deleteByDocHash` 钩子已备好）。
- metadata 压平：VectorStore 的 metadata 只吃标量（课 2 契约），而 `Chunk.metadata` 是任意 JSON（`images` 是数组）→ 规则：标量同名保留 / 非标量转 `{key}_json` / `undefined` 跳过；**先全部转换再写**（不留「半成功」的库）。
- 追问 / 陷阱：**幂等 ≠ 去重**（同 id 是覆盖，不同 id 是新增）；`{key}_json` 的代价是课 4 想按 metadata 过滤得自己 `JSON.parse`。

**Q3：图片是怎么进 RAG 链路的？为什么用「占位符 + metadata」两张皮，而不是把图片塞进文本？**

- 一句话答案：文本里插 `[IMAGE: id]` 占位符（让检索结果**看得见**这里有图），metadata 里记图片的落盘路径与原文位置（让程序**找得到**这张图）；图片二进制进不了 embedding 输入。
- 结合代码：占位符与正则在 `src/core/types.ts`（`IMAGE_PLACEHOLDER_RE` / `extractImageIds` / `stripImagePlaceholders`，四处共用一份）；`src/libs/loader/pdf_loader.ts` 把占位符追加在该页文本末尾并记**真实** `text_offset/length`，图片字节写到 `images_dir/{collection}/{id}.png`，抽取失败只 warn（不阻塞文本解析）；`document_chunker.ts` 的 `inheritMetadata()` **按占位符分发**本块真正引用的 `images`（绝不整体继承，否则 C7 分不清图在哪一段）；`image_captioner.ts` 按 path 读图 → Vision → 写回 chunk；`image_storage.ts` **只登记** `image_id → path/collection/doc_hash/page_num`（字节早由 loader 写好了）。
- 追问 / 陷阱：`image_captioning.enabled: false` 时**不读 prompt、不需要 vision 客户端**（默认路径零成本）；Sparse 编码的分词默认会**剥掉占位符**（否则 `IMAGE` 变成高频噪声词）；`collection` 名要先过 `assertCollectionName`（它会被拼进文件路径）。

**Q4：BM25 索引里到底存什么？为什么 `SparseEncoder` 只能给 tf + doc_length？IDF 为什么会出现负数？**

- 一句话答案：编码期一次只看一块 chunk，而 **N / df / avgdl 是语料级量**；所以 C9 只产 `{terms: tf, doc_length}`（且**不做归一化**，否则 BM25 的长度归一化就坏了），C11 拿到整批编码后重算一切。
- 结合代码：`src/ingestion/embedding/sparse_encoder.ts`；`src/ingestion/storage/bm25_indexer.ts` —— 落盘 `{bm25_dir}/{collection}.json`，`terms[term] = {idf, df, postings:[{chunk_id, tf, doc_length}]}`，`bm25Idf(N,df) = ln((N-df+0.5)/(df+0.5))`；`upsert` = 先按 `chunk_id` 摘旧 postings → 再加新 → **整体重算**（不维护增量计数器）；`load` 缺失返回 null、坏 JSON / 结构不对抛 `LibsError`。
- 追问 / 陷阱（两个都很能打）：
  1. **`df > N/2` 时 IDF 为负**（3 篇文档里出现 2 次就是负的）—— spec 原式的已知现象，测试把确切数值与「负值」都钉住；课 4 打分若需恒正再换 Lucene 版 `ln(1+…)`（改的是打分，不是索引格式）。
  2. **实测 zod 4.6.7 的 `z.record` 会把 `{"__proto__": 1}` 的键静默丢掉**（内部赋值触发原型 setter），而代码文档里真会有这个词 → 校验 `terms` 时绕开 `z.record`，用 `Object.entries` 读 + `Object.fromEntries` 重建（`fromEntries` 走 `CreateDataProperty`，能保留自有 `__proto__`）。

**Q5：摄取中途失败怎么定位？为什么异常要带 `stage`？为什么 `markSuccess` 必须放在最后？**

- 一句话答案：每个阶段包一层模板方法，失败就「日志 + trace 留痕 + `markFailed` + 抛 `IngestionError{stage}`」；**只有全部成功才记 success** —— 因为 `shouldSkip` 只在 success 时为真，记早了会让「失败」变成「以后永远跳过」。
- 结合代码：`src/ingestion/pipeline.ts` 的 `stage()`（五件套）；`IngestionError` 带 `stage: 'load'|'split'|'transform'|'encode'|'store'`；`scripts/ingest.ts` 把 stage 打在错误行上「失败（阶段 load）：…」；`trace` 里还有 `ingestion.failed`（含 stage 与 error）。
- 追问 / 陷阱：测试分别构造 `load`（loader 抛错）与 `encode`（embedding 503）两种失败，断言 `stage` 不同、且第二次运行**不会被跳过**（会重试）；`markFailed` 会把 `chunk_count` 清成 null（别留旧数字误导人）。

**Q6：CLI 怎么做到「命令行能真跑」又「测试不联网、不花钱」？退出码怎么设计？**

- 一句话答案：把逻辑放在**返回退出码的函数**里（`runIngestCli(argv, deps)`），只在模块底部判断「是不是被直接执行」；e2e 走同一份代码，只注入 `FakeEmbedding` + `InMemoryVectorStore`。
- 结合代码：`scripts/ingest.ts`（`parseIngestArgs` / `collectFiles` / `runIngestCli`；底部 `import.meta.url === pathToFileURL(resolve(process.argv[1])).href` 才 `process.exitCode = await …`）；`tests/e2e/data-ingestion.test.ts` 注入 `createPipeline`，另有一条**真子进程** `node --import tsx scripts/ingest.ts --help` 用例证明入口本身能被拉起。
- 退出码语义：`0` 全成功 / `1` 有文件失败（**继续**跑其余文件）/ `2` 参数或配置错；目录展开**过滤**未知扩展名（`.DS_Store` 不该刷屏），显式传的文件**不过滤**（要给出「已支持：.markdown, .md, .pdf, .txt」的明确错误）。
- 追问 / 陷阱：`--force` 跳过幂等检查、`--settings` 换配置文件（e2e 用它把所有路径指到 `os.tmpdir()`，不写仓库 `data/`）；stdout 打 JSON Lines 摘要（`| jq` 友好），计数与失败原因走 stderr。

---

## 课 4 · 检索链路（BM25 / RRF / Rerank）✅

> 已落地：D1 预处理 → D2 稠密 / D3 稀疏（Lucene 恒正 IDF + k1/b）→ D4 RRF → D5 并行编排（单路降级 + metadata 后置过滤）→ D6 精排（fallback）→ D7 `pnpm query`。**54 files / 710 tests passed**。

**Q1：既然有了向量检索，为什么还要 BM25？两路结果怎么合？**

- 一句话答案：**语义 vs 词面互补**；两路分数**量纲不可比**（cosine ∈ [0,1]，BM25 无上界），所以用 **RRF 只看排名**：`score(d) = Σ 1/(k + rank_i(d))`。
- 结合代码：`src/core/query_engine/dense_retriever.ts`、`sparse_retriever.ts`、`fusion.ts`（`rrfFuse`，`k` 来自 `settings.retrieval.rrf_k` 默认 60）；两路输出必须同形状 → `RetrievalResult{chunk_id, score, text, metadata}`（`src/core/types.ts`）。
- 追问 / 陷阱：
  1. 为什么不加权求和原始分数？权重只能拍脑袋（BM25 12.1 vs 3.4 的差距含义与 cosine 0.90 vs 0.89 完全不同）；有测试钉住「改原始分数不改排序」。
  2. 确定性：同分按 `chunk_id` 升序（用 `<`/`>` 码位比较，不用随语言变的 `localeCompare`）；同一路重复 id 只按最好名次计一次。
  3. 真机数据：query 312ms，其中 `dense.embed` 290ms，本地 BM25（读索引 + 打分 + 取正文）合计 ~28ms。

**Q2：BM25 的 `k1` 和 `b` 各管什么？为什么它们进配置而不是常量？**

- 一句话答案：`k1` = 词频**饱和**速度（1.2~2.0），`b` = 长度归一强度（0~1，0.75）；调参是评估（课 6）的日常动作，写死常量等于「调参 = 发版」。
- 结合代码：`src/core/query_engine/bm25_scorer.ts`（`bm25Score({tf, docLength, df, docCount, avgDocLength, k1, b})`，只收数字）；配置 `settings.retrieval.k1/b`（`tests/unit/retrieval-settings.test.ts`）。
- 手算验证（测试钉死）：`tf=1, dl=avgdl` → 分数恰等于 idf；`tf 1→2` 比值 **1.375** = `2*2.2/(2+1.2)`（严格小于 2 → 饱和）；`dl=20, avgdl=10` 比值 `2.2/3.1 ≈ 0.71`；`b=0` 时长短 chunk 同分。
- 陷阱：`tf=0 / df=0 / 空语料 / avgdl=0` 必须返回 0 而不是 `NaN`（`NaN` 混进排序会让顺序随机，是最难查的「偶发」bug）。

**Q3：DEV_SPEC 的 IDF 公式会算出负数，你怎么处理？为什么改在打分侧？**

- 一句话答案：换 **Lucene 恒正版** `ln(1 + (N−df+0.5)/(df+0.5))`，且**只改打分公式、不动索引格式**。
- 为什么要改：spec 原式 `ln((N−df+0.5)/(df+0.5))` 在 `df > N/2` 时为负（3 个 chunk 里出现 2 次就是负的）→ 含这个词的 chunk 反而被扣分、排序反常；小语料里几乎必然发生。
- 为什么改打分侧：索引格式是课 3 的契约（`tests/unit/bm25-indexer.test.ts` 把原式的确切数值与负值都钉住了），改索引要重建全部索引文件；改打分只读索引里的 `df` + `stats.doc_count` 即可。代价：索引里的 `idf` 字段**弃用**（注释 + ADR 记录）。
- 追问：`SparseRetriever` 为什么还要 `vectorStore.getByIds`？倒排表**故意不存正文**（正文只有一份，在向量库里）；契约第 5 条「缺的 id 跳过不报错」正是为这里准备的；缺记录的 chunk 直接丢弃、不伪造空 text。

**Q4：Dense 或 Sparse 有一路挂了，用户还能拿到结果吗？怎么实现？**

- 一句话答案：能 —— 用 **`Promise.allSettled`** 而不是 `Promise.all`，把成功那一路的候选送去融合；**两路都失败才抛**（消息里带两侧错因）。
- 结合代码：`src/core/query_engine/hybrid_search.ts` 的 `recallBothPaths`（失败路 warn 日志 + 丢路 = 降级）；`tests/integration/hybrid-search.test.ts` 里用「只会抛错的替身」（只实现 `retrieve`，靠 TS 结构化类型塞进去）验证两种降级 + 双失败。
- 分层原则：**谁有备选方案，谁负责 catch** —— D2/D3 不吞异常，降级策略只在 D5。
- 追问 / 陷阱：
  1. 过滤**后置**（向量库/倒排表都没有 metadata 过滤能力），所以顺序必须是「融合 → 过滤 → 截断」（反了会在「滤掉第一名」时白给空结果，有测试钉住）；
  2. 过滤语义：多键 AND、数组值 IN、`undefined/null` 视为无约束、metadata 缺键 = 不匹配、比较严格相等（`3` 不匹配 `'3'`）；
  3. 没有 `collection` 就**跳过稀疏路**（不知道该读哪个 `{collection}.json`），只走语义路 + warn。

**Q5：Rerank 后端挂了或超时，怎么保证用户拿到结果、又不掩盖故障？**

- 一句话答案：**回退到融合顺序**，并显式返回 `{fallback: true, fallback_reason, backend}` + warn 日志 —— 不标记的话「线上后端挂了三天没人知道」。
- 结合代码：`src/core/query_engine/reranker.ts`（`CoreReranker.rerank` 返回 `RerankOutcome`；`withTimeout` 给 promise 加闸门）；`tests/unit/reranker-fallback.test.ts`（抛错 / 超时 / 返回未知 id / `backend=none` / 空候选五种路径）。
- 分工：`libs.reranker` **只排序不截断**（课 2 契约），`top_k` 截断归 `CoreReranker`（`settings.rerank.top_k`）。
- 追问 / 陷阱：
  1. 超时后底层请求**不会被取消**（没有 `signal` 参数），所以 `withTimeout` 里给迟到的 promise 挂 `catch`，避免 `unhandledRejection`；
  2. 后端返回**候选集之外的 id** → 当异常并回退（不同源的结果不可信），不猜、不丢、不补；
  3. 空候选 → 一次后端调用都不发（LLM 一分钱都不该花）；`D7` 的 `--no-rerank` 直接跳过精排，摘要里写 `rerank_backend: skipped`。

## 课 5 · MCP 工具收口（E3~E6）

**Q1：MCP 工具的 handler 为什么写成「纯函数 + 可注入 deps」？懒加载为什么缓存 promise 而不是结果？**

- 一句话答案：工具是**外壳**、检索/存储是**依赖**；注入才测得起（单测不联网不花钱），也让「谁读配置」只有一处。
- 结合代码：`src/mcp_server/tools/query_knowledge_hub.ts`（`QueryEngineLike` 结构化接口 + `createLazyEngineProvider`）、`tools/index.ts` 的 `registerBuiltinTools(handler, { settingsPath })`、`src/main.ts`（配置路径透传）、`src/core/lazy.ts`（`createLazyProvider<T>`）。
- 懒加载：引擎要连 LanceDB、要造 embedding（可能读 key），**不能**在 `tools/list` 时就干重活；缓存 **promise** → 并发的首个请求共享同一次构建（缓存结果 = 并发时会造两套客户端）；**失败也缓存** → 不会每个请求都重试一次慢初始化。
- 陷阱：`settingsPath` 必须一路透传，否则「服务器读 local 配置、工具读模板配置」→ e2e 用离线配置就会失效（所以 `main.ts` 把路径交给 `registerBuiltinTools`）。

**Q2：什么时候返回 JSON-RPC error，什么时候返回 `isError`？`not_found` 为什么不抛 -32603？**

- 一句话答案：**协议错误**（-32602 参数错 / -32603 内部失败）表示调用方式或服务出了问题；**`isError: true`** 留在正常结果里表示「工具跑通了，但没有这份数据」。
- 结合代码：`src/mcp_server/protocol_handler.ts`（`ProtocolError` + `JSON_RPC_ERROR_CODES`）；三个工具各自 catch 异常包成「检索失败：…」/「列举集合失败：…」/「获取文档摘要失败：…」（带 `cause`）；E5 的 `not_found` 走 `{ status: 'not_found', isError: true }`。
- 为什么不抛：抛成协议错误会让 Agent 以为服务坏了 → 重试同一个调用；`not_found` 是**答案**，模型该换个问法或换工具。
- 陷阱：`structuredContent` 也要带 `status: 'not_found'`，只靠 `isError` 的话程序读侧就没法判断原因。

**Q3：为什么一次返回「Markdown 正文 + structuredContent」两份？citation 编号怎么保证和正文对得上？**

- 一句话答案：`content` 给模型读（自然语言 + `[1] [2]`），`structuredContent` 给程序读（`answer/citations/query/status`）；两份**同源**（`ResponseBuilder` 一次算出来）。
- 结合代码：`src/mcp_server/response/citation_generator.ts`（编号 = citations 下标；来源 `source_path` → `title` → 「未知来源」三级兜底）、`response_builder.ts`（片段截断 400 字）；`tests/unit/response-builder.test.ts` 钉死「正文里的 [n] 与 citations 同号」「0 命中时不给假引用」。
- 追问：`page` 从哪来？chunk metadata（C3/C4 写的）；没有就不填，**不编页码**。
- 陷阱：citations 里带 `chunk_id`，Agent 会拿它去调 `get_document_summary` → E5 因此兼容 chunk_id。

**Q4：`list_collections` 为什么用摄取历史（sqlite）当「集合注册表」？`document_count` 为什么只数 `success`？**

- 一句话答案：历史表**同时**有集合名、文档数、最近更新时间；扫 `bm25_dir` 只能拿到名字，LanceDB 只有一张表（表名 = `collection_name`，不是集合维度）。
- 结合代码：`SQLiteIntegrityChecker.listCollectionStats()`（`GROUP BY collection`：`success` 计数 / `chunk_count` 求和 / `MAX(updated_at)`）、`src/mcp_server/tools/list_collections.ts`。
- 代价（写在文件头）：只删 sqlite 而留索引，集合会「隐身」；真出现再补「扫 `bm25_dir/*.json` 兜底」。
- 为什么只数 `success`：`failed` 是「试过但失败」，算进去会让人以为集合里真有那篇文档（`skipped` 也算成功）。

**Q5：E5 的 doc_id 怎么定？「文档摘要」为什么是拼出来的？为什么靠 BM25 枚举 chunk？**

- 一句话答案：**doc_id = `sha256(文件)[:16]`**（C3 loader 契约，也正是 chunk id 的前缀），表里存完整 64 位 → `substr(file_hash,1,16)` 反查；摘要没有「文档级」字段（C6 是**按 chunk** 生成的），v1 = 首块 summary + 合并 tags。
- 结合代码：`src/libs/loader/file_integrity.ts`（`listHistoryByDocId`）、`src/ingestion/storage/bm25_indexer.ts`（`listChunkIds`：倒排 postings 就是 chunk 名册）、`src/mcp_server/tools/get_document_summary.ts`（`normalizeDocId` / `summarizeDocument`）。
- 为什么用 BM25 而不是给向量库加接口：`BaseVectorStore` 契约只有「按 id 取 / 按向量查」，加「列 id」要同步 Fake + 契约测试 + LanceDB 实现；代价是**没进 BM25 的 chunk 看不见**（那时仍用历史信息返回，标题退回文件名）。
- 兼容：传 chunk_id 也认（抠 16 位十六进制前缀）——Agent 常把 citations 里的 chunk_id 当文档 id。
- 陷阱：向量库里的 tags 是 `tags_json` 字符串（C12 压平规则的代价）→ 要 `JSON.parse`，坏 JSON 就当没有 tags（不让整个工具挂）。

## 课 6 · 可观测性 Trace（spec 阶段 F1~F4）

**Q1：trace / log / metric 怎么分？RAG 为什么要「显式传 `TraceContext`」而不是全局单例？**

- 一句话答案：**log** 回答「这一刻发生了什么」（`logger` → stderr）；**metric** 回答「整体水位怎么样」（课 7 的 hit_rate / MRR）；**trace** 回答「**这一次请求**每一步慢在哪、错在哪」（`logs/traces.jsonl` + Chrome Performance 面板那种瀑布图）。
- 为什么显式传：全局单例在**并发**下会串（两个请求共用一个 `currentTrace`，A 的阶段记到 B 头上）；显式传参就是依赖注入那一套 —— 谁用谁传、测试可注入、无隐式状态。代价是签名多一个可选参数。
- 结合代码：`src/core/trace/trace_context.ts`（`recordStage` / `measure`）；`src/core/query_engine/hybrid_search.ts` 的 `timed()` 把可选 trace 收敛成一行；`src/observability/logger.ts`（JSON Lines → **stderr**，stdout 留给 MCP）。
- 追问 / 陷阱：
  1. **`trace?.measure(...)` 是 bug**：`trace` 为 `undefined` 时整个表达式短路，`run()` 根本不执行 —— 必须显式 `if (trace === undefined) return await run();`；
  2. 埋点写在业务里会不会污染代码？我们的做法是**只在编排层埋**（pipeline / HybridSearch / CoreReranker），叶子组件只管返回数据；`measure` 签名不变，20+ 个调用方一行没改；
  3. 为什么日志一律 stderr？MCP 的 stdio 传输用 stdout 传 JSON-RPC，混一行日志客户端就解析失败（课 1 的教训）。

**Q2：扁平 stages 为什么还要父子 span？实例级栈在并行下为什么会串味，`AsyncLocalStorage` 怎么解决？**

- 一句话答案：dense / sparse 是 **`Promise.allSettled` 并行**跑的，只有扁平的 `{stage, duration_ms}` 时你只能按完成顺序画成两条**首尾相接**的条 —— 看起来像串行，误导排障；所以要 `parent_span_id` + `started_ms`（相对起点偏移）才能画成**并排**的两条。
- 为什么不能用栈：**栈是单点**的。`dense` 压栈后 `await` 让出 → `sparse` 这时压栈，栈顶还是 dense 的 span ⇒ sparse 的父认错。ALS 把「当前活跃 span」挂到**异步上下文**上，`await` 之后各条流还能找回自己的父（OpenTelemetry JS 也是这么干）。
- 结合代码：`src/core/trace/trace_context.ts`（`spanStorage = new AsyncLocalStorage<ActiveSpan>()`；`measure` 里 `spanStorage.run({spanId, depth}, fn)`）；`tests/unit/trace-context.test.ts` 的「并发两条流各自嵌套 → 父不串」这条**换回数组栈就会先失败**。
- 追问 / 陷阱：
  1. `run()` 之外的 `getStore()` 是 `undefined` → 顶层 span 的 `parent_span_id` 为 `null`、`depth` 为 0；
  2. 嵌套里抛错上下文会不会泄漏？不会（`run` 的作用域跟着异步链走），有测试钉住「抛错后下一个顶层段仍是 depth 0」；
  3. 手工 `recordStage` 也认当前活跃 span（所以 `measure` 里的 `recordStage` 会自动成为子 span）。

**Q3：为什么落盘用 jsonl 而不是 sqlite / JSON 数组？代价是什么？**

- 一句话答案：jsonl **append-only**（进程半路挂掉最坏丢最后一行，前面读到的都是完整记录）、**人可读可 grep**（`tail -f logs/traces.jsonl | jq '.stages[]'`）、**零依赖**（课 8 Dashboard 按行读，不需要数据库服务）。
- 代价：**文件会一直长**（v1 不做轮转，写在 `docs/lessons/lesson-06.md` 第五节）；也没有查询能力，要按 `trace_type` 过滤只能全量扫。
- 结合代码：`src/observability/jsonl.ts`（`appendJsonl`：`mkdir -p` + `appendFile`，写失败**照原样抛**）；`src/core/trace/trace_collector.ts`（吞错 + warn 的职责在 collector，不在这层）。
- 追问 / 陷阱：
  1. JSON 数组为什么不行？要么整体重写（O(n) + 崩溃点可能写坏整个文件），要么半截非法；
  2. 内容里有换行会不会破坏「一行一记录」？`JSON.stringify` 会把 `\n` 转义，有测试钉住；
  3. `logs/` 已被 `.gitignore` 忽略；**单测的 trace 路径一律指到 tmpdir**，否则跑测试会往仓库写垃圾。

**Q4：可观测性组件为什么必须「旁路、失败不抛」？`trace_enabled: false` 为什么还保留 `trace_id`？**

- 一句话答案：trace 是**旁路**，不是主流程的一部分 —— 磁盘满 / 目录没权限 / collector 建不起来，都不该让用户的检索变成 `-32603`。所以 `collect()` 内部 catch 一切 → `logger.warn` → 返回 `false`；工具里 `collector` 建不起来就 `undefined`，`collect` 直接跳过。
- 为什么开关了还给 id：`trace_id` 与「有没有落盘」无关 —— 关掉落盘时仍能在响应里回一个 id，让用户报障时说「这次请求 id 是 xxx」，日志里（哪怕只有 stderr）也能对得上。
- 结合代码：`src/core/trace/trace_collector.ts`（`collect` 永不抛；`trace_enabled: false` → 返回 `false` 不写；`WeakSet` 保证同一条 trace 只写一次 —— pipeline 三条出口都调也不重复）；`src/mcp_server/tools/query_knowledge_hub.ts`（`collector = await getCollector().catch(() => undefined)`）；`tests/unit/trace-collector.test.ts`（sink 抛错 → 返回 false + warn）。
- 追问 / 陷阱：
  1. **失败时 trace 才最值钱**：pipeline 的 `stage()` 里先 `collectTrace` 再抛 `IngestionError`，CLI/工具也都在 catch 里 collect；
  2. `collect()` 会自己补 `finish()` —— 调用方漏了也不会落一条 `total_elapsed_ms: null` 的记录；
  3. 并发 `collect` 的代价：先占位再写（避免重复写），所以写失败的那条不重试（写在 lesson-06 已知上限）。

**Q5：怎么用 trace 定位「检索慢 30 秒」？**

- 一句话答案：先看 `summarize()`（按阶段聚合、按合计耗时降序）找到最慢那段，再顺着 `parent_span_id` / `started_ms` 看它是**自己慢**还是**在等谁** —— 例：课 4 真机数据里 `dense.embed` 285~295ms / 总 312ms（占 90%），结论是「慢在 embedding，不是 rerank」，于是优化方向是换本地模型 / 加缓存，而不是去调 `rrf_k`。
- 结合代码：`TraceContext.summarize()`（`{stage, count, total_ms, max_ms}`，合计相同按 stage 名定序保证确定性）；`pnpm query --verbose` 会额外打一行 `{"trace_summary": [...]}`；MCP 侧拿响应里的 `structuredContent.trace_id` 去 `logs/traces.jsonl` 里 `jq 'select(.trace_id=="…")'`。
- 追问 / 陷阱：
  1. **同名阶段多次出现要合计**（`encode` 按批会有 `dense_encoder` × N）—— 所以 `summarize` 有 `count` / `total_ms` / `max_ms`；
  2. `elapsedMs('不存在的段')` 返回 `undefined` 而不是 0（0 会被读成「有这段、耗时 0」）；
  3. 并行两路的耗时**不能相加**（`hybrid.recall` = max(dense, sparse) 而不是和），所以别拿子 span 之和去对总耗时。

## 课 7 · 评估体系（spec 阶段 H1~H5）

**Q1：hit_rate、MRR、NDCG@K 有什么区别？为什么不只留一个？**

- 一句话答案：**hit_rate = 能不能找到**（对排名完全不敏感）、**MRR = 第一个命中排第几**（只认第一个）、
  **NDCG = 整个排序好不好**（所有相关项的位置都算）。只留一个都会漏掉一类退化。
- 手算（测试钉住）：3 条样本相关 chunk 分别排第 1 / 第 3 / 没召回 → `hit_rate=0.667`、`mrr=0.444`、
  `ndcg=(1 + 1/log2(4) + 0)/3`。NDCG 的两个易错点：**K 没显式给时 = 系统实际返回的条数**（否则「返回 1 条但命中」会被算成 0.63 分，那是召回少不是排序差）；
  **IDCG 要按 `min(|相关|, K)` 截断**。
- 结合代码：`src/libs/evaluator/custom_evaluator.ts`（`firstHitRank` / `ndcgOf` / `scoreMetric`）；
  阈值 0.9 / 0.8 / 0.85 来自 DEV_SPEC 4.3 L1216（`src/core/evaluation/thresholds.ts`）。
- 追问 / 陷阱：`retrievedIds: []` 是**合法**输入（评 0 分不报错），但 `expectedIds` 为空必须抛错（没有 ground truth 算不了命中）；
  NDCG 这里是**二值相关性**（命中=1），没有分级标注（0/1/2/3）。

**Q2：golden set 的 ground truth 为什么要「chunk id + 文件名」双轨？投影做在哪一层？**

- 一句话答案：我们的 chunk id 是 `{doc_id}_{index:04d}_{hash8}`，**内容和 `chunk_size` 一改 id 全变** ——
  写死 id 的 golden set 等于「调一次 chunk_size，全部样本变红」（那是噪音不是回归）；
  文件名（`expected_sources`）稳定，所以两轨取并集。
- 投影做在 **`EvalRunner`**（core 层）而不是改 `libs/evaluator` 契约：召回结果里来自期望文件的 chunk，
  其 `chunk_id` **就地并入** `expectedIds`，于是 `hit_rate/mrr/ndcg` 的位数（MRR 的 `1/r`）不会被多加的假 id 挤歪。
- 结合代码：`src/core/evaluation/golden_test_set.ts`（双轨 schema + `superRefine` 至少给一条）、
  `src/core/evaluation/eval_runner.ts`（`matchRank` / `toEvalCase`）。
- 追问 / 陷阱：**一条都没召回到期望文件时 `expectedIds` 会变空** → 会撞上 Evaluator 契约 3（空 ground truth 抛错）；
  但那是**合法的 0 命中**，所以兜 `source:<文件名>` 这种永不匹配的占位，让它老实评 0 分。

**Q3：LLM-as-judge 怎么防止它乱说？为什么不做 faithfulness？**

- 一句话答案：**把 LLM 当不可信输入** —— 一条样本一次 chat、片段编号、要求 JSON、zod 校验；
  **漏评的 index 当「不相关」、幻觉 index 忽略**、解析失败抛 `LibsError`（**不静默给 0 分**）。
  `faithfulness` 要评「生成的答案」，而我们这条链路不生成答案（MCP 返回拼接引用）→ 老实不做。
- 结合代码：`src/libs/evaluator/llm_judge_evaluator.ts`（`scoreCase` / `parseJudgments` / `OUTPUT_FORMAT_HINT`）；
  `EvalCase` 因此新增**可选** `retrievedTexts`（判相关性必须看正文）；`retrievedIds: []` 时 0 分且**一次 LLM 都不调**。
- 追问 / 陷阱：
  1. 为什么要编号而不是直接把候选 id 给模型？chunk id 是 24 位哈希，模型照抄会抄错 → 编号 1..k 最稳；
  2. 为什么把输出格式写进代码（`OUTPUT_FORMAT_HINT`）而不是 prompt 文件？改 prompt 不该破坏解析；
  3. 为什么不在 `libs` 层回退成 0 分？「评出来不相关」和「没评成」混在一起，指标就没法信了（同课 2 LLMReranker 的决策）。

**Q4：评估阈值为什么放配置？门控测试为什么默认 skip？`missing` 为什么算不通过？**

- 一句话答案：调阈值是**日常动作**，写死在测试里等于「调参 = 改测试」（同 `retrieval.k1/b`）；
  真机评估要**花钱**（embedding）且依赖 gitignored 的 `data/`，所以 `RUN_EVAL_TESTS=1` 门控，默认 `pnpm test` 秒过；
  **配了阈值却没算那个指标 = 这道闸门根本没关上**，不能默认放行。
- 结合代码：`src/core/settings.ts`（`evaluation.thresholds` 的 zod 默认值来自 `DEFAULT_EVAL_THRESHOLDS`，**单一来源**）、
  `src/core/evaluation/thresholds.ts`（`evaluateThresholds`：`>=` 语义 / `failures` / `missing`）、
  `tests/e2e/recall.test.ts`（读配置阈值，不写死数字）。
- 追问 / 陷阱：真机结果怎么读？`golden` 集合 13 条样本 → `hit_rate=1.0000 / mrr=0.9038 / ndcg=0.9010`（1.77s），
  两条非第一位样本都是「语义很近的兄弟文档」—— 这正是将来换 reranker 时要盯的数字；
  报告里有、阈值表里没有的指标（`context_precision`）**不算失败**（不参与门控）。

**Q5：`EvalRunner`、`CompositeEvaluator` 为什么各占一层？`pnpm evaluate` 的退出码为什么这样定？**

- 一句话答案：检索（`QueryEngineLike`）与算分（`BaseEvaluator`）是两拨组件，**粘合只有一处**才不会两个调用方各粘一份；
  `CompositeEvaluator` 只管「并行跑完再合并」（不是 libs 层的可插拔后端），同名指标冲突直接抛错（分不清来源就别合）。
- 结合代码：`src/core/evaluation/eval_runner.ts`（`useRerank` 开关 → Rerank 前后对比；`eval.retrieve` / `eval.score` 埋点）、
  `src/core/evaluation/composite_evaluator.ts`（`Promise.all` 并行、子 evaluator 抛错整体抛、自己也是 `BaseEvaluator` 所以跑同一份契约）、
  `scripts/evaluate.ts`（`runEvaluateCli` 返回退出码，不调 `process.exit`）。
- 退出码语义：**0 通过 / 1 阈值未达标或评估失败 / 2 参数、配置或 golden set 读不了** —— 与 ingest（C15）、query（D7）一致；
  「未达标给 1」让 CI 能直接 `if pnpm evaluate; then`，同时 stderr 打出「哪项没过、差多少」。
- 追问 / 陷阱：评估也留 trace（`trace_type: 'evaluation'`，成功与失败都 `collect`）——「哪条样本慢」和「检索哪段慢」是同一类问题；
  评估报告走 stdout（一行 JSON，`jq` 友好），诊断走 stderr。

## 课 8 · Dashboard（spec 阶段 G1~G6 + H4）✅

> 代码：`src/dashboard/**`、`web/src/**`、`src/ingestion/document_manager.ts`、`scripts/dashboard.ts`
> 详细：`docs/lessons/lesson-08.md`

**Q1：摄取/评估这种分钟级长任务，Web 层怎么处理？为什么不用 SSE / WebSocket？**

- 一句话答案：**起任务 + 轮询** —— `POST /api/ingest` 立刻返回 `202 { job_id }`，
  前端 800ms 轮 `GET /api/jobs/:id` 读 `{status, progress[], result|error}`。
- 为什么不是 SSE：轮询**断线无状态**（刷新页面照样能拿进度、不需要重连逻辑），
  实现成本 30 行；SSE 要多处理重连、代理缓冲、连接生命周期，而这个场景「进度 1s 粒度」完全够。
- 结合代码：`src/dashboard/jobs.ts`（`JobRegistry.start()` **不 await** —— 它自己 `void work(...).then(...)`，
  失败写 `status: 'failed'` + `error`，所以 HTTP 层不会变成 unhandled rejection）；
  `web/src/lib/useJob.ts`（`start(launch)` → 轮询直到不再 `running`，卸载时清 timer）。
- 追问 / 陷阱：
  1. `JobRegistry` 是**内存 Map + 最多 50 个**（长期跑不涨内存），代价是**进程重启丢历史** —— 写进已知上限；
  2. 为什么评估的进度条只能报「开始了 / N 条样本」？`EvalRunner` 没有 per-case 回调（要加得改它的契约），
     所以我**如实只报两个点**，不编一个假的百分比。

**Q2：F5 `on_progress` 的契约是什么？回调里抛错会不会把一次「花钱的摄取」弄坏？**

- 一句话答案：事件是 `{stage, current, total}`，**每个阶段先报 `0/total`、每完成一步递增到 `total`**
  （单步阶段 load/split = 0/1 → 1/1；transform = 变换数；**encode = 批数**；store = 3）；
  回调是**旁路**：内部 `try/catch` + `warn`，**绝不影响摄取**（同 trace collector 的纪律）。
- 为什么 encode 的 total 由 `BatchProcessor` 报而不是管线自己算：
  **批数是它决定的**（`splitBatches` 在里面），管线在外面 `Math.ceil(len / batch_size)` 重算是两份真相。
  于是 `BatchProcessor.process(chunks, trace, { onStart, onBatch })` —— `onStart` 给「0/3」这条起始事件。
- 结合代码：`src/ingestion/pipeline.ts`（`emitProgress` 集中做 try/catch + 统一错误消息）、
  `src/ingestion/embedding/batch_processor.ts`（`onBatch(index+1, batches.length)` 在**合并完**之后调）。
- 追问 / 陷阱：`skipped` 的运行**只报 integrity**（跳过就别假装在切分/编码）——
  `tests/integration/ingestion-progress.test.ts` 有断言钉住这条。

**Q3：跨 4 个存储（向量库 / BM25 / 图片索引 / 摄取历史）删除，怎么做到不「删一半」？**

- 一句话答案：**做不到事务，所以不装作能** —— 每个存储独立 `try/catch`，失败进 `errors`，
  返回 `{vector_deleted, bm25_removed, images_deleted, history_removed, errors[], complete}`，
  页面据此说清「哪些删了、哪些没删掉，再点一次可重试」。
- 关键取舍：**不改 `BaseVectorStore` 契约**（延续课 5 E5）——
  chunk 名册来自 `BM25Indexer.listChunkIds(collection)` + `doc_id` 前缀
  （chunk id 契约 = `{doc_id}_{index:04d}_{hash8}`）→ 再 `vectorStore.deleteByIds(ids)`。
  代价：**没进 BM25 的 chunk 删不掉**（正文没有可索引词 → 没有 posting）。
- 还区分两件常被混为一谈的事：
  - 历史也没有、chunk 也没有 → `complete: true`（**幂等的第二次删除**）；
  - 历史还在、但名册里一个 chunk id 都找不到 → `complete: false` + error（**数据不一致，不能假装删成功**）。
- 结合代码：`src/ingestion/document_manager.ts`（`deleteDocument` / `chunkIdsOf`）、
  `src/libs/loader/file_integrity.ts`（新增 `listDocuments` / `removeRecord`，按 `substr(file_hash,1,16)` 删）。
- 追问 / 陷阱：为什么按 `doc_id`（16 位）而不是完整 `file_hash` 删？
  列表页/URL 里只有 `doc_id`，与 `listHistoryByDocId` 同一套键 —— 避免「列表一套键、删除另一套键」。

**Q4：配置对象里就有 `api_key`，怎么保证它不会跑到浏览器里？**

- 一句话答案：**白名单取值**（`describeConfig` 只抄要显示的字段），**不是**「取出来再 `delete` 掉敏感字段」。
  两种写法漏一个字段的后果方向相反：黑名单漏了 = **泄露**；白名单漏了 = **少显示一行**。
- 具体：卡片上只有 `provider` / `model` / 温度 / `max_tokens` / 「API Key：已配置 / 未配置」。
  测试直接断言 `JSON.stringify(describeConfig(...))` 里**不含假 key 的值、也不含 `api_key` 这个键**。
- 结合代码：`src/dashboard/services/config_service.ts`（`describeConfig` / `keyStateOf`）、
  `tests/unit/config-service.test.ts`（脱敏那三条用例）。
- 追问 / 陷阱：同理还有**绑定地址** —— `DEFAULT_HOST = '127.0.0.1'`：这个面板能删数据、能花钱，
  默认不该在局域网可见；要暴露必须显式 `--host 0.0.0.0`（写进 `scripts/dashboard.ts` 的注释与 USAGE）。

**Q5：为什么给 trace 加 `meta` 和「排名快照」？为什么不改 stage 名字？**

- 一句话答案：课 6 的 stage data 只有**计数**（`id_count` / `candidates` / `filtered`）——
  页面要的「Dense vs Sparse 并排」「Rerank 前后排名」这些**顺序信息**根本没有，所以补：
  - `TraceDict.meta?`（可选）：query / ingestion / evaluation 各自「这次是什么」（问句、文件路径、指标）；
  - `rankSnapshot()`：`dense.query.top` / `sparse.score.top` / `fusion.top` / `rerank.rank.{before,after}`。
- 三条自我约束：
  1. **`meta` 没设就没有这个键**（课 6 那批 trace 的 JSON 形状不变，老断言全安全）；
  2. 快照**截断 10 条 + 6 位小数 + 只留 id/score**：jsonl 是 append-only，课 6 已把「文件一直长」记为上限；
  3. **不改 stage 名字**（`dense.*` / `sparse.*` / `rerank.rank` 保持），改名会打破课 6 的断言与
     lesson-06 的「5 段口径 ↔ 我们段名」映射。
- 结合代码：`src/core/trace/trace_context.ts`（`setMeta` 浅合并）、`src/core/trace/rank_snapshot.ts`、
  `src/core/query_engine/reranker.ts`（`before`/`after`；**回退时 builder 不调 → 整段 data 都没有**，
  页面用 `fusion.top` 当 before）。
- 追问 / 陷阱：评估的「历史趋势」也靠它 —— `runEvaluation` 把 `metrics` + `verdict` 写进 evaluation trace 的 meta，
  否则 `logs/traces.jsonl` 里只有耗时，趋势图无从画起。

**Q6：浏览器上传 PDF 你会怎么实现？（为什么不用 multipart / 不用 base64）**

- 一句话答案：**原始字节流** —— `POST /api/uploads?filename=report.pdf`，body 就是 `File` 本身
  （`fetch(url, { method:'POST', body: file })`，`File` 是 `Blob`，天然可当 body），
  响应 201 `{path, filename, size, sha256}`；**上传只落盘，摄取仍走 `POST /api/ingest {path}`**。
- 为什么不用 `multipart/form-data`：Node **没有内置 multipart 解析器**（要自己按 boundary 切或引 `busboy`）；
  也不用 base64 塞 JSON（体积 +33%，还要把整个文件读成字符串再 parse，内存翻倍）。
  代价说清楚：**一次一个文件**（文件名走 query / 头）。
- 安全四条（这才是面试官真正想听的）：
  1. **文件名不入路径**：落盘名 = `{sha256 前 12 位}-{净化后的 basename}`，
     净化 = `basename` + 只留 `[A-Za-z0-9 中文 _ -]` → 路径穿越在结构上不存在；
     兜底断言 `dirname(finalPath) === dir`（**不要用 `startsWith`**，它对「同前缀的兄弟目录」也放行）；
  2. **扩展名白名单 = loader 能吃的**（`supportedExtensions()`）：不然要等到摄取才炸，那时已经花过 embedding 的钱；
  3. **边读边计数**，超限立刻中断 + 删 `.tmp`（不「先落盘再判断」）；413 之后 `req.resume()` 排掉剩余请求体；
  4. **sha256 前缀 = 内容寻址**：同名同内容幂等落到同一 path。
- 结合代码：`src/dashboard/services/upload_service.ts`、`src/dashboard/server/server.ts`（`/api/uploads` 路由，
  400/413/500 三档映射）、`src/core/settings.ts`（`ingestion.paths.uploads_dir`，**带 default** 所以老配置不破）、
  `web/src/api.ts`（`uploadFile`）、`tests/unit/upload-service.test.ts`（16 条）。
- 追问 / 陷阱：**我踩的坑** —— 配置里 `uploads_dir: ./data/local/uploads` 是相对路径，
  `join` 会把 `./` 规范化掉，导致我那行 `startsWith(dir)` 恒 false、上传永远 400。
  修法：构造函数 `resolve(dir)` 统一成绝对路径。**单测全用 `mkdtempSync` 的绝对路径，所以只有真机烟测才照得出来**。

**Q7：长任务进度为什么切路由就没了？状态该归谁？（React 状态归属 + `useSyncExternalStore`）**

- 症状：进度条只在 Ingestion 管理页；切到别的页面再回来是空的，而服务端任务还在跑。
- 根因：`useJob()` 把 job 放在**组件自己的 `useState`**，轮询定时器在组件 `useEffect` 里。
  hash 路由切换 = 组件卸载 → 状态与定时器一起没了。**搞错了状态归属**：
  一个跑 30s 的任务，生命周期比任何一次页面渲染都长，就不该住在组件里。
- 修法：搬到**模块级 store**（`web/src/lib/jobStore.ts`），组件只订阅。三种常见选项我会这样说：
  1. **模块单例 store + `useSyncExternalStore`**（选它）：零依赖、40 行、天然跨路由；
  2. Context + Provider：还是绑在组件树上（Provider 在 App 里也能活，但每次更新会渲染整棵子树）；
  3. zustand/redux：能跑，但为「一个快照 + 通知」引一个状态库不划算。
- `useSyncExternalStore` 要点：它给 React 一个「外部数据源的订阅接口」（`subscribe` + `getSnapshot`），
  React 会在需要时调 `getSnapshot` 比对**引用**决定是否重渲染 → 所以
  **`getSnapshot()` 必须引用稳定**（没变化就返回同一个对象），否则会**死循环**。
  我的做法：状态是不可变 record，只替换被改的那个 kind 槽位，另一个 kind 的槽位**保持原引用**
  （评估页不会因为摄取进度更新而白重渲染）。
- 还有两个坑（都有单测）：
  - **generation 守卫**：重新起任务后，旧任务迟到的响应不能覆盖新状态（比对代数，不一致就丢）；
  - **`sessionStorage` 记 job_id** → 刷新页面也能接上还在跑的任务；但 job 已结束/服务端重启过时
    **不显示陈旧结果**（否则会弹一次假「摄取完成」）。
- 顺带的 UI 收尾：头部 `JobIndicator` 常驻显示「谁在跑 + 百分比 + 阶段」，「完成/失败」toast 也挪到它那里
  （页面没挂载时也能收到提示，且按 `${id}:${status}` 去重只弹一次）。
- 代码：`web/src/lib/jobStore.ts`、`web/src/lib/useJob.ts`、`web/src/components/JobIndicator.tsx`、
  `tests/unit/job-store.test.ts`（12 条，node 环境 + 假定时器）。

**Q8：页面默认值该怎么给？（「上传默认摄入到 docs」这个 bug 的教训）**

- 症状：用户点「上传并摄取」，页面上从没出现过集合选项，文档却进了 `docs`。
- 根因两层：① `useState('docs')` **把默认值写死**；② 集合选择器只长在**另一张卡片**里 → 用户看不见。
- 修法：默认值**不写死** —— `useState('')`，集合列表加载后取「第一个已有集合」兜一次
  （`defaultedRef` 保证只兜一次，之后用户清空就尊重清空），一个都没有就留空 + 按钮 disabled；
  选择器抽成 `CollectionPicker` 在两张卡片各放一份、**共用同一份 state**。
- 一句话原则：**默认值不该产生用户不知道的副作用**（悄悄新建一个 `docs` 集合，
  下次 `list_collections` 里就多一个他自己没建过的东西）。「方便」不能牺牲「可解释」。

**Q9：不指定集合时，为什么 Dense 有结果、Sparse 一条都没有？跨集合为什么不能直接比 BM25 分数？**（课 8 补丁）

- 症状：Dashboard 的 Query 追踪页，`集合 =（不限）` → `Dense 召回（10）`、`Sparse / BM25 召回（0）`。
- 根因（**存储形态不对称**，不是索引坏了）：
  - Dense：所有 chunk 在**同一张 LanceDB 表**里，集合名只是 chunk metadata → 不传集合也查全表；
  - Sparse：**每集合一个 JSON 文件** `{bm25_dir}/{collection}.json` → 没有集合名就不知道该读哪个文件。
  而 MCP `query_knowledge_hub` 的 `collection` 是**可选**参数 → 不传就进了
  `hybrid_search` 里 `if (collection === undefined) return []` 那条分支（而且**一个 span 都不留**）。
  证据：那条 trace 里连 `sparse.load` 都没有（不是"跑了但 0 命中"），`meta.collection: null`。
- 修法：**fan-out + 按名次合并**——
  `BM25Indexer.listCollections()`（枚举 `bm25_dir` 里的 `*.json`，名单以**索引目录**为事实来源，
  不是 sqlite 历史）→ `SparseRetriever.retrieveAll()` 逐集合 `load + score` →
  `mergeRankedLists()` 用 **RRF（k = `retrieval.rrf_k`）** 合并 → 再回向量库 `getByIds` 取正文。
- 为什么不能按分数混排（**这题的关键**）：BM25 的分数依赖语料级统计 N / avgdl / df，
  而它们**每个集合各算各的** → 8 篇文档的集合里随便一个词分都很高、90 篇文档的集合里同样的词分就低。
  跨集合比较 BM25 分是**量纲不可比**（和「dense 的 cosine 与 BM25 不能加权求和」同一个道理）。
  只看名次（RRF）天然免疫量纲问题。
- 代价（要主动说）：合并后的 score 是 RRF 分（≈0.01 量级）**不是 BM25 分** →
  trace 里显式写 `merged_by: 'rrf-rank'` + `collection_count`，页面也标一句「不能与 Dense 分数比大小」；
  M 个集合 = M 次读盘 + M 次打分；`SparseRetrieverLike.retrieveAll` 设成**必选**（可选会让替身漏实现而测试仍绿）。
- 更深的教训（**可观测性**）：这个 bug 能躺很久，是因为页面只说「这一路没有召回（或没有排名快照）」，
  分不清「没索引 / 没提取到关键词 / 关键词没命中」。所以顺手补了 `sparse.skip` 段 + `reason`
  （`no_keywords` / `no_index` / `no_match` / `no_store_record`），前端 `sparseEmptyText()` 按原因给文案。
  **可观测性缺失会把 bug 伪装成正常现象。**
- 结合代码：`src/ingestion/storage/bm25_indexer.ts`（`listCollections`）、
  `src/core/query_engine/sparse_retriever.ts`（`retrieveAll` / `mergeRankedLists` / `recordSkip`）、
  `src/core/query_engine/hybrid_search.ts`（`retrieveSparse`）、`web/src/lib/trace.ts`（`sparseEmptyText`）。
  真机：不传集合的查询 → `sparse.load.collections=['local']`、`sparse.score.merged_by='rrf-rank'`、
  `sparse.fetch id_count=20`。

**Q10：trace 里只有 `chunk_id`，页面怎么显示文件名？为什么不把文件路径写进 trace？**（课 8 补丁）

- 约束：排名快照只有 `chunk_id` + `score` —— **正文与 metadata 绝不进 append-only 的 jsonl**
  （课 8 契约；10 条 × 4 段 × 每条几十字节会让文件涨 3~5 倍）。所以文件名只能**反查**。
- 反查怎么走：`chunk_id = {doc_id}_{index:04d}_{hash8}`（课 3 C4 契约）→ 第一段就是 `doc_id`
  → 复用 `SQLiteIntegrityChecker.listHistoryByDocId`（`substr(file_hash,1,16)`）拿 `file_path` / `collection`。
- 接口设计：`GET /api/chunks/resolve?ids=a,b,c`（**轻量**：不取正文；去重；> 200 个 → 400）
  → `[{chunk_id, doc_id, file_path, collection, chunk_index}]`，`file_path: null` = 未知来源（**不编造**）。
  为什么不直接用 `/api/documents/:docId` 取文件名：那个接口会拉整篇文档的全部 chunk 正文 + 图片，
  20 行表格会放大成几十次重查询。同一个 doc 只查一次历史（一次检索的 10 条常常来自 2~3 篇文档）。
- 前端三个细节：**一条 trace 只发一次请求**（key = 去重排序后的 id 串）；
  **失败静默降级成空 Map**（反查挂了只让文件名显示「未知来源」，不能把整页 trace 打崩）；
  反查还没回来时用 `docIdOfChunkId()` 本地解析 `doc_id` 兜底 —— 点 `chunk_id` 开抽屉**不依赖**反查成功。
- 点开之后：抽屉是**公共组件** `DocumentDetailDrawer`（数据浏览器与 Query 追踪页共用，
  带 `highlightChunkId` → 高亮 + `scrollIntoView` 滚到本次命中的那一块）。
  顺带把 `DataBrowserPage` 里那份重复实现删了。
- 结合代码：`src/ingestion/document_manager.ts`（`resolveChunks` / `parseChunkId`）、
  `src/dashboard/server/server.ts`（`/api/chunks/resolve`）、
  `web/src/pages/QueryTracesPage.tsx`（`useChunkRefs`）、`web/src/components/DocumentDetailDrawer.tsx`。
  真机：`ids=0bb30719c5dfd40f_0007_2a7cb6da,1c7101686015afff_0004_c6174c2c`
  → `file_path` 分别是 `docs/lessons/lesson-07.md` / `lesson-05.md`（`collection: local`）。

<!-- 课 9 起，逐节追加 -->
