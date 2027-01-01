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

## 课 2 · Libs 可插拔层（🔶 进行中）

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

<!-- 课 3 起，逐节追加 -->
