# 课 1 学习总结 · MCP 最小 Server（对应 DEV_SPEC E1~E3）

> 日期：2026-12-30 ｜ 提交：`feat: 实现 MCP 最小 Server（对应 E1~E3）`
> 面试卡片全文见 `docs/INTERVIEW_QA.md` 课 1。

## 一、今天学到的原理（6 条）

1. **MCP 是什么**：给「LLM/Agent 怎么发现并调用外部能力」定的一套协议。类比前端：`tools/list` 相当于自动生成的 **Swagger/OpenAPI**（Server 自描述：我叫什么、要什么参数），`tools/call` 相当于真正调接口。MCP 与 OpenAI Function Calling 是上下游 —— 后者是「模型说想调谁」，前者是「Host 怎么去调」。
2. **JSON-RPC 2.0 over stdio**：一条消息一行 JSON：请求 `{jsonrpc, id, method, params}`、响应 `{jsonrpc, id, result|error}`。stdio 传输 = 把**子进程的 stdin/stdout 当管道**（类比：把函数调用跨进程化 + 序列化）。代价是 **stdout 就是协议帧**：混一行日志/banner，对方的 `JSON.parse` 就炸，所以日志只能走 stderr。
3. **initialize 是握手/能力协商**：交换协议版本 + 双方声明能力（server：`tools`/`resources`/`prompts`；client：`roots`/`sampling`）。类比前端的协商/内容协商：先互相表明「我会什么」，再按约定调用。
4. **两套错误通道别混**：**协议级**（未知方法 -32601 / 未知工具与参数错 -32602 / 内部异常 -32603）走 JSON-RPC `error`，Client 侧是 reject；**业务级**失败（检索为空、查不到文档）走正常 result + `isError: true` —— 因为只有后者是 **LLM 能读到、能自我修正**的。内部异常的消息不能带堆栈，真实原因进服务端日志。
5. **一份 zod schema 三用**：运行时校验（`safeParse`）+ 编译期类型（`z.infer`）+ 对外文档（`z.toJSONSchema` → `tools/list` 的 `inputSchema`）。校验规则与对外 schema 永不漂移（类比：TS 类型 + 运行时校验 + Swagger 三合一）。
6. **分层：别和协议编解码抢活**。SDK 的 `Server` 负责 JSON-RPC 收发、`initialize` 应答、`-32601`；我们的 `ProtocolHandler` 负责工具注册表/路由/校验/错误码映射；`tools/*` 只写业务。类比：写业务不直接操作 socket，只写 controller。

## 二、代码地图（今天的产出都在哪）

| 主题 | 文件 | 位置（行号） | 说明 |
|---|---|---|---|
| JSON-RPC 错误码常量 | `src/mcp_server/protocol_handler.ts` | 21-27 | `-32600 / -32601 / -32602 / -32603` |
| 协议错误类型 | `src/mcp_server/protocol_handler.ts` | 31-40 | `ProtocolError(code, message)`，server 层转成 SDK 的 `McpError` |
| 工具返回契约 | `src/mcp_server/protocol_handler.ts` | 58-68 | `ToolResult { content[], structuredContent?, isError? }`（对齐 spec 3.2.5） |
| 工具定义契约 | `src/mcp_server/protocol_handler.ts` | 71-78 | `ToolDefinition<Schema>`：`name / description / inputSchema(zod) / handler` |
| 服务身份 | `src/mcp_server/protocol_handler.ts` | 102-105 | `DEFAULT_SERVER_INFO = { name: 'modular-rag-mcp-server', version: '0.1.0' }` |
| zod → JSON Schema | `src/mcp_server/protocol_handler.ts` | 117-121 | `toInputJsonSchema()`：`z.toJSONSchema` 后剥掉 `$schema` |
| 能力声明 | `src/mcp_server/protocol_handler.ts` | 141-143 | `get capabilities()` → `{ tools: {} }`（initialize 应答内容） |
| 工具注册 | `src/mcp_server/protocol_handler.ts` | 145-152 | `registerTool()`：重名直接抛错，不静默覆盖 |
| tools/list | `src/mcp_server/protocol_handler.ts` | 154-160 | `listTools()`：name + description + JSON Schema |
| tools/call 路由与错误码 | `src/mcp_server/protocol_handler.ts` | 162-193 | 未知工具 → -32602；`safeParse`（172 行）失败 → -32602；内部异常 → -32603（192 行）+ 真实原因进日志 |
| SDK 接线 | `src/mcp_server/server.ts` | 27-54 | `createMcpServer()`：`new Server(serverInfo, { capabilities })` + 两个 `setRequestHandler`；`ProtocolError` → `McpError`（49 行） |
| stdio 启动 | `src/mcp_server/server.ts` | 63-76 | `startStdioServer()`：`StdioServerTransport`（65 行）连接后打一条日志 |
| 工具注册表 | `src/mcp_server/tools/index.ts` | 12-17 | `registerBuiltinTools()`：注册 3 个工具 |
| `query_knowledge_hub` | `src/mcp_server/tools/query_knowledge_hub.ts` | 15-24（schema）／46-74（handler） | 课 1 占位实现：`content[0]` Markdown + `structuredContent.{answer,citations,query,status}` |
| `list_collections` | `src/mcp_server/tools/list_collections.ts` | 20-43 | 占位实现（E4 补真实数据） |
| `get_document_summary` | `src/mcp_server/tools/get_document_summary.ts` | 25-52 | 占位实现（E5 补真实数据） |
| banner 挪到 stderr | `src/main.ts` | 22 | `console.error(...)`（课 0 是 `console.log`） |
| 启动 stdio Server | `src/main.ts` | 35-40 | `new ProtocolHandler({ logger })` → `registerBuiltinTools` → `await startStdioServer` |
| 入口 top-level await | `src/cli.ts` | 23 | `main()` 变异步，`process.exitCode = await main(settingsPath)` |
| 测试 · 协议处理 | `tests/unit/protocol-handler.test.ts` | 10 个用例 | 注册表 / 重名 / 路由 / 未知工具 -32602 / 参数错 -32602 / 内部异常 -32603 且不泄露堆栈 / ProtocolError 透传 / 错误码常量 |
| 测试 · 工具 | `tests/unit/mcp-tools.test.ts` | 7 个用例 | 3 个工具的 schema（required 字段）与占位响应形状 |
| 测试 · e2e | `tests/e2e/mcp-client.test.ts` | 7 个用例 | SDK Client 握手 / tools/list / tools/call / -32602 ×2 / stderr 日志 + 裸 JSON-RPC 校验 **stdout 纯净** 与 **-32601** |
| 测试配置 | `vitest.config.ts` | 15-17 | `testTimeout / hookTimeout = 30s`（e2e 要起子进程） |

## 三、验证结果（当时真实输出）

```text
pnpm typecheck  → EXIT=0
pnpm test       → 5 files / 33 passed（unit 26 + e2e 7，~0.9s）
pnpm build      → dist/index.js 14.50 KB（ESM，BUILD_EXIT=0）

打包产物手工冒烟（stdin 喂 initialize + notifications/initialized + tools/list）：
  stdout（纯净，只有 JSON-RPC）:
    {"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},
      "serverInfo":{"name":"modular-rag-mcp-server","version":"0.1.0"}},"jsonrpc":"2.0","id":1}
    {"result":{"tools":[
      {"name":"query_knowledge_hub","inputSchema":{"type":"object",
        "properties":{"query":{...},"top_k":{...},"collection":{...}},
        "required":["query"],"additionalProperties":false}},
      {"name":"list_collections",...},
      {"name":"get_document_summary",...}]},"jsonrpc":"2.0","id":2}
  stderr:
    Modular RAG MCP Server (TS) - Starting...
    {"ts":"...","level":"INFO","message":"settings loaded",...}
    {"ts":"...","level":"INFO","message":"mcp server started","transport":"stdio",
     "serverInfo":"modular-rag-mcp-server",
     "tools":["query_knowledge_hub","list_collections","get_document_summary"]}
```

踩过的两个坑（都值得记）：

- **tsc 报 `ToolResult` 不能赋给 SDK 的 handler 返回类型**：SDK 的 `CallToolResult` 是「带 index signature 的结果对象」，接口类型不能直接赋过去 → 在 `server.ts` 显式映射一层（只透出 `content / structuredContent / isError`）。
- **`client.callTool()` 的返回是联合类型**（标准 ContentBlock 形状 | 旧版 `toolResult` 形状）→ 测试里先按标准形状收窄再断言，否则 TS 说 `content` 是 `unknown`。
- 手工冒烟时用 shell 拼 JSON 引号容易拼坏，**用文件喂 stdin** 更靠谱（空输出先在引号上找原因）。

## 四、面试题速览（详细版见 `docs/INTERVIEW_QA.md` 课 1）

| # | 问题 | 一句话答案 |
|---|---|---|
| 1 | MCP 是什么？和 Function Calling 的区别？ | Function Calling 是模型侧的「想调谁」；MCP 是工具侧的「怎么被发现/怎么调」的自描述协议，两者上下游 |
| 2 | 为什么 stdout 只能有 JSON-RPC？ | stdout 就是协议帧，混日志会让 Client `JSON.parse` 失败、会话断；我们靠 banner 改 stderr + 裸 JSON-RPC 测试兜底 |
| 3 | `tools/list` 为什么给 JSON Schema？ | 跨语言公开标准；同一份 zod 既 `safeParse` 又 `z.toJSONSchema`，校验与文档不漂移 |
| 4 | `isError: true` 和 JSON-RPC error 的边界？ | 协议级（未知工具/参数错/内部崩）→ -32602/-32603；业务级（无结果/查不到）→ result + `isError`，LLM 才能自我修正 |
| 5 | initialize 协商什么？ | 版本 + 双方能力（server: tools…；client: roots/sampling），之后只调声明过的能力 |

### 延伸问答（可能被追问）

- **为什么不自己写 JSON-RPC 编解码？** MCP 官方 TS SDK 帮你处理 JSON-RPC 帧、协议版本协商、`-32601`、schema 校验；自己写等于重新实现协议并长期跟进版本，只在「想学习底层」时才值得（spec 3.2.3 也是首选 SDK）。
- **`tools/list` 里为什么把 `$schema` 删了？** 它是 zod 生成的元信息，MCP 的 `inputSchema` 只需要 `type/properties/required`；保留也不致命（SDK 用 `.catchall` 接收额外键），但客户端展示会啰嗦。
- **占位工具为什么要返回完整形状而不是抛「未实现」？** 返回形状是**对外契约**：Client 侧/测试先按契约写好，课 4 只替换 handler 内部实现，协议层与调用方零改动。
- **`isError: true` 怎么用？** 课 1 没用到；课 4 检索为空、或者 LLM Rerank 超时降级后会考虑用它能表达的业务错误（协议错误仍走 JSON-RPC error）。
- **怎么在 Copilot / Claude Desktop 里接上我们的 Server？** 客户端配置里写启动命令（`modular-rag-mcp` 或 `node dist/index.js`）即可，stdio 无需端口与鉴权 —— 这也是「零配置接入」的原因。

## 五、下一步

- **课 2 · Libs 可插拔层（spec B1~B7）**：`Base*` 接口 + Factory（LLM / Embedding / Splitter / VectorStore / Reranker / Evaluator），配置驱动切换；用 Fake provider 验证工厂路由。
