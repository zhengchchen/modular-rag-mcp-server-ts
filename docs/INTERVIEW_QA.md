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

<!-- 课 2 起，逐节追加 -->
