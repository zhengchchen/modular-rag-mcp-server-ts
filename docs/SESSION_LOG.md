# 会话交接日志（SESSION_LOG）

> 每个会话/每节课结束追加一条：做了什么、关键结论、下一步。
> **新会话读最后 1~2 条 + `LEARNING_PLAN.md` 第 7 节即可无缝接上。**

## 2026-12-27 · 会话 1：环境准备 + 课 0

**目标对齐**
- 用户：前端出身，转型 **Agent 开发**；用 **TypeScript** 借本项目从 0 学 RAG + MCP。
- 定位：**学习 + 面试**，不复刻 Python 原版，不追求 72 个任务全做完。

**仓库与文档**
- 新建独立仓库 `MODULAR-RAG-MCP-SERVER-TS`（初始只含 `DEV_SPEC.md` + `.gitignore`）；原 Python 仓库完全未改动。
- 新增：`LEARNING_PLAN.md`（总纲 / 范围取舍 / 依赖 / 进度表）、`docs/INTERVIEW_QA.md`（面试题库）、`AGENTS.md`（长期记忆）、`.clinerules`（会话规则）、本文件。

**环境修复**
- 全局 `~/.npmrc` 的 registry 是上一家公司内网地址（不可达）→ 改为 `https://registry.npmjs.org/`。
- 包管理器改用 **pnpm 10.32.1**（`packageManager` 锁定，commit `pnpm-lock.yaml`）。
- pnpm 10 拦截 `esbuild` build script（暂不影响）。

**课 0 交付（commit `293975a`）**
- `src/core/settings.ts`：zod `SettingsSchema` + `SettingsError` + `validateSettings(raw)` + `loadSettings(path)`
- `src/observability/logger.ts`：`getLogger()` → JSON Lines，写 **stderr**
- `src/main.ts`：加载配置 → 日志 → 退出码（fail-fast）
- `config/settings.yaml`、`config/prompts/*.txt` 占位、`tests/fixtures/sample_documents/sample.md`
- 测试：`tests/unit/smoke-imports.test.ts`(3) + `tests/unit/config-loading.test.ts`(6) → **9 passed**；`tsc --noEmit` 通过
- 面试卡片：`docs/INTERVIEW_QA.md` 课 0 共 5 题

**关键结论**
- TS 用 zod 可做到「运行时校验 + 编译期类型」同源（`z.infer`），替代 Python 的 dataclass + 手写 validate。
- 「选择类」字段（provider/backend）required，「调参类」字段（rrf_k/top_k/chunk_size）给默认值。
- stdout 留给 MCP JSON-RPC，日志必须走 stderr（课 1 验证）。

**下一步**
- 课 1 · MCP 最小 Server（spec E1~E3）：引入 `@modelcontextprotocol/sdk`，实现 `initialize` / `tools/list` / `tools/call`，保持「stdout 纯净」。

### 同会话补充（打包 / 推送准备 / 沉淀）

- **打包链路**：加 `tsup`（`tsup.config.ts`）→ `dist/index.js`（5.9KB，ESM，带 shebang）；把入口拆成 `src/cli.ts`（薄壳）+ `src/main.ts`（纯函数），`package.json` 加 `bin: modular-rag-mcp`、`scripts.build` / `scripts.start`。
- **验证**：`pnpm build` 成功；`node dist/index.js` → stdout banner + stderr JSON 日志，退出 0；`pnpm typecheck` 退出 0；`pnpm test` 9 passed。
- **文档**：`docs/lessons/lesson-00.md`（今日总结：原理 + **代码行号地图** + 面试题速览 + 延伸问答）、`docs/GIT_AND_RELEASE.md`（推送方案 + 打包运行 + commit 规范）。
- **git / 远端**：`origin` → `https://github.com/zhengchchen/modular-rag-mcp-server-ts.git`（HTTPS；本机无 ssh key 且 22 端口被代理拦截，故不走 SSH）；仓库级 `user.email` 改为 `zhengchchen@users.noreply.github.com`；尚未 push（需 PAT 或 `brew install gh`）。
- **提交规范（用户要求）**：类型用英文缩写（feat/fix/docs/chore…），描述用中文。

### 推送链路打通（2026-12-27）

- 踩坑 1：`Repository not found` → GitHub 上还没有仓库（网页建同名空仓库，**不勾 README/.gitignore/license**）。
- 踩坑 2：`403 Permission to zhengchchen/modular-rag-mcp-server-ts.git denied to zhengchchen` → 用的是 **fine-grained token，没有写权限**；
  换成 **classic PAT（Scopes 勾 `repo`）** 后 push 成功。排查步骤已写入 `docs/GIT_AND_RELEASE.md` 0.6 节。
- 结果：本地 8 个 commit 已推到 `https://github.com/zhengchchen/modular-rag-mcp-server-ts`（public）。
- 每次改完文档记得再 push 一次（本地领先远端时 GitHub 上看不到最新内容）。

### 课 0 复习（同会话）

- 复习方式：先「闭卷自测」8 题（概念 3 / 代码细节 3 / 场景 2），答完再对照 `docs/INTERVIEW_QA.md` 课 0 + `docs/lessons/lesson-00.md` 批改。
- 当日可验证状态：`pnpm test` → 2 files / 9 passed；`pnpm typecheck` 通过；`pnpm build` → `dist/index.js`。

### `.claude/skills` 接入与 TS 适配（同会话）

- 来源：从原 Python 仓库逐字节复制来的 4 个 skill（auto-coder / qa-tester / resume-writer / skill-creator）。
- 适配内容（TypeScript 化）：
  - `auto-coder/SKILL.md`：`.venv`/`python`/`pytest` → `pnpm`/`vitest`/`tsc`；进度改为 `LEARNING_PLAN.md` §7；加了 TS 规则（配置只经 settings、日志写 stderr、`@/` 别名、commit 中文描述）
  - `qa-tester/SKILL.md`：去掉 Streamlit AppTest / pytest / python 脚本，改成 vitest + `pnpm typecheck`/`build` + MCP 子进程 JSON-RPC 的测试矩阵；记录文件改为 `docs/QA_PROGRESS.md`
  - `auto-coder/references/06-schedule.md`：**原 72 个 Python 任务的排期 → 课 0~8 排期**（课 0 ✅，其余 ⬜；原项目 ✅ 进度已清零）
  - 给 `01/03/04/05/07` 与 `qa-tester/references/test_patterns.md` 打了「Python 原文 / TS 覆盖」的提示条
  - 删除 `.claude/skills/.DS_Store`；`.gitignore` 去掉 `.claude/` → skills 纳入版本管理
- 优先级约定：设计规范看 skills 的 02/04/05；进度以 `LEARNING_PLAN.md` §7 为准；TS 选型以 `LEARNING_PLAN.md` §4~§5 为准。

### 目录结构精简（同会话）

- **问题**：课 0 时为了「对齐 spec 目录树」预建了 20+ 个未实现的空目录 + 21 个 `.gitkeep`，实际代码只用到 `src/core`、`src/observability`、`tests/unit`。
- **`.gitkeep` 是什么**：Git 只跟踪文件、不跟踪空目录，所以往空目录里放个占位文件才能把「空目录」提交上去；它没有任何运行时作用。学习项目还没写的目录提前占位 = 纯噪音，**可以直接删**。
- **动作**：删掉全部 21 个 `.gitkeep` + 所有空目录（含 `scripts/`、`tests/integration/`、`tests/e2e/`、`src/libs/*`、`src/ingestion/*`、`src/mcp_server/`、`src/observability/dashboard/`、`src/observability/evaluation/`），以及 gitignore 里从未被跟踪的空运行时目录 `logs/`、`data/`、`cache/`（新的 clone 本来也没有，代码需要时再创建）。
- **留下的骨架**：`src/{cli.ts,main.ts,core/settings.ts,observability/logger.ts}`、`tests/{unit/*.test.ts,fixtures/}`、`config/`、`docs/`、`.claude/skills/`。
- **约定变更**：`AGENTS.md` §3 目录行 + `.clinerules` 增加「**目录按需新建**，不预建空目录、不用 `.gitkeep` 占位」，并记入 ADR。规划结构仍以 `05-architecture` / `DEV_SPEC.md` 5.2 为准。
- **验证**：`pnpm test` 9 passed、`pnpm typecheck` 通过、`pnpm build` 正常（无代码引用被删目录；`tsconfig.json` 的 `scripts/**/*.ts` glob 匹配为空是允许的）。

## 2026-12-30 · 会话 2：补齐 README + 课 1（MCP 最小 Server）

### 先做的两件小事

- **阶段 A 核对**：A1~A3 的验收标准全部满足；与 spec 字面清单相比只差 `README.md`（另两项「目录树 / tests/integration+e2e 不预建」是 ADR 主动选择）。
- **补 `README.md`**（commit `7557433`）：定位 / 进度表 / 技术栈 / 快速开始 / 配置 / 「当前真实存在」的目录结构 / 文档导航 / 开发约定。只写已有内容，不提前写 MCP。

### 课 1 交付（spec E1~E3，提交见 `docs/lessons/lesson-01.md`）

- **依赖**：`pnpm add @modelcontextprotocol/sdk@1.32.3`（与 `LEARNING_PLAN.md` §5 记录一致；zod 4.6.7 自带 `z.toJSONSchema`）。
- **新增代码**：
  - `src/mcp_server/protocol_handler.ts`：错误码常量 / `ProtocolError` / `ToolResult` / `ToolDefinition` / `ProtocolHandler`（注册表、`listTools()`、`callTool()` 路由+zod 校验+错误码映射；内部异常不泄露堆栈）
  - `src/mcp_server/server.ts`：`createMcpServer()`（SDK `Server(serverInfo,{capabilities})` + 两个 `setRequestHandler`）、`startStdioServer()`（`StdioServerTransport`）
  - `src/mcp_server/tools/{index,query_knowledge_hub,list_collections,get_document_summary}.ts`：3 个工具（handler 均为**占位实现**，返回形状先固定）
  - `src/main.ts` / `src/cli.ts`：banner 从 `console.log` 挪到 `console.error`；`main()` 变异步，`connect` stdio 后常驻
- **测试**：`tests/unit/protocol-handler.test.ts`(10) + `tests/unit/mcp-tools.test.ts`(7) + `tests/e2e/mcp-client.test.ts`(7，SDK Client 握手 + 裸 JSON-RPC 校验 stdout 纯净 / -32601)。
- **验证**：`pnpm typecheck` 0 错；`pnpm test` **5 files / 33 passed**；`pnpm build` → `dist/index.js` 14.5KB；手工喂 stdin 给 `node dist/index.js`：stdout 只有 initialize + tools/list 的 JSON-RPC，stderr 是 banner + 日志。

### 关键结论

- **SDK vs 我们的边界**：JSON-RPC 编解码 / initialize 应答 / `-32601` 交给 `@modelcontextprotocol/sdk`；`ProtocolHandler` 只管工具表、路由、校验、错误码映射（-32602 / -32603）。
- **一份 zod schema 三用**：`z.infer` 类型、`safeParse` 校验、`z.toJSONSchema` 生成 `tools/list` 的 `inputSchema`（剥掉 `$schema`）。
- **错误分两套**：协议级 → JSON-RPC error（Client reject）；业务级 → result + `isError: true`（LLM 能读到才可能自我修正）。
- **占位也要给完整形状**：课 4 只替换 handler 内部，协议层与调用方零改动。
- 两个类型坑：SDK 的 `CallToolResult` 带 index signature（要显式映射一层）；`client.callTool()` 返回联合类型（测试里要收窄）。
- `vitest.config.ts` 加 `testTimeout/hookTimeout = 30s`（e2e 起子进程）。

### 下一步

- **课 2 · Libs 可插拔层（spec B1~B7）**：`BaseLLM/BaseEmbedding/BaseSplitter/BaseVectorStore/BaseReranker/BaseEvaluator` + 各自 Factory，配置驱动；用 Fake provider 验证工厂路由。
- 待办提醒：本地领先远端若干 commit，需要时 `git push`；占位实现清单：`query_knowledge_hub`（课 4）、`list_collections`（E4）、`get_document_summary`（E5）。

## 2027-01-01 · 会话 3：课 2 上半场（Libs 可插拔层：LLM / Embedding / Splitter）

> 课 2 **尚未结束**（约 70%）：`LEARNING_PLAN.md §7` 记为 🔶。按「批 1 / 批 2」两批提交，本次已完成切片 1~8。

### 交付

| 切片 | 内容 | 提交 |
|---|---|---|
| 1 | 共用骨架：`libs/provider_registry.ts`（可注入、不兜底、统一 async）+ `libs/errors.ts`（LibsError / UnsupportedProviderError / ProviderConfigError / ProviderCallError + `statusOfError` / `describeProviderError`） | `728d7d9` |
| 2 | **B1**：`llm/base_llm.ts`（ChatMessage/Options/Usage/Response + abstract BaseLLM）+ `llm/llm_factory.ts` | 同上 |
| 3a/3b | **B7.1**：`openai_llm`（OpenAI/DeepSeek 共用一份）+ `azure_llm`（api-key + `/deployments/{名}` + api-version）+ 注册 openai/deepseek/azure | 同上 |
| 4 | **B7.2**：`ollama_llm`（`/api/chat`，`AbortSignal.timeout`，zod 校验响应） | 同上 |
| 5 | **B2**：`embedding/base_embedding.ts`（含 `embedOne` 共享实现）+ `embedding_factory` | 同上 |
| 6 | **B7.3**：`openai_embedding` + `azure_embedding`（同一份实现，注入 client）；抽 `libs/azure_config.ts` | 同上 |
| 7 | **B7.4**：`ollama_embedding`（`/api/embed` + 契约校验）；抽 `libs/ollama_http.ts` 与 LLM 共用 | 同上 |
| 8 | **B3 + B7.5**：`splitter/base_splitter`（构造器校验）+ `splitter_factory` + `recursive_splitter`（markdown 分隔符 + 代码块占位符保护） | `237a1a1` |

**验证**：`pnpm test` → **13 files / 125 passed**（会话开始 33 passed）；`typecheck` 0 错；`pnpm build` 仍产出 `dist/index.js`（14.5KB，未接 cli）。
**新依赖**：`openai@7.83.0`；`@langchain/textsplitters@1.0.2` + `@langchain/core@1.5.7`（peer）。

### 关键结论（已写入 `AGENTS.md` ADR 表 + `docs/INTERVIEW_QA.md` 课 2）

1. 抽象用 `abstract class`：能放共享实现（`embedOne`、`isEmpty`）与基类统一校验（chunk_size/overlap）；TS 结构化类型让 Fake 兼容。
2. 工厂 = 纯函数 + 可注入 `ProviderRegistry`（不是静态类/单例）→ 测试隔离；未知 provider 一律报错、**不静默兜底**（只有 `rerank.backend: none` 这类显式配置算合法回退）。
3. 工厂统一 `async`、只吃子配置段（`settings.llm` / `settings.embedding` / `settings.ingestion`）。
4. **Libs 层参数名与 settings.yaml 同名（snake_case）**；函数名/局部变量仍 camelCase。
5. Azure 下 `model` 即部署名；Azure 必填 `api_key/endpoint/api_version`（`missingAzureFields` 共享）。
6. provider 差异收敛在**工厂阶段**（构造 client），`chat()/embed()` 复用同一份；Ollama 协议不同 → 单独实现但共用 `ollama_http.ts`。
7. 错误两类 + 统一脱敏出口（`describeProviderError` 把 api_key 抹成 `***`）。
8. Splitter 的配置段是 `settings.ingestion`、选型键是 `cfg.splitter`（唯一「配置段名 ≠ 组件名」）。
9. 代码块保护用「占位符先藏后放」，并接受「含代码块的 chunk 超 `chunk_size`」（契约第 3 条显式例外，测试钉住）。

### 踩坑 / 被工具打回的地方

- **tsc `TS2561`**：`ChatOptions` 写成 `maxTokens`，而 settings 用 `max_tokens` → 顺手定下「同名原则」（第 4 条）。
- **`RequestInfo` 是 DOM 类型**（本项目只有 ES2023 + node 类型）→ 改用 `Parameters<typeof fetch>[0]`。
- **Ollama Embedding 契约校验挡住错误夹具**：测试只传 1 条文本、桩返回 2 条向量 → 报「返回条数（2）与输入条数（1）不一致」，改测试数据（校验是对的）。
- **测试断言写错**：代码块测试写成 `expect(fences).toBe(0)`，但「完整代码块 = 2 个围栏」也是对的 → 改成 `% 2 === 0`。
- **`@langchain/textsplitters` 的 JS 版 ≠ Python 版**（本次最大收获）：JS 版 `getSeparatorsForLanguage('markdown')` **不含 `"\n# "`** 且无代码块保护；`splitOnSeparator` 会把分隔符转义成字面量 → 不支持正则分隔符。已用「打印分隔符表 + 反例实验 + 源码行号」实证，并写进 `INTERVIEW_QA` 课 2 Q1/Q2。
- pnpm 10 仍提示 `Ignored build scripts: esbuild`（不影响）。

### 下一步

- **切片 9**：`B4 + B7.6 VectorStore` —— `BaseVectorStore`（upsert/query/getByIds/delete，`VectorRecord` 属 libs 层）+ 工厂 + 内存 Fake 契约测试 + `@lancedb/lancedb` 首个 `tests/integration/` roundtrip（临时目录）。
- 之后：切片 10 Reranker（B5 + B7.7 LLM reranker + B7.8 cross-encoder，后者可能走「注入 scorer + 懒加载 transformers」）、切片 11 Evaluator（B6 + CustomEvaluator hit_rate/MRR）、切片 12 收口（`LEARNING_PLAN §7` 课 2 → ✅、`docs/lessons/lesson-02.md`、补题、`06-schedule.md` 勾选）。
- 远端仍领先若干 commit（`git push` 由用户按需执行）。

## 2027-01-01 · 会话 4：课 2 下半场（切片 9~12）—— B1~B7 全完成 ✅

> 课 2 收口：`LEARNING_PLAN.md §7` 课 2 → ✅。测试从「13 files / 125 passed」长到 **「26 files（24 passed / 2 skipped） / 286 tests（284 passed / 2 skipped）」**；`pnpm build` 15.55 KB。

### 交付（10 个提交）

| 提交 | 内容 |
|---|---|
| `1669305` | 切片 9：**B4 + B7.6 VectorStore**（`BaseVectorStore` 契约 + 工厂 + `LanceDbStore`；首个 `tests/integration/lancedb-store.test.ts`） |
| `b78da43` | 切片 10：**B5 + B7.7 + B7.8 Reranker**（`BaseReranker` + 工厂 + `NoneReranker`/`LLMReranker`/`CrossEncoderReranker`；`config/prompts/rerank.txt` 改真模板） |
| `8f07eb4` | cross-encoder 支持 `endpoint`（镜像）/ `localModelPath`（离线）/ `dtype`（默认 q8）+ 门控真模型测试 |
| `cfb8169` | docs：真模型测试三种跑法（直连 / 镜像 / 离线） |
| `6ba72ea` | test：`LLMReranker` 真 LLM 门控测试（`RUN_LLM_TESTS=1`） |
| `ee0ed5d` | fix：配置加载测试不断言「可变凭据字段」（原来断言 `llm.provider === 'openai'`，改 deepseek 就红） |
| `98cfb68` | fix：`llm/embedding/splitter-factory` 测试按配置值驱动，不再写死 provider / splitter |
| `37b6965` | **配置模板与本地凭据分离**：`settings.yaml`（模板）+ `settings.local.yaml`（gitignore，深合并） |
| `c220336` | 切片 11：**B6 Evaluator**（`BaseEvaluator` + 工厂 + `CustomEvaluator` hit_rate/MRR） |
| 本次 | 切片 12：课 2 收口复盘（`LEARNING_PLAN` / QA / 日志 / lesson / ADR / 06-schedule） |

### 真机验证（门控测试，默认 skip）

| 验证 | 命令 | 结果 |
|---|---|---|
| cross-encoder 真模型（联网下载） | `RUN_MODEL_TESTS=1 pnpm exec vitest run tests/integration/cross-encoder-model.test.ts` | ✅ 8.59s（q8 权重 24MB） |
| cross-encoder 离线本地权重 | `RUN_MODEL_TESTS=1 CROSS_ENCODER_LOCAL_MODEL_PATH=./data/models ...` | ✅ **112ms**（权重已放 `data/models/Xenova/ms-marco-MiniLM-L-6-v2/`，`data/` 不入库） |
| LLM rerank 真模型（deepseek） | `RUN_LLM_TESTS=1 pnpm exec vitest run tests/integration/llm-reranker-model.test.ts` | ✅ 3.15s / 1.9s（两次） |
| Embedding 真机（硅基流动 `BAAI/bge-m3`，1024 维） | `RUN_EMBEDDING_TESTS=1 pnpm exec vitest run tests/integration/embedding-model.test.ts` | ✅ 494ms（3 条文本；语义相近 cosine 更近） |

### 关键结论（已写入 AGENTS.md ADR + INTERVIEW_QA 课 2 的 Q6~Q9）

1. **VectorStore**：契约函数 `runVectorStoreContract`（6 条）跑两套实现（内存 Fake + 真 LanceDB）；`distance → score` 换算只在基类；**跨批维度校验必须自己做**（LanceDB 静默 pad `null`）。
2. **Reranker**：三态归一化（none 透传 / cross-encoder `sigmoid(logit)` / llm `0-10 → /10`）；LLM 输出五重容错（围栏 / 裸数组 / 幻觉 id / 重复 id / 漏 id 补 0）；**解析失败抛错**（回退是课 4 `CoreReranker` 的决策）；工厂有跨段依赖 → 注册表吃**上下文对象** `{cfg, llm, promptTemplate, scorer}`。
3. **Evaluator**：**批量签名**（hit_rate/MRR 是集合平均，聚合放 libs 层）；不支持的 metric 抛 `LibsError`（如 `faithfulness` → 属 ragas/课 6）；`evaluation.backends` 是数组 → 工厂 `createEvaluators()` 返回数组；`retrievedIds: []` 合法（评 0 分）。
4. **配置**：模板 + 本地覆盖（深合并、数组整体替换、合并后统一 zod 校验）。
5. **门控测试**：`RUN_MODEL_TESTS` / `RUN_LLM_TESTS`，默认 `pnpm test` 1 秒过、不联网、不花钱。

### 踩坑

- LanceDB：维度不一致静默 pad null；读出的 `vector` 是 **Arrow `Vector`**（`expected array, received Vector`）；`interface` 无隐式索引签名（TS2345/TS2769 → 用 `type`）；`connect()` 会自动建目录（测试必须用 `os.tmpdir()`）。
- transformers.js：**`pipeline('text-classification')` 不支持 `text_pair`**（读源码确认）→ 用 `AutoTokenizer` + `AutoModelForSequenceClassification`；模型名要 ONNX 仓库 `Xenova/...`；`env.remoteHost` **不读任何环境变量**（镜像必须显式设）；`dtype` 选项类型是字面量联合（先写 `string` 被 `TS2322` 打回）。
- **Embedding 不是逐位确定的**：同一段文本隔一次再打（batch 从 3 变 1），`BAAI/bge-m3` 返回的向量元素级抖动约 3e-4（批次/服务端浮点顺序影响）。所以测试断言「**几乎同向**（cosine > 0.999）」而不是 `toEqual` —— 对检索来说同向就够；顺带说明「缓存 embedding 按内容哈希」时也别指望跨批次完全一致。
- 第三方平台接入：`embedding.provider: openai` + **`base_url`**（如 `https://api.siliconflow.cn/v1`）即可用任意 OpenAI 兼容的 `/embeddings`（DeepSeek 没有 embedding 接口，所以换硅基流动的 `BAAI/bge-m3`）。
- 网络：本机 `huggingface.co` 直连超时（DNS 通、TCP 不通）；`hf-mirror.com` 可达但 429；**开 TUN 后 curl 与 Node `fetch` 都通**（Node 默认不认 `HTTPS_PROXY`，代理模式需 `--use-env-proxy`）。
- 真实凭据：填进 `settings.yaml` 后**4 处测试变红**（config-loading / llm-factory / embedding-factory / splitter-factory）——「读真实配置文件」的测试只能断言「按配置值路由/透传」，不能断言具体取值。
- 提交安全：填了真 key 的 `config/settings.yaml` **从未提交**（每次只 `git add` 指定文件）；现在 key 在 gitignored 的 `settings.local.yaml`。

### 下一步

- **课 3 · Ingestion 管线（spec C1~C14）**：`core/types.ts`（Document/Chunk/ChunkRecord）→ SHA256 幂等 → Loader（`unpdf`）→ DocumentChunker（调 libs splitter）→ Transform（ChunkRefiner / MetadataEnricher）→ ImageCaptioner（B8/B9 Vision LLM，spec 归在这里）→ DenseEncoder / SparseEncoder → BM25Indexer → VectorUpserter（调 libs vector_store）→ Pipeline 编排 + `scripts/ingest`。
- 提醒：`data/` 已被 gitignore（含 `data/models/` 的 cross-encoder 权重）；`config/settings.local.yaml` 也已被忽略。

## 2027-01-01 · 会话 5：课 3 Ingestion 管线（C1~C15）—— 全落地 ✅

> 课 3 收口：`LEARNING_PLAN.md §7` 课 3 → ✅。测试从课 2 的「26 files / 286 tests」长到 **「49 files（45 passed / 4 skipped） / 605 tests（601 passed / 4 skipped）」**；`pnpm typecheck` 0 错。

### 交付（9 个提交）

| 提交 | 内容 |
|---|---|
| `34fe11f` | 切片 1：**C1** `core/types.ts`（Document / Chunk / ChunkRecord + `[IMAGE: id]` 占位符四处共用）+ `core/trace/trace_context.ts`（最小兼容层，课 5 只换实现） |
| `c0ab360` | 切片 2：**C2** `libs/sqlite.ts`（`node:sqlite` + WAL + busy_timeout）+ `file_integrity.ts`（SHA256 幂等，主键 `(file_hash, collection)`）+ `ingestion.paths` 配置段 |
| `478595f` | 切片 3：**C3** `BaseLoader`（共享 `readSource`/`titleOf`）+ `PdfLoader`（`unpdf`，图片落盘 + 占位符追加页尾 + 抽取失败降级）+ `TextLoader` + 按**扩展名**选型的 loader 工厂 |
| `db2fe64` | 切片 4：**C4** `document_chunker.ts`（`{doc_id}_{index:04d}_{hash8}` id / 元数据继承 / 图片按占位符分发 / offset 定位带 overlap 回退） |
| `ae9b0f7` | 切片 5：**C5+C6** `BaseTransform`（数量顺序不变 + 单块异常隔离）+ `ChunkRefiner`（规则去噪 → 可选 LLM）+ `MetadataEnricher`（title/summary/tags，规则兜底 → LLM）+ `prompt_template` + `libs/json_output` + 3 个 prompt 模板 |
| `992005f` | 切片 6：**C7** `ImageCaptioner` + `libs/vision/`（`BaseVisionLLM` / `OpenAICompatibleVisionLLM` / 工厂）+ `settings.vision` 可选段 |
| `c5ef50b` | 切片 7：**C8/C9/C10** `core/tokenizer.ts`（`Intl.Segmenter`，C6 的 tags 与 C9 共用一份口径）+ `dense_encoder`（`embeddingTextOf` 剥占位符）+ `sparse_encoder`（只给 tf + doc_length，**不归一化**）+ `batch_processor`（`splitBatches` 纯函数 + 两路编码汇合 + 每批 trace） |
| `5c65473` | 切片 8：**C11/C12/C13** `BM25Indexer`（倒排索引 `{idf,df,postings}`，tmp+rename 原子写，upsert 摘旧后**整体重算**）+ `VectorUpserter`（复用 `chunk.id`，metadata 压平，先转换再写）+ `SQLiteImageStorage`（`image_index` 表 + 两索引 + WAL，只登记不写字节）+ `assertCollectionName` 防路径穿越 |
| `387dd15` | 切片 9：**C14/C15** `ingestion/pipeline.ts`（六阶段编排 + 幂等前置 + `IngestionError{stage}` + `markFailed`/最后才 `markSuccess` + `createIngestionPipeline` 按需造客户端）+ `scripts/ingest.ts`（`runIngestCli` 可注入、退出码 0/1/2、`pnpm ingest`）+ 集成/e2e 27 条 |
| 本次 | 切片 10：课 3 收口复盘（`LEARNING_PLAN` / QA 6 题 / 本日志 / `lesson-03.md` / AGENTS §2 / `06-schedule.md`） |

### 关键结论（已写入 AGENTS.md §6 ADR + INTERVIEW_QA 课 3）

1. **幂等在前，钱在后**：`(file_hash, collection)` 双键；`shouldSkip` 只在 success 时为真；跳过必须发生在编码之前（测试断言 embedding 调用数不涨）；`skipped` 的 `chunk_count` 读历史。
2. **id 决定一切**：chunk id 含内容哈希 → 同内容可幂等覆盖；内容一改 id 变 → 旧块成孤儿（v1 不清理，钩子 `removeByChunkIds`/`deleteByDocHash` 已备好）。
3. **两路编码的分工**：Sparse 只产 tf + doc_length（语料级 N/df/avgdl 归 `BM25Indexer`）；Dense 用剥掉占位符的文本。
4. **失败可重试**：阶段失败 `markFailed` + `IngestionError{stage}`；`markSuccess` 放最后（否则失败会被永久跳过）。
5. **图片是「占位符 + metadata」两张皮**：字节由 loader 写盘 → chunker 按占位符分发 → captioner 读图生描述 → ImageStorage 只登记。

### 踩坑

- **zod 4.6.7 的 `z.record` 会静默丢掉 `__proto__` 键**（内部赋值触发原型 setter）：`{"__proto__":1}` parse 后 `keys === []`。BM25 索引的 `terms` 校验因此绕开 `z.record`，改 `Object.entries` + `Object.fromEntries`（后者走 `CreateDataProperty`，保留自有 `__proto__`）—— 先写 probe 脚本测出来的，没靠猜。
- **`node:sqlite` 的 `.all()` 返回 `Record<string, SQLOutputValue>[]`**：直接 `as ImageIndexRow[]` 被 `TS2352` 打回，需 `as unknown as`。
- **IDF 会变负**：`ln((N−df+0.5)/(df+0.5))` 在 `df > N/2` 时是负数（小语料几乎全负）。照 spec 实现 + 测试同时钉住「确切数值」和「负值」，把取舍写进 ADR（课 4 打分若要恒正再换 Lucene 版）。
- **手写 PDF 夹具的 `stream` 关键字后必须跟 EOL**，否则 pdfjs 把流当普通字典（`XObject should be a stream`）。
- `@langchain/textsplitters` JS 版 markdown 分隔符**不含 `'\n# '`** 且**无围栏意识**（课 2 已踩，课 3 的 splitter 沿用了补丁）；代码块保护用「占位符先藏后放」，代价是含代码块的 chunk 会超 `chunk_size`（契约显式例外 + 测试钉住）。
- 终端：Cline 的 `run_commands` 在长命令后会重放整屏 scrollback（输出被截断且噪），所以课 3 全程「脚本 + 重定向到 `/tmp/cline_*.txt` 再读」的模式。

### 下一步

- **课 4 · 检索链路（spec D1~D10）**：`QueryProcessor`（关键词 + filters）→ `DenseRetriever`（`VectorStore.query` + `embedding`）→ `SparseRetriever`（读 `{bm25_dir}/{collection}.json` 打分，`getByIds` 补 text/metadata）→ `RRFRanker` 融合 → `HybridSearch`（任一路失败降级）→ `CoreReranker`（fallback + trace，D6）。
- 课前要确认的一件事：**BM25 打分用哪个 IDF**（spec 原式会为负 → 排序可能反常），以及打分公式里的 `k1` / `b` 取值（spec §3.x 有写）。

## 2027-01-01 · 会话 6：课 3 管线**真实链路**验证（不走 Fake / 不 skip）—— 通过 ✅

> 目的：确认课 3 的摄取管线能**用真实凭据、真实语料、真实后端**跑通（而不是靠 `tests/e2e/data-ingestion.test.ts` 里注入的 FakeEmbedding + InMemoryVectorStore）。
> 语料：`data/corpus/`（一个 Cursor 会话 `.md`、一个 `audit.txt`、一个 9 页带图 PDF，每页 1 张 1000×750~1498 的 PNG）。集合 `corpus`。

### A 档（只 embedding：`use_llm=false` + `image_captioning=false`）

| 文件 | chunk | vector | bm25 term | image | 耗时 |
|---|---|---|---|---|---|
| PDF（9 页 / 9 图） | 2 | 2 | 252 | 9 | 1782ms |
| md | 3 | 3 | 448 | 0 | 154ms |
| audit.txt | 1 | 1 | 467 | 0 | 177ms |

- 产物核对：LanceDB 表 `knowledge_hub` **6 行、维度 1024**（`BAAI/bge-m3`）；metadata 已扁平化（`images_json`/`tags_json`）；**`has_unprocessed_images=true`**（图片描述关着的降级标记）；`data/db/bm25/corpus.json` 467 terms（`{idf,df,postings:[{chunk_id,tf,doc_length}]}`）；`ingestion_history` 3 行 success；`image_index` 9 行；`data/images/corpus/*.png` 9 张。
- **幂等**：原样再跑 → 3 个 `skipped`（4ms/0ms/0ms），`vector_count=0`，`chunk_count` 读历史（2/3/1）→ **embedding 一次都没再调**。

### B/C 档（`use_llm=true` ×2 + `image_captioning.enabled=true`，Vision 用 DeepSeek）

- **凭据**：`vision.provider: openai` + `base_url: https://api.deepseek.com` + `model: deepseek-flash`（官方能力表：Vision 只有 flash 支持）；`embedding` 走硅基流动 `BAAI/bge-m3`。**零改码**（`libs/vision/openai_vision_llm.ts` 发的正是 `content` parts + `image_url` data URI）。
- **实测耗时**（`tsx` 诊断脚本逐调用打点）：`llm.chat` 1.2–16.2s（thinking 模式抖动大）、`vision.caption` 2.7–5.4s/张；PDF 单个文件全链路 **70.6s**（重新 force 后 80.8s）。
- **产物**：6 行向量；md/audit 的 chunk `refined_by=llm enriched_by=llm`，title/summary/tags 都是中文 LLM 产物；PDF 两个 chunk **描述数 6 / 4**（image 5 跨块），**caption 已缝合进 `text`**（`textLen` 987→2298、791→1735），`image_caption_errors` 为空，`bm25_term_count` 528 → **787**（描述文本也进了倒排索引）。

### 这次抓到的 2 个真问题

1. **`vision.max_tokens: 512` + DeepSeek 默认 thinking → `content` 空串**：首轮 9 张图里 8 张被 C7 记为「Vision LLM 返回空内容」（`has_unprocessed_images=true`，管道没崩 = 降级正确）。A/B 实测同一张图：512 时 `completionTokens` 打满 512、content 仅 85 字；2048 时 `completionTokens=680`、content 149 字完整 → 本地配置改 `max_tokens: 2048` 后重跑，9 张全部成功。**备注**：若嫌慢/贵，可给 vision 请求传 `thinking: {type:'disabled'}`，但那要改 `OpenAIVisionLLM`（需契约 + 测试），留作可选优化。
2. **门控测试夹具是坏的 PNG**：`tests/integration/vision-model.test.ts` 的 `TINY_PNG_BASE64` 的 IDAT 块 **Adler-32 校验和对不上**（`zlib.decompress` 报 `incorrect data check`，逐块 CRC 校验也失败）→ DeepSeek 返回 `400 You have uploaded an invalid image...`。已替换为按 PNG 规范现算的 1×1 PNG，`RUN_VISION_TESTS=1 pnpm exec vitest run tests/integration/vision-model.test.ts` **1 passed（1.64s）**。教训：默认 skip 的夹具没人跑，坏了能躺很久。

### 状态

- `pnpm test` 仍 **45 passed / 4 skipped（49 files）、601 passed / 4 skipped（605 tests）**；`git status` 只有 `tests/integration/vision-model.test.ts` 一处改动。
- 真实语料与产物都在 `data/`（已 gitignore）：`data/db/{lancedb,bm25,*.db}`、`data/images/corpus/`。**课 4 可以直接拿 `corpus` 集合做检索验证**。
- `config/settings.local.yaml` 里现在开着 `use_llm` / `image_captioning`（要回到「便宜模式」把那段 `ingestion:` 整段删掉即可；模板 `config/settings.yaml` 未改）。

### 下一步

- 课 4 · 检索链路（D1~D10），并顺手定下 BM25 打分的 IDF 取舍（原式会为负）与 `k1`/`b` 默认值。
- 可选：给 `OpenAIVisionLLM` 加「非思考模式」开关（提速度/省钱）；把本次真机流程做成门控 e2e（`RUN_INGEST_TESTS=1`）。

## 2027-01-01 · 会话 7：课 4 检索链路（D1~D7）✅

> 课 4 收口：`LEARNING_PLAN.md §7` 课 4 → ✅。测试从「49 files / 601 passed」长到 **「54 files（50 passed / 4 skipped）/ 710 tests（706 passed / 4 skipped）」**；`pnpm typecheck` 0 错。

### 交付（9 个提交，全部先写失败测试）

| 提交 | 内容 |
|---|---|
| `c508dc1` | 切片 1：**D1 QueryProcessor**（分词复用 `core/tokenizer`、去重保序、filters 规范化 + 数组单独挡） |
| `04251e7` | 切片 2：`settings.retrieval.k1/b`（1.2 / 0.75）+ 模板 |
| `77e1882` | 切片 3：pipeline **给 chunk metadata 盖 `collection`**（D5 按集合过滤的前提）+ 真实语料 `--force` 重 ingest |
| `e9590bd` | 切片 4：`RetrievalResult`（zod）+ **D2 DenseRetriever** |
| `a2621d9` | 切片 5：**D3** `bm25_scorer`（Lucene 恒正 IDF + k1/b）+ `SparseRetriever`（`getByIds` 补正文） |
| `1ccb13e` | 切片 6：**D4** `fusion.ts` RRF（只看排名 / k 可配 / 同分按 chunk_id） |
| `f39152c` | 切片 7：**D5** `hybrid_search.ts`（`Promise.allSettled` 单路降级 + metadata 后置过滤） |
| `5cfde30` | 切片 8：**D6** `CoreReranker`（top_k 截断 + 失败/超时回退 fusion 并标记 fallback） |
| `ea956f6` | 切片 9：**D7** `scripts/query.ts`（`pnpm query`）+ `createQueryEngine` 装配 |

### 关键结论（已写入 `AGENTS.md` ADR + `docs/INTERVIEW_QA.md` 课 4）

1. **恒正 IDF 改在打分侧**：`ln(1 + (N−df+0.5)/(df+0.5))`，索引格式与课 3 契约完全不动（索引里的 `idf` 字段弃用）。
2. **`collection` 盖进 chunk metadata**（B 方案）：否则 dense 全表命中、sparse 只查单集合，「按集合过滤」无从下手；代价是 chunk id 不含 collection（同文件跨集合会覆盖，测试里写明）。
3. **降级用 `Promise.allSettled`**，`Promise.all` 是「一崩全崩」；两路都失败才抛错，消息里带两侧错因。
4. **过滤必须「融合 → 过滤 → 截断」**：顺序反了会在「滤掉第一名」时白返空结果。
5. **rerank 回退要显式标记**（`{fallback, fallback_reason, backend}`）：不标记等于故障隐形。
6. **query CLI 退出码 0/1/2**：0 有命中 / 1 检索失败或 0 命中 / 2 参数或配置错（0 命中给 1 才能被脚本判断）。

### 真机验收（`corpus` 集合：6 chunk / 769 BM25 词项）

| 查询 | 退出码 | 耗时 | trace 要点 |
|---|---|---|---|
| `混合检索是怎么做的` | 0 | 312ms | `sparse.load 31ms`、`dense.embed 285ms`、`dense.query 20ms`、`rerank.rank 0ms`；`candidates=6`（稀疏路 0 命中，语料里没这些词） |
| `Agent 上下文的六个层次 和 工具 分类` | 0 | 314ms | 多 `sparse.score keyword_count=5` + **`sparse.fetch id_count=3`** → 稀疏路真命中并回库取正文 |

结论：**耗时几乎全在第三方 embedding（~290ms/次）**，本地 BM25（读索引 + 打分 + 取正文）合计 ~28ms → 「两路都要」在工程上是划算的。

### 踩坑 / 被工具打回的地方

- `TraceContext` 没有 `stages` 属性（只有 `toDict().stages`）：Reranker 的 trace 测试先红了再修（tsc 报 `TS2339`）。
- `tsconfig` 开着 `noUncheckedIndexedAccess` → 下标访问是 `T | undefined`，融合/截断处要用 `?.` 与显式判空。
- 终端回显把上下文吃光：后续统一把输出重定向到 `/tmp/*.txt` 再用读文件取结论，并在后台跑真机 / 全量测试（`nohup … &`），别在同一个前台命令里 `sleep`。

### 下一步

- **课 5 · MCP 工具收口（spec 阶段 E 的欠账，课号重排后新增的一课）**：E3 `query_knowledge_hub` 占位 → 真链路（`createQueryEngine` + ResponseBuilder + CitationGenerator）、E4 `list_collections`、E5 `get_document_summary`，E6 多模态选做。
- 课号重排（只改文档）：MCP 工具收口 = 课 5，可观测性 Trace = 课 6，评估 = 课 7，Dashboard = 课 8，Agent Client = 课 9。原因：课 1 只做了 E1~E2 + E3 占位，E3~E6 一直悬空且没排课；现在三个工具 handler 都是占位，「能查」比「有 trace」更影响项目可用性。
- 课 6 可观测性 Trace（F1~F4）：`TraceContext` 落盘 `logs/traces.jsonl` + 双链路打点收口（`trace_type=query` 的埋点已在课 4 埋好，只换实现不换调用方）。
- 远端领先若干 commit，`git push` 由用户按需执行。

## 2027-01-01 · 会话 8：课号重排（新增「课 5 = MCP 工具收口」）+ 课 5 开工

### 起因

用户问「DEV_SPEC 里课 5 不是 MCP Server 入口与 Stdio 约束吗，为啥直接进 Trace？」。核对后发现**两套编号不同轴**，而且真有一笔欠账：

- DEV_SPEC 用「阶段字母 + 任务号」：`E1 = MCP Server 入口与 Stdio 约束`（阶段 E，L2011-2020）；`F1~F5 = Trace`（L2022-2030）。
- 我们的「课 N」是 `LEARNING_PLAN §3` 自定的学习顺序：**课 1 = E1~E3**（`06-schedule.md` L40 明写「E3（占位）」）。
- **欠账**：课 1 只做了 E1/E2 + E3 的「注册 + 占位 handler」；E3 的业务部分（`ResponseBuilder` / `CitationGenerator`）与 **E4 `list_collections`、E5 `get_document_summary`、E6 多模态返回** 从来没排进任何一课。三个工具现在全是占位 → MCP Server 只有协议外壳，「能查」还没实现。

### 决定（用户未选，按我的推荐执行，已写进文档）

| 课 | 原主题 | 新主题 | spec |
|---|---|---|---|
| 5 | 可观测性 Trace | **MCP 工具收口**（E3 真链路 + E4 + E5，E6 选做） | E3~E6 |
| 6 | 评估体系 | 可观测性 Trace | F1~F4 |
| 7 | Dashboard（选做） | 评估体系 | H |
| 8 | Agent Client | Dashboard（选做） | G |
| 9 | — | Agent Client | 第 7 章 |

理由：① 课 5~8 全是 ⬜（重排只改文档，零代码影响）；② 三个工具 handler 还是占位时，「客户端调一次工具拿到真结果」比「有 trace」更决定项目是否可用；③ 课 4 刚把 `createQueryEngine(settings, deps)` 造好，正好接上。

### 改动（全部文档，无代码）

`LEARNING_PLAN.md` §3 映射表 + §7 进度表（新增课 5、其余顺延）、`06-schedule.md` 总览表 + 课 5 新小节 + 课 6~9 标题顺延、`README.md` 进度表（顺手修掉课 2/3/4 还挂 ⬜ 的漂移）、`AGENTS.md` 下一课、本文件「下一步」。

### 下一步

- **课 5 切片 1（E3 真链路）**：`query_knowledge_hub` 占位 → `createQueryEngine` + `ResponseBuilder`（Markdown + `[1] [2]`）+ `CitationGenerator`（`citations[]`）；保持 `tools/list` 的 schema 与 Client 侧契约不变（课 1 已经把返回形状固定好了：`content[0]` Markdown + `structuredContent{answer, citations, query, status}`）。
- 之后：切片 2 = E4 `list_collections`、切片 3 = E5 `get_document_summary`、切片 4 = 收口（可选 E6 多模态）。

---

## 会话 9 · 课 5 完成（MCP 工具收口 E3~E6）

### 做了什么

| 切片 | 提交 | 内容 |
|---|---|---|
| 1 | `188e85b` / `d1493da` | **E3 真链路**：`response/{citation_generator,response_builder}.ts` + `tools/query_knowledge_hub.ts`（懒加载引擎、可注入 Fake、异常→-32603）+ `settingsPath` 从 `main.ts` 透传；e2e 改离线配置，真机用例门控 `RUN_MCP_QUERY_TESTS=1`（8/8 通过） |
| 2 | `327be97` / `b02044b` / `4f7f5ce` | **E4**：`listCollectionStats()`（按集合聚合）+ `tools/list_collections.ts`；抽出 `src/core/lazy.ts` 的 `createLazyProvider<T>`（E3/E4 共用） |
| 3 | `e4cbc6f` / `17223d8` | **E5**：`listHistoryByDocId()`（`substr(file_hash,1,16)`）+ `BM25Indexer.listChunkIds()`（倒排当 chunk 名册）+ `tools/get_document_summary.ts`（`normalizeDocId` 兼容 chunk_id、`summarizeDocument` 纯函数、`not_found` 走 `isError`） |
| 4 | 本会话 | 门控真语料 e2e `tests/e2e/corpus-tools.test.ts`（`RUN_MCP_CORPUS_TESTS=1`，**3/3 通过**）+ `docs/lessons/lesson-05.md` + 课 5 的 5 道面试题 + 文档收口 |

### 本课立住的几个决定（已进 `AGENTS.md` ADR 表）

1. 工具 = **外壳**：依赖注入 + `settingsPath` 透传；懒加载缓存 **promise**（并发共享、失败也缓存）。
2. **错误三分档**：-32602 参数 / -32603 内部失败（「…失败：原因」+ cause）/ `isError: true` 表示业务答案（E5 的 `not_found`）。
3. **E4 的集合注册表 = sqlite 摄取历史**（`document_count` 只数 `success`，`skipped` 也算成功）；代价：只删 sqlite 会让集合隐身。
4. **E5 的 doc_id = `sha256(文件)[:16]`**（C3 契约，也是 chunk id 前缀）；**没有文档级摘要**，v1 = 首块 summary + 合并 tags；枚举 chunk 靠 BM25 postings（不改 `BaseVectorStore` 契约，代价：没进 BM25 的 chunk 看不见）。
5. **e2e 默认离线**，真机/真库一律门控（`RUN_MCP_QUERY_TESTS` / `RUN_MCP_CORPUS_TESTS`）—— `pnpm test` 秒过、不联网、不花钱。

### E6（多模态返回）决策：**不做**

`[IMAGE: id]` → base64 + MIME 要读 `ImageStorage` 并把图片塞进响应（响应从几 KB 涨到几百 KB，且多数
MCP Client 不渲染）。等课 8 Dashboard 真要展示图片时再落地。已在 `lesson-05.md` 第四节写明。

### 验证

- `pnpm typecheck` → 0 错。
- `pnpm test`（默认、离线）→ **60 files（55 passed / 5 skipped）/ 752 tests（744 passed / 8 skipped）**，1.45s。
- `RUN_MCP_CORPUS_TESTS=1 pnpm exec vitest run tests/e2e/corpus-tools.test.ts` → **3/3 passed**（真实 `data/`：集合可见 + 用真实 chunk_id 前缀查回文档 + 不存在的 doc_id 走 `not_found`）。
- 坑：`loadSettings()` **必传路径**（配置层不猜默认值）→ 门控测试第一次 import 就炸，改成显式 `'config/settings.yaml'`。

### 下一步

- **课 6 · 可观测性 Trace（spec F1~F4）**：把现在的最小兼容层 `src/core/trace/trace_context.ts`（`measure` / `recordStage` / `toDict`）升级成真正的 span 树（父子 span、阶段耗时汇总、`TraceContext` 落日志/落盘），并让 MCP 响应带 trace id。
- 之后：课 7 评估（H）→ 课 8 Dashboard（G）→ 课 9 Agent Client。

---

## 2027-01-02 · 会话 10：课 6 · 可观测性 Trace（spec 阶段 F：F1~F4）

### 先出的技术方案（用户确认了 4 个决策点）

| 决策点 | 选择 |
|---|---|
| 父子 span 实现 | **`AsyncLocalStorage`**（不是实例级栈，也不给调用点加 `parent` 参数） |
| 时间字段名 | **保留 `created_at`**（spec 叫 `started_at`，差异记进 lesson-06） |
| MCP 的 trace_id | **只进 `structuredContent.trace_id`**（不动 Markdown 正文） |
| spec F5 `on_progress` | **本课不做**（留给课 8 Dashboard G4） |

### 切片与提交

| 切片 | 内容 | 提交 |
|---|---|---|
| 1（F1） | `TraceContext` 增强：`elapsedMs(stage?)` / `toDict().total_elapsed_ms`（未 finish = `null`）/ `summarize()`（按 stage 聚合、total_ms 降序、同值按名字定序）/ **ALS 父子 span**（`span_id` / `parent_span_id` / `depth` / `started_ms`） | `c876357` |
| 2（F2） | `src/observability/jsonl.ts`（`appendJsonl`：`mkdir -p` + `appendFile`，失败照抛）+ `src/core/trace/trace_collector.ts`（`createTraceCollector`：旁路不抛 / 自动 `finish` / `WeakSet` 幂等 / `trace_enabled:false` 不写 / `createFileTraceSink`） | `8f1bade` |
| 3（F3） | `HybridSearch` 补 3 段：`query_processing` / `hybrid.recall`（**父 span**）/ `fusion`；`timed()` 薄封装（`trace?.measure(...)` 是 bug —— `undefined` 时 `run()` 不执行）；`measure` 第三参支持「结果驱动 data」 | `9176c1e` |
| 4（F4） | `IngestionPipelineOptions.collector`（默认不传 = 不写）+ 三条出口（`skipped` / `success` / 失败）都 `collectTrace` + `createIngestionPipeline` 按 `settings.observability` 造 collector | `2c22ea5` |
| 5 | `scripts/query.ts`：trace **始终创建**、落盘由 collector 决定、`--verbose` 仍打 stderr 并额外打 `{"trace_summary": …}`；失败路径也 collect | `ef8c57b` |
| 6 | MCP `query_knowledge_hub`：每次调用一条 trace + 懒加载 collector（`getCollector` 可注入）+ 失败也留痕 + `structuredContent.trace_id` | `5917012` |
| 7 | 收口：`docs/lessons/lesson-06.md` + 课 6 的 5 道面试题 + `AGENTS.md`（12 条 ADR + 状态）+ `LEARNING_PLAN.md` §7 + `README.md` + `06-schedule.md` + 本日志 | 收口提交 |

### 本课立住的几个决定（已进 `AGENTS.md` ADR 表）

1. **栈在并行下会串味** → 用 `AsyncLocalStorage`（`node:async_hooks`，零依赖，OTel JS 也这么做）。`measure()` 签名不变，20+ 调用方一行没改。
2. **Collector 是旁路**：`collect()` 永不抛（写不进 trace 不能把检索变 `-32603`）、自己补 `finish()`、`WeakSet` 保证三条出口都调也只写一次。
3. **段名不为了对齐 spec 而改**（`dense.*` / `sparse.*` / `rerank.rank` / `encode` / `store` 全是课 3/4 的契约）→ 用**父子关系 + 映射表**对齐 spec 的 5 段口径（lesson-06 第三节）。
4. **埋点写「谁埋」很关键**：只在编排层埋（pipeline / HybridSearch / CoreReranker），叶子组件只管返回数据。
5. **测试绝不往仓库 `logs/` 写**：三处 settings 夹具（`ingestion-pipeline` / `data-ingestion` / `query-cli`）把 `trace_file` 指到 tmpdir；手动构造 pipeline 的 `collector` 默认 `undefined`。

### 验证

- `pnpm test`（默认、离线）→ **62 files（57 passed / 5 skipped）/ 795 tests（787 passed / 8 skipped）**，1.79s，`EXIT=0`。
- `pnpm typecheck` → 0 错。
- 门控真机（`RUN_*`）本课未动，保持跳过（8 skipped）。

### 踩到的坑（给下一次会话）

- 本机 `run_commands` 的 shell 集成坏了：返回**退出码 130** 且内容是**上一次**终端快照（拿不到命令输出）。
  可靠做法：`nohup sh -c '… > /tmp/x.txt 2>&1' &` + 用 `read_files` 读 `/tmp/x.txt`；
  终端快照攒太大时先跑一次 `clear`。**长命令别在前台 sleep 等**。
- 两条测试第一次是**自己写错断言**（fake engine 不会记 `rerank.rank`；collector 挂了 `trace_id` 也照给 —— 那是刻意的），实现没问题。
- ESLint/tsc 提醒：`TraceStage` 加了必填字段前先确认全仓库没人手搓它（`grep` 过：只有 `trace_context.ts`）。
- **脏目录坑**：跑 `pnpm test` 后仓库根多出一个 `logs/` —— 逐个 e2e 文件二分定位到
  `tests/unit/mcp-tools.test.ts`：课 5 那些用例只注入了 `getEngine`，新的默认 collector provider
  会读**仓库** `config/settings.yaml`（`trace_enabled: true`）→ 写 `./logs/traces.jsonl`。
  修法：这些用例注入 `noopCollector`（`enabled: false`）；顺带给 `mcp-client` e2e 的离线 settings
  也盖掉 `trace_file`（它 spawn 的子进程 cwd 是仓库根）。修完 `pnpm test` 后 `ls logs` → 不存在。

### 下一步

- **课 7 · 评估体系（spec 阶段 H）**：`EvalRunner` + golden test set + 阈值门控（Hit@K ≥ 0.9 / MRR ≥ 0.8），复用课 2 的 `CustomEvaluator`（`hit_rate` / `mrr` 已实现并有契约测试），必要时给 `trace_type: 'evaluation'` 打点。
- 之后：课 8 Dashboard（G，含 F5 `on_progress`、读 `logs/traces.jsonl` 的 TraceService）→ 课 9 Agent Client。
- 课 4 遗留的「metadata 过滤下推」仍待办（lesson-04 第五节）。

---

## 2027-01-02 · 会话 11：课 7 · 评估体系（spec 阶段 H：H1~H5）

### 先出的技术方案（用户确认「按建议来」→ D1~D5 全部照建议）

| 决策点 | 选择 |
|---|---|
| D1 编排层落位 | **`src/core/evaluation/`**（不是 spec 的 `src/observability/evaluation/`） |
| D2 H1「Ragas」 | 自研 **`llm_judge`** 后端（`context_precision`）；`ragas`/`deepeval` 枚举保留不注册（fail-fast） |
| D3 golden set 命中判定 | **`expected_chunk_ids` ∪ `expected_sources`（文件名）双轨**，投影在 `EvalRunner` |
| D4 阈值 | **进配置**（`settings.evaluation.thresholds`，默认 0.9/0.8/0.85，单一来源） |
| D5 真实语料 | **扩**：`golden` 集合 = `docs/lessons/*.md`（93 chunk），13 条样本 |

### 切片与提交

| 切片 | 内容 | 提交 |
|---|---|---|
| 1 | `core/evaluation/golden_test_set.ts`（zod 契约 + `parseGoldenTestSet` / `loadGoldenTestSet`）+ 夹具 | `07d24dc` |
| 2 | `core/evaluation/eval_runner.ts`（检索 → `EvalCase` → 指标 + `eval.*` 埋点 + `useRerank`） | `7658507` |
| 3 | `core/evaluation/composite_evaluator.ts`（并行汇总 + 同名指标冲突 fail-fast） | `f896d70` |
| 4 | `CustomEvaluator` 补 **`ndcg`** + `core/evaluation/thresholds.ts` + `settings.evaluation.thresholds` | `ec1b590` |
| 5 | `libs/evaluator/llm_judge_evaluator.ts` + 工厂注册 + `config/prompts/context_judge.txt` + `EvalCase.retrievedTexts` | `53a400f` |
| 6 | `scripts/evaluate.ts`（`pnpm evaluate`）+ e2e（9 例） | `c149b32` |
| 7 | `tests/e2e/recall.test.ts`（`RUN_EVAL_TESTS=1` 门控）+ `golden_test_set.real.json` | `a4b9615` |
| 8 | 收口：`docs/lessons/lesson-07.md` + 5 题 + 12 条 ADR + 进度表 + 本日志 | 收口提交 |

### 本课立住的几个决定（已进 `AGENTS.md` ADR 表）

1. **双轨 ground truth**：chunk id 含内容哈希 → 改 `chunk_size` 就全变；文件名稳定。
   双轨**在 `EvalRunner` 投影**（期望文件命中的 `chunk_id` 并入 `expectedIds`），不动 libs 契约；
   0 命中时兜 `source:<名>` 占位（否则撞 Evaluator 契约 3 的「`expectedIds` 空 → 抛错」）。
2. **三个无 LLM 指标的分工**：hit_rate（找到没）/ MRR（第一个排第几）/ **NDCG**（整个排序）——
   NDCG 的两个坑：K 未传 = 返回条数、IDCG 按 `min(|相关|,K)` 截断。
3. **阈值门控是纯函数**：`>=` 语义、`missing`（配了阈值却算不出该指标）**算不通过**、非门控指标不算失败。
4. **LLM-as-judge 只做 `context_precision`**：`faithfulness` 要「答案」而本链路不生成答案 → 不做并写清；
   LLM 输出按不可信输入处理（编号 + JSON + zod；漏评当不相关、幻觉忽略、解析失败抛错、空召回不花钱）。
5. **`CompositeEvaluator` 是组合不是新后端**：放 core，但继承 `BaseEvaluator` → 跑同一份契约夹具；子抛错整体抛。
6. **`pnpm evaluate` 与 ingest/query 同款退出码**（0/1/2）+ stdout 一行 JSON + stderr 人读小结 + `trace_type: 'evaluation'` 落盘。

### 验证

- `pnpm typecheck` → 0 错。
- `pnpm test`（默认、离线）→ **69 files（63 passed / 6 skipped）/ 864 tests（855 passed / 9 skipped）**，1.7s。
- 真语料门控 `RUN_EVAL_TESTS=1 pnpm exec vitest run tests/e2e/recall.test.ts` → **1 passed（1.77s）**：
  `golden` 集合（93 chunk / 1841 BM25 词项）13 条样本 → **hit_rate=1.0000 / mrr=0.9038 / ndcg=0.9010**
  （阈值 0.9 / 0.8 / 0.85 → 通过）。两条未排第 1 的样本：`rerank 后端失败或超时怎么回退` → rank 2；
  `MCP 工具出错时返回协议错误还是 isError` → rank 4（前 3 名都是 lesson-01 的兄弟 chunk）。

### 踩到的坑（给下一次会话）

- **先失败测试又抓到一个**：`query: '  '` 能过 `z.string().min(1)`（空格也是长度 2）→ 改 `.trim().min(1)`。
- **`runEvaluatorContract` 内部有 `describe(...)`** → 只能**顶层**调，塞进 `it()` 里 vitest 直接报
  「Calling the suite function inside test function is not allowed」。
- **加 `ndcg` 撞了 4 处旧断言**：`CustomEvaluator` 默认指标从 2 个变 3 个
  （`custom-evaluator` / `composite-evaluator` / `eval-runner` 的 metrics 列表）；
  另有 1 例用 `metrics: ['ndcg']` 当「不支持指标」的反例 → 改成 `faithfulness`。**新增指标要 grep 旧断言**。
- **`evaluationSettings()` 测试助手**：`EvaluationSettings` 因 `thresholds` 有默认值变成**必有字段** → 所有手搓
  `EvaluationSettings` 的地方要补 `thresholds`（只此一处：`evaluator-factory.test.ts`）。
- **摄取 `golden` 语料要关 LLM**：本地 `settings.local.yaml` 开着 `use_llm: true`（课 3 留下的），
  LLM 调用 16s/次会拖死摄取；做法 = 写一份 `/tmp` 的临时 settings（embedding 凭据照抄、`use_llm: false`），
  `pnpm ingest --collection golden --path docs/lessons --settings /tmp/...`。
- 环境：`run_commands` 的 shell 集成照旧坏（exit 130 + 回放旧屏）；用
  `nohup sh -c '... > /tmp/x.txt 2>&1' > /dev/null 2>&1 &` + `read_files` 读 `/tmp/x.txt`。
  **`nohup` 后必须 `> /dev/null 2>&1`**，否则会在仓库根生成 `nohup.out` 脏文件。

### 下一步

- **课 8 · Dashboard（spec 阶段 G，选做）**：React 轻量版六页面 + 课 6 欠的 **F5 `on_progress`** +
  读 `logs/traces.jsonl` 的 TraceService；评估面板直接吃课 7 的 `EvalRunner` 报告
  （`trace_type: 'evaluation'` 的记录里已经带指标）。
- 之后：课 9 Agent Client（tool-calling 循环调自己的 MCP Server）。
- 仍待办：课 4 遗留的「metadata 过滤下推」；`llm_judge` 的真机验收测试（本课只做了桩 LLM 单测）。

## 2027-01-02 · 会话 12：接入**本地 Ollama 模型**，把整条链路在本地跑通（不联网、不花钱）

**目标**：本机 Ollama 已装但没模型 → 选模型、拉下来、用**本地 LLM/Embedding**把
「摄取 → 检索 → MCP 工具 → 评估」完整闭环跑一遍。结论：**零改码**，课 2 就写好的 `ollama` provider 直接可用，只加一份配置档。

**模型选型（M3 Max / 64GB）**
- `bge-m3`：embedding，1.16 GB，**1024 维**（F16），与云端 `BAAI/bge-m3` 同模型同维度；
- `qwen2.5:7b`：LLM，4.68 GB（Q4_K_M），中文好、**非思考型**（不会像 qwen3/deepseek-flash 那样把 `num_predict` 吃光）。

**最大的坑（写进 `docs/LOCAL_MODEL.md` 第 2 节）**
- `ollama pull` 永远停在 `pulling manifest`，真实报错：
  `redirect target not allowed: …r2.cloudflarestorage.com resolves to non-public 198.18.0.58`
  → 模型 blob 由 registry **302 到 Cloudflare R2**，而本机 **Clash fake-IP** 把域名解析成 `198.18.0.0/15`，
  ollama 的 SSRF 校验判定「内网地址」直接拒。
- 解法：**起一个走 HTTP 代理的临时 server**（`OLLAMA_HOST=127.0.0.1:11499` + `HTTPS_PROXY=http://127.0.0.1:7897`），
  用 `/api/pull` 拉；`~/.ollama/models` 与 11434 共享，拉完业务代码照常连 `localhost:11434`。
  注意：下载发生在 **server 进程**（`ollama pull` 只是把请求发给它），所以代理要挂在 server 上，挂 CLI 没用。

**新增文件**
- `config/settings.ollama.yaml`（入库、无凭据）：`llm`/`embedding` → `provider: ollama`；数据根 `./data/local/...`；
  trace `./logs/traces.local.jsonl`；集合 `local`；`rerank.backend: llm`；`ingestion.*.use_llm: false`。
  （**为什么单独一套数据根**：云/本地两套 embedding 不能混在一张 LanceDB 表里；`ingestion_history.db` 的幂等键是文件 hash，混用会互相 skip。）
- `docs/LOCAL_MODEL.md`：本地闭环操作手册（模型、踩坑、配置档差异表、四条验证命令、实测表、排障速查）。

**实测（`local` 集合 = `docs/lessons/*.md` 8 篇 / 110 chunk）**
- embed 冒烟：2 条文本 → 2×1024 维，`cos=0.3368`，冷加载 0.96s；
- `pnpm ingest`：110 chunk；lesson-07 单文件 17 chunk / 688ms；**再跑一次 `成功 1 / 跳过 7`（幂等生效）**；
- `pnpm query --no-rerank`：3 命中 / 总 **80ms**（`dense.embed` 67、`sparse.load` 16、`sparse.fetch` 12、`fusion` 0）；rank1 = `lesson-04.md`；
- `pnpm query`（LLM 精排）：`rerank_backend: llm`、`fallback: false`、**14.8s**（`rerank.rank` 14.76s，首次含 4.7GB 模型加载）；rank1 = `lesson-00.md`；
- MCP stdio（`node --import tsx src/cli.ts config/settings.ollama.yaml`）：`tools/list` 3 个；
  `query_knowledge_hub` → `status: ok` + `trace_id` + 3 citations；`list_collections` → `local：8 篇 / 110 片段`；
  `get_document_summary`（传 citation 的 chunk_id）→ 摘要 + 标签正常；
- `pnpm evaluate`（13 条 `golden_test_set.real.json`）：
  - **`rerank=llm`**（本地配置档默认）：`hit_rate=0.9231 / mrr=0.8333 / ndcg=0.8260` → **门控未通过（退出码 1）**，差在 ndcg < 0.85；
    `eval.retrieve` 总 150.9s（13 条，其中 `rerank.rank` 150.6s ≈ 11.6s/条）
  - **`--no-rerank`**（只看 RRF 融合）：`hit_rate=1.0000 / mrr=0.8590 / ndcg=0.8557` → **通过（退出码 0）**
  - **结论（很值得讲）**：本地 7B 精排把 ndcg 从 0.8557 **拉低**到 0.8260 —— 「加了 rerank 一定更好」是错的；
    阈值门控在这里真的起作用（指标掉了 → 退出码 1）。对比云端融合：1.0 / 0.9038 / 0.9010。

**结论 & 可讲的点**
- 整条链路**只有 LLM 精排慢**（7B 生成排序 JSON ≈ 10~15s/次），dense+sparse 两路加起来 < 100ms → 这就是「为什么 Rerank 放最后、为什么必须有超时回退」。
- 阈值门控 + trace 落盘（`trace_type: query/evaluation`）在本地同样生效，`logs/traces.local.jsonl` 可 `jq`。
- 环境（`run_commands` shell 集成照旧坏）：本轮还把「后台任务被 Ctrl-C 打断」记下来 ——
  `nohup ... & disown` 的脚本里**加 `trap '' INT`**，否则工具发的 SIGINT 会把长任务打断（第一次 ingest 就这样丢了 lesson-07）。

**下一步**
- 课 8 · Dashboard（React）；本地模型可直接当 Dashboard 的后端（`--settings config/settings.ollama.yaml`）。
- 可选加练：`ingestion.*.use_llm: true`（本地 7B 精炼，先喂 2~3 个文件）、`evaluation.backends: [custom_metrics, llm_judge]`、`qwen2.5vl:3b` 走 vision。

---

## 2027-01-02 · 会话 13：课 8 · Dashboard（spec 阶段 G1~G6 + H4 + 课 6 欠的 F5）

### 先出的技术方案（用户确认：D1~D5 全部照建议；唯一改动 = **UI 库可以加**，企业级中后台风格）

| 决策点 | 选择 |
|---|---|
| D1 落位 | **`src/dashboard/{services,server,jobs.ts}`** + 根 `web/`（不是 spec 的 `src/observability/dashboard/`） |
| D2 前端依赖 | 引 **Ant Design 6 + `@ant-design/icons`**（用户要求企业级中后台风格）；**不引** router / 图表库 |
| D3 Query 追踪页数据 | **改 trace**：加 `meta` + 排名快照（截断 10 条），不做「页面内跑 live query」 |
| D4 删除语义 | 按 `docId` + **BM25 名册枚举**，**不动 `BaseVectorStore` 契约**；返回部分成功 `DeleteResult` |
| D5 长任务 | **job + 轮询**（800ms），不上 SSE |

### 切片与提交

| 切片 | 内容 | 提交 |
|---|---|---|
| 1 | **F5 `on_progress`**（`emitProgress` 旁路不抛 + `BatchProcessor.{onStart,onBatch}`） | `879a1ba` |
| 2 | **trace `meta` + 排名快照**（`rank_snapshot.ts`；四处埋点；三处 trace 建点补 meta/metrics） | `ff754aa` |
| 3 | **TraceService**（流式读 + 坏行跳过 + 倒序 + 最新 N 条 + stats） | `5e70ddb` |
| 4 | **G2 DocumentManager** + `SQLiteIntegrityChecker.{listDocuments,removeRecord}` | `ee0ecf2` |
| 5 | **ConfigService**（白名单脱敏的配置卡） | `7db800c` |
| 6 | **抽出 `runEvaluation`**（CLI 与 Dashboard 共用评估装配） | `c2c9d93` |
| 7 | **HTTP API + JobRegistry + 本地后端实现 + `pnpm dashboard`** | `7189f45` |
| 8 | **React + Ant Design 六页面**（Vite；`web/src/lib/trace.ts` 纯函数有单测） | `885f1dc` |
| 9 | 收口：`lesson-08.md` + 5 题 + ADR + 进度表 + 本日志 | 收口提交 |

### 本课立住的几个决定（已进 `AGENTS.md` ADR 表）

1. **落位 `src/dashboard/`**：`observability` 只放旁路；会跑摄取/评估/删数据的属编排（同课 7）。
2. **`node:http` 而不用 express**：12 条路由、零中间件、零鉴权；**只绑 127.0.0.1**（不靠鉴权靠不暴露）。
3. **删除不抛、返回部分成功**，并区分「幂等没得删（complete=true）」vs「该删却找不到 chunk（complete=false）」。
4. **删 chunk 不改 VectorStore 契约**：BM25 名册 + `doc_id` 前缀（课 5 E5 的老取舍在删除路径上复用）。
5. **配置卡白名单取值**（漏字段=少显示一行，而不是泄露 api_key）；测试断言 JSON 里不含假 key。
6. **trace 加 `meta` + 快照但不动 stage 名**，`meta` 没设就没有这个键（课 6 老断言全保住）。
7. **不加 `DataService`**：`DocumentManager` 已经把它那两件事做完了，再加一层纯转发没价值。
8. **`runEvaluation` 抽到 core**：CLI 与评估面板必须跑同一套（含 trace meta 写指标）。
9. **前端：antd 出表格/抽屉/进度条，瀑布图自己画**（`left%`/`width%` 纯函数），router 用 `location.hash`。

### 验证

- `pnpm test`（默认、离线）→ **78 files（72 passed / 6 skipped）/ 969 tests（960 passed / 9 skipped）**，EXIT=0。
- `pnpm typecheck` 0 错；`pnpm typecheck:web` 0 错（`web/tsconfig.json` 独立，浏览器侧不污染 Node 侧）。
- `pnpm web:build` → `web/dist`（JS 1,099.64 kB / gzip 346.62 kB，**antd 全量引入未分包** → 已知上限）。
- 真机烟测（`pnpm dashboard --port 8611 --settings config/settings.ollama.yaml --no-static`）：
  - `GET /api/overview` → 五张卡（`ollama / qwen2.5:7b`、`ollama / bge-m3`、`API Key 未配置`）；
  - `GET /api/collections` → `local: 8 docs / 110 chunk / 0 image`；
  - `GET /api/documents?collection=local` → `docs/lessons/lesson-07.md`（17 chunk）；
  - `GET /api/traces?type=query&limit=1` → 真实 trace（56ms，含 `started_ms`）；未知路径 → 404。

### 踩到的坑（给下一次会话）

- **`node:sqlite` 的 `.all(x)` 传对象 = 按「命名参数」绑定**：把 `listDocuments(collection?)` 当
  `listDocuments({collection})` 调 → 报 `Unknown named parameter 'collection'`。
  位置参数的语句就老老实实传字符串（同 `getHistory(hash, collection)` 的写法）。
- **批量替换把方法删了**：我用一次大 `old_text` 替换时，把刚加的 `getCollectionStats` 覆盖掉 →
  测试报 `h.manager.getCollectionStats is not a function`。**大段编辑前先看一眼目标区域**（或用小段 old_text）。
- **自己写错的两处断言**：① `batch_size=1` 的样本文件含标题段 → 4 个 chunk 而不是 3；
  ② `(2/61).toFixed(6)` 是 `0.032787` 不是 `0.032786`（改成在测试里 `round6(2/61)` 现场算，别手敲）。
- **评估 e2e 的样本互相打架**：两条样本期望的 source 不同，却让 Fake 引擎对任何 query 都返回同一批 →
  第二条 MRR=0.5，阈值 0.8 未过。按 query 返回各自的期望文件才叫「满分数据」。
- **antd 6 + React 19**：`antd@6.7.5` 的 peer 是 `react >= 18`，直接装，**不需要** v5 时代的
  `@ant-design/v5-patch-for-react-19`。
- 环境：`run_commands` 的 shell 集成照旧坏（exit 130 + 回放旧屏）；`nohup ... &` 起来的后台任务会被
  工具发的 SIGINT 打断 → 脚本里加 `trap '' INT`，**别在前台 `sleep` 等**（会被打断，改读文件轮询）。
  另：`nohup sh -c '…' > /tmp/x.txt 2>&1 > /dev/null 2>&1 &` 这种**重复重定向会把 stdout 丢进 /dev/null**，
  只写一份 `> /tmp/x.txt 2>&1` 就够。

### 下一步

- **课 9 · Agent Client（加分，DEV_SPEC 第 7 章）**：TS 写 tool-calling 循环，调自己的 MCP Server
  （Fake LLM 也能测）。
- 仍待办：课 4 的「metadata 过滤下推」；课 7 的 `llm_judge` 真机验收；
  课 8 可加练：Dashboard 图片预览、前端分包（`manualChunks`）、评估 per-case 进度。

---

## 2027-01-02 · 会话 14：课 8 切片 10 —— 浏览器上传 PDF（补掉「已知上限 ①」）

### 做了什么

用户问「如何添加浏览器上传 pdf 功能」→ 出方案（原始字节流 / 不走 multipart / 不走 base64）→ TDD 落地。

- **契约**：`POST /api/uploads?filename=report.pdf`（或 `X-Upload-Filename` 头），body = 文件原始字节，
  201 `{path, filename, size, sha256}`；**上传只落盘**，摄取仍走 `POST /api/ingest {path}`（复用 F5 进度 + 幂等 + 轮询）。
  错误三档：400（文件名/扩展名不对）、413（超上限，默认 50MB）、500 `uploads_disabled`（没注入 UploadService）。
- **安全四条**：文件名不入路径（`{sha12}-{净化 basename}` + `dirname` 兜底断言）/ 扩展名白名单 = `supportedExtensions()`
  / 边读边计数（超限删 `.tmp`，413 后 `req.resume()`）/ sha256 前缀 = 内容寻址（同名同内容幂等）。
- **配置**：`ingestion.paths.uploads_dir`（默认 `./data/uploads`；**带 zod default**，老配置不破）；
  两个 yaml 都加上（ollama 档用 `./data/local/uploads`）。
- **前端**：`api.uploadFile(file)`（`fetch(url,{body:file})`）+ Ingestion 管理页「浏览器上传」卡片
  （antd `Upload` + `beforeUpload` 拦截 → 自己的「上传并摄取」按钮 → 复用同一个 job 进度条）。

### 提交

| 内容 | 提交 |
|---|---|
| `feat: 课 8 切片 10 · 浏览器上传 PDF（原始字节流 + uploads_dir + Ingestion 页上传入口）` | 本会话收口提交 |

### 验证

- `pnpm test` → **79 files（73 passed / 6 skipped）/ 993 tests（984 passed / 9 skipped）**；`typecheck` + `typecheck:web` 0 错。
- **真机烟测**（`--settings config/settings.ollama.yaml`，`data/corpus/*.pdf` 5.29MB）：
  - 上传 → 201 `{path: ".../data/local/uploads/04350d166dc6-dog.pdf", size: 5294286, sha256: "04350d166dc6…"}`；
  - `.exe` → 400「已支持：.markdown, .md, .pdf, .txt」；缺文件名 → 400；
  - 拿 path 触发摄取 → job 2.66s `succeeded`（2 chunk / 252 term / 9 张图），进度事件
    `integrity 0/1→1/1、load 0/1→1/1、split 0/1→1/1、transform 0/3→3/3…`；
  - `DELETE /api/documents/:id?collection=uploadtest` → 四处清干净（历史 0 行 / image_index 0 行 / BM25 chunk 0 个）。

### 踩到的坑（重要）

- **相对路径 + `join` 规范化 → 越界检查误判**：配置写 `./data/local/uploads`，
  `join('./data/local/uploads', 'x.pdf')` 会把开头的 `./` 规范化掉 → `finalPath.startsWith(this.dir)` 恒 false
  → 上传永远 400「落盘路径越界」。修法：构造函数 `resolve(options.dir)`；并把校验收紧为
  `dirname(finalPath) === this.dir`（`startsWith` 对同前缀兄弟目录也会放行，本来就不严）。已加回归用例。
  **教训**：单测里的 dir 都是 `mkdtempSync` 的绝对路径 → 这条 bug 只有真机烟测照得出来。
- 断言写错一次：把「同**内容**幂等」写成了「不同文件名也同 path」—— 实际契约是**同名同内容**才幂等
  （同内容不同名 → 两个文件，不去重别人的东西）。改测试，不改实现。

### 下一步

- **课 9 · Agent Client**（DEV_SPEC 第 7 章）：TS 写 tool-calling 循环，Fake LLM 也能测。
- 上传的 v2：上传进度条（要 `XMLHttpRequest`）、多文件（要 multipart 或多次请求）、`uploads_dir` 的回收策略。

---

## 2027-01-02 · 会话 15：课 8 切片 11 —— 修两个「真用起来才发现」的问题

### 用户报的两条

1. **上传默认摄入到 `docs`，且没给可选项**；
2. **切换路由后摄入进度条消失**（任务还在跑，但页面没了）。

### 根因 & 修法

| 问题 | 根因 | 修法 |
|---|---|---|
| 默认 `docs` | `useState('docs')` 写死默认值；集合选择器只长在**另一张卡片**里 → 看不见 | `useState('')` + 加载后取「第一个已有集合」兜一次（`defaultedRef`）；抽 `CollectionPicker` 两张卡片共用同一 state；集合为空时按钮 disabled |
| 进度条消失 | job 状态 + 轮询定时器都在**组件**里（`useState` + `useEffect`）→ 切路由 = 卸载 | 搬到**模块单例 store**（`web/src/lib/jobStore.ts`）+ `useSyncExternalStore`；按 `kind` 分槽；`sessionStorage` 记 job_id（刷新可接上） |

顺带：头部新增 `JobIndicator`（任何页面都能看到后台任务 + 百分比 + 阶段，点「查看」跳转），
「完成/失败」toast 从页面 effect 收敛到指示器（页面没挂载也收得到，按 `${id}:${status}` 去重）。

### 提交

| 内容 | 提交 |
|---|---|
| `fix: 课 8 切片 11 · 上传可选目标集合 + 任务状态搬到 jobStore（切路由/刷新不丢进度）` | 本会话收口提交 |

### 验证

- `pnpm test` → **80 files（74 passed / 6 skipped）/ 1005 tests（996 passed / 9 skipped）**；`typecheck` + `typecheck:web` 0 错；`web:build` OK。
- 新增 `tests/unit/job-store.test.ts` **12 条**（node 环境 + 假定时器）：
  轮询/到 succeeded 停 / fetch 抛错 / launch 抛错 / 引用稳定（另一 kind 不换引用）/ 订阅与取消 /
  generation 竞态 / 旧任务在 launch 阶段就被顶掉则**不发 fetch** / reset 清定时器+storage /
  resume（还在跑就接上、早结束不显示、服务端没这个 job 静默清）/ 无 storage 也能跑。
- 真机（`config/settings.ollama.yaml`）：构建产物里能搜到 `先选目标集合`、`rag.dashboard.job.`；
  显式指定集合上传+摄取 → `smoke2`（2 chunk / 9 图，2.17s）；`GET /api/collections` 里**没有多出 `docs`**；
  删除 `smoke2` 文档 `complete: true`（vector 2 / bm25 2 / images 9 / history 1），uploads 目录清空。

### 过程中的一个自我纠正

- generation 竞态那条测试先写错了：mock 按**调用次序**返回（第 1 次给慢 promise），
  但 store 的行为是「第 2 次 `start` 在 `await launch()` 期间就把 generation 推上去 →
  **旧任务根本不会去 fetch**」→ 慢 promise 落到了 job-2 上 → `await start(#2)` 死等 → 测试 30s 超时。
  改成**按 jobId 区分** + 一个宏任务保证 job-1 的 fetch 先发出去，并补了一条
  「旧任务被顶掉就不发 fetch」的测试。**是测试写错，不是实现错**（实现反而更省请求）。

### 下一步

- **课 9 · Agent Client**（DEV_SPEC 第 7 章）。
- 仍待办：课 4 metadata 过滤下推、课 7 `llm_judge` 真机验收。

---

## 2027-01-02 · 会话 16：把本地档的 LLM 换成 qwen3:32b（+ `llm.think` 开关）

### 用户问的两件事

1. 现在的上传/摄取链路里**哪些步骤真的在调模型**？
2. 本机 Ollama 装了 `qwen3:32b` + `bge-m3`，切到本地模型。

### 答 1：只有 **embedding 是必需路径上的真模型**

| 阶段 | 调模型？ | 云端档（`settings.yaml`+`settings.local.yaml`） | 本地档（`settings.ollama.yaml`） |
|---|---|---|---|
| integrity / load / split | ❌ | — | — |
| `chunk_refiner`（LLM 精炼） | ⚙️ `use_llm` | deepseek-flash（**开**） | qwen3:32b（关） |
| `metadata_enricher`（title/summary/tags） | ⚙️ `use_llm` | deepseek-flash（**开**） | qwen3:32b（关） |
| `image_captioner`（图片描述） | ⚙️ `enabled` | deepseek-flash vision（**开**） | 无 VL，关 |
| **dense embedding** | ✅ 必用 | BAAI/bge-m3（siliconflow） | **bge-m3（ollama）** |
| sparse(BM25) / store | ❌ | — | — |

**关键发现**：默认 `pnpm dashboard`（不加 `--settings`）读的是 `settings.yaml` + `settings.local.yaml`
—— 也就是**上传摄取其实一直在用云端**（精炼+元数据+图片描述全开，embedding 走 siliconflow）。
想全本地：`pnpm dashboard --settings config/settings.ollama.yaml`（数据根 `data/local/`，与云端互不污染）。

### 答 2：切本地 LLM —— qwen3 必须先关思考

`qwen2.5:7b` 已经不在 `ollama list` 里（用户换成了 `qwen3:32b`），不换模型的话每个 LLM 调用都会 `model not found`。

实测同一条问题（`curl /api/chat`）：

| 配置 | 耗时 | 现象 |
|---|---|---|
| 默认（思考开） | **25 s** | `message.thinking` 一大段，思考把 `num_predict` 吃满，正文被截断 |
| `think: false` | **2 s** | `eval_count=27`，正文干净 |

改动（**零破坏**）：

| 文件 | 改了什么 |
|---|---|
| `src/core/settings.ts` | `LlmSettingsSchema` 加**可选** `think: boolean`（带长注释：只有 ollama 用） |
| `src/libs/llm/ollama_llm.ts` | `cfg.think` 存在时写进 `/api/chat` **顶层**（`options` 之外）；**没配就不发这个键** |
| `tests/unit/llm-providers-smoke.test.ts` | +2 条：没配 → body 里没有 `think` 键；`think:false` → 顶层 `think=false` 且不进 `options` |
| `config/settings.ollama.yaml` | `llm.model: qwen3:32b`、`llm.think: false`；注释里写清各开关的真实耗时 |

### 真机验证（`config/settings.ollama.yaml`，qwen3:32b + think:false）

| 场景 | 结果 |
|---|---|
| `pnpm query`（LLM 精排） | `rerank_backend: llm`、`fallback: false`、总 **47.0 s**（`rerank.rank` 46.8 s 含 30 GB 权重冷加载）；`dense.embed` 141 ms |
| `pnpm ingest`（关精炼/元数据，lesson-00.md 8 chunk） | **0.42 s**（`dense_encoder` 313 ms / `bm25_upsert` 3 ms） |
| `pnpm ingest`（**开**精炼+元数据，同文件） | **255.0 s**：`chunk_refiner` 175.9 s（8 次 chat、0 回退 ≈ **22 s/chunk**）、`metadata_enricher` 78.8 s（8 次 ≈ **10 s/chunk**）；`chunk_count` 仍是 8（与关着时一致） |
| `llama-server print_timing` | `n_gen=377, tg=14.97 t/s` → 32B Q4 在这台机器约 **15 tok/s** |

> 结论写进 `docs/LOCAL_MODEL.md` §4.2：**冷启动 >> 推理**（30 GB 权重加载几十秒），
> 且**输出长度决定成本**（精炼要吐整段正文 → 22 s/chunk；元数据只吐一行 JSON → 10 s/chunk）。
> 因此本地档 `use_llm` 保持 `false` 是对的默认。

### 下一步

- 课 9 · Agent Client（DEV_SPEC 第 7 章）。

## 2027-01-02 · 会话 17：课 8 补丁 —— Sparse 召回恒空 + chunk_id 只显示 id

> 用户截图：Query 追踪页 `Sparse / BM25 召回（0）`，且三条快照只有 `chunk_id`。
> 先问了一句「课 9 是干嘛的」（已在对话里讲完原理与切片计划），然后按 4 个切片修这两件事。

### ① Sparse 召回一直是空的（真 bug）

**证据**（`logs/traces.jsonl` 那条 query trace）：`meta.collection: null`，`stages` 里
**根本没有 `sparse.*`**（不是跑了 0 命中，是**没跑**）。

**根因 = 存储形态不对称**：dense 所有 chunk 在一张 LanceDB 表（集合名只是 metadata）→ 不传集合也查全表；
sparse 是**每集合一个 JSON 文件**，`collection` 又是 MCP 的可选参数 → 不传就进
`hybrid_search.retrieveSparse` 的 `return []` 分支。`data/db/bm25/` 里明明有 `corpus.json` / `golden.json`。

**修法 A（真修）**
| 改动 | 位置 |
|---|---|
| `listCollections()`：枚举 `bm25_dir` 的 `*.json`（`.tmp` 不算 / 无效名字忽略 / 目录不存在 → `[]`） | `src/ingestion/storage/bm25_indexer.ts` |
| `retrieveAll()`：逐集合 `load+score` → **按名次 RRF 合并**（`mergeRankedLists`，k = `retrieval.rrf_k`）→ `getByIds` 取正文 | `src/core/query_engine/sparse_retriever.ts` |
| 无 collection → 走 `retrieveAll`；`SparseRetrieverLike.retrieveAll` **必选** | `src/core/query_engine/hybrid_search.ts` |
| `rrfK` 从 `settings.retrieval.rrf_k` 注入 | `src/core/query_engine/query_engine.ts` |

**为什么按名次不按分数**：每个集合的 N / avgdl / df 各算各的 → BM25 分数**跨集合量纲不可比**。
合并后的 score 是 RRF 分（≈0.01 量级），trace 里标 `merged_by: 'rrf-rank'`，页面加提示。

**修法 B（空因可见）**：`sparse.skip` 段 + `reason`（`no_keywords` / `no_index` / `no_match` /
`no_store_record`）+ 前端 `sparseEmptyText()` 分文案。**可观测性缺失把这个 bug 伪装成了正常现象。**

### ② chunk_id → 文件名 + 点开看文档详情

`GET /api/chunks/resolve?ids=…`（轻量，不取正文；去重；> 200 → 400）
= `DocumentManager.resolveChunks`：`chunk_id` 第一段是 `doc_id` → 复用 `listHistoryByDocId`
（同一个 doc 只查一次）；反查不到 → `file_path: null`（**不编造**）。

前端：`useChunkRefs`（一条 trace 一次请求 / 失败静默降级 / `cancelled` 守卫）→ 表格加「文件」列、
`chunk_id` 可点 → 抽屉（`DocumentDetailDrawer` 从 `DataBrowserPage` **抽成公共组件**，带
`highlightChunkId` 高亮 + 滚动）；`RankDiffTable` 也接了；反查没回来时 `docIdOfChunkId()` 本地兜底。

### 验证

| 项 | 结果 |
|---|---|
| `pnpm test` | **80 files（74 passed / 6 skipped）/ 1038 tests（1029 passed / 9 skipped）**（+28 条） |
| `pnpm typecheck` / `typecheck:web` | 0 错 |
| `pnpm web:build` | 成功（1.1 MB） |
| 真机 `GET /api/chunks/resolve?ids=<2 个真实 id>` | `file_path`: `docs/lessons/lesson-07.md` / `lesson-05.md`，`collection: local` |
| 真机 缺 ids / 不存在的 doc | 400 / `file_path: null` |
| 真机 `pnpm query "混合检索怎么融合"`（**不传 --collection**，本地档，`--no-rerank`） | 退出码 0；trace 里 `sparse.load.collections=['local']`、`sparse.score.merged_by='rrf-rank'` + 10 条快照、`sparse.fetch id_count=20` → **稀疏路真的跑了** |

### 提交

| commit | 内容 |
|---|---|
| `1cc8c1a` | fix: 稀疏路在不指定集合时 fan-out 全部集合（BM25 listCollections + 名次合并） |
| `a04cf64` | feat: trace 记录稀疏路跳过原因（sparse.skip）+ 前端空态分原因显示 |
| `c4f5b64` | feat: GET /api/chunks/resolve（chunk_id → 文件名的轻量反查） |
| `c54789e` | feat: Query 追踪页显示文件名 + 点 chunk_id 看文档详情抽屉 |
| 本次 | docs: lesson-08 补丁章节 + AGENTS 7 条 ADR + INTERVIEW_QA Q9/Q10 + 本日志 + README |

### 下一步

- 课 9 · Agent Client（DEV_SPEC 第 7 章）：文本 ReAct 协议（不改 `BaseLLM` 契约）+ Fake LLM 可测。

## 2027-01-02 · 会话 18：复习 / 面试题库全部改为 TypeScript 版

> 用户说「项目做完了，开始复习」→ 进入 `project-review` 时发现**题库还是原 Python 版的答案要点**
> （MarkItDown / Chroma / pickle / Ragas / Streamlit / pytest / conftest.py / `src/libs/embedding/base.py`），
> 与现在的仓库完全对不上 → 用户要求「题库和面试都需要修改成 TypeScript 版本的，不要再管之前的 python 版本了」。

### 改了什么（5 个文件 + 1 个进度备注）

| 文件 | 改动 |
|---|---|
| `.claude/skills/project-review/references/question_bank.md` | **9 章 75 题的「参考答案要点」全部改写为 TS 口径**（题号与题目一个没动）；加「TS 代码位置」进要点；开头说明事实来源 |
| `.claude/skills/project-review/SKILL.md` | 修进度文件路径（`.github/...` → 实际 `.claude/skills/project-review/review_progress.md`）；教学原则加「本仓库是 TS 版，一律用 TS 类名/文件名」 |
| `.claude/skills/interview-prep/references/project_knowledge.md` | **9 个模块全改**（Hybrid Search / Reranker / Ingestion / 可插拔 / MCP / DocumentManager / 可观测性+Dashboard / 评估 / 工程化）+ 露馅表按 TS 重写 + 新增「加分信号」 |
| `.claude/skills/interview-prep/references/question_bank.md` | 三方向题池里 Python 味题面全部重写（追问池 / 简历 P2·P3 / 方向 3 的 C·E·F·G 组）；修正方向 3 实为 **65 道**（原写 55，与实际行数不符） |
| `.claude/skills/interview-prep/references/report_template.md` | **14 段预置参考答案全部 TS 化**（原写「12 道」已改 14） |
| `.claude/skills/resume-writer/references/project_highlights.md` | 10 大亮点的技术栈改正（Streamlit→React+antd、Chroma→LanceDB、Ragas→自研、1198 测试→1038 用例、`pip install`→`pnpm install`）；Agent 亮点标注「课 9 尚未实现，别写成已完成」 |
| `.claude/skills/resume-writer/SKILL.md` · `interview-prep/SKILL.md` | 追问示例的 Chroma → LanceDB；interview-prep 加「知识库口径 = TS 版」段落 |
| `.claude/skills/project-review/review_progress.md` | 加一行备注：题库已 TS 化、进度继续有效（1-01 良好） |

### 验证时抓到的两处旧统计错误（已一并改正）

| 项 | 旧写 | 实际（按行数点算） |
|---|---|---|
| project-review 题库总题数 | 71 | **75** |
| 第 2 章题数 | 18 | **22**（2A 5 + 2B 4 + 2C 5 + 2D 5 + 2E 3） |
| 难度分布 | ⭐17 / ⭐⭐33 / ⭐⭐⭐21 | **⭐17 / ⭐⭐41 / ⭐⭐⭐17**（逐章重算，写进 question_bank 统计表） |
| interview-prep 方向 3 题池 | 55 道 | **65**（A10 / B8 / C12 / D10 / E8 / F10 / G7） |
| report_template 预置答案 | 12 道 | **14 段**（锚点数） |

> 同步改了：`project-review/SKILL.md`（只写题数的位置：18→22、71→75、两处难度分布表）、
> `review_progress.md`（1/71→1/75、0/18→0/22）、`interview-prep/SKILL.md`（55→65）。
> **题号一个都没改**，所以进度文件里已完成的 1-01 继续有效。

### 口径对照（写进题库的统一词表）

| 原 Python | 现在统一写 |
|---|---|
| MarkItDown | `unpdf` + 自写启发式 Markdown 化（`src/libs/loader/pdf_loader.ts`） |
| Chroma | `@lancedb/lancedb`（表名 = collection、`metadata_json` 列、`mergeInsert` 幂等、**维度不一致静默 pad `null` 要自己拦**） |
| pickle 倒排 | `{bm25_dir}/{collection}.json` 单文件 + tmp+rename 原子写 |
| 第三方 sqlite / pytest 依赖 | **`node:sqlite`**（Node 24 内置，WAL） |
| Ragas | 自研 `CustomEvaluator`（hit_rate / mrr / **ndcg**）+ `LlmJudgeEvaluator`（context_precision） |
| Streamlit 六页面 | `node:http` 12 条正则路由 + `JobRegistry`（起任务+轮询）+ React 19 / Ant Design 6 |
| `unittest.mock.patch` | 注入 `FetchLike` 桩 / Fake 注册表 / 契约夹具 + `RUN_*_TESTS` 门控 |
| `on_progress(stage,current,total)` | `onProgress({stage,current,total})`，`emitProgress` 旁路不抛 |
| `chunk_id = hash(source+section+content)` | `{doc_id}_{index:04d}_{hash8}`，`doc_id = sha256(file)[:16]` |

### 统一写进题库的实测数字

`pnpm test` **80 files / 1038 tests（1029 passed / 9 skipped）**；真语料 `golden` 13 条样本 →
**hit_rate 1.0000 / mrr 0.9038 / ndcg 0.9010**（阈值 0.9 / 0.8 / 0.85）；查询 312ms（`dense.embed` ~290ms vs 本地 BM25 ~28ms）；
cross-encoder 离线 112ms；本地 `qwen3:32b` 精排一次 47s、精炼 ~22s/chunk（`think:false` 25s → 2s）；Dashboard 12 路由、`web/dist` ~1.1MB。

### 下一步

- 继续复习：第 1 章 1-02 起（进度文件有效）。
- 课 9 · Agent Client（DEV_SPEC 第 7 章）。

## 2027-01-02 · 会话 19：把「实践踩坑」沉淀成资料（44 条）+ 四处接入

> 用户问：我们实践过程中出现的问题和解决方案，能不能也融进各个文档？
> 答：能，而且这是**最能证明「真做过」的素材**（面试里「你踩过什么坑」比背概念值钱）。
> 同时用户已把 `.gitignore` 里的 `.claude/` 与 `.github/` 两行删掉 → 两个 skill 目录终于可以入库，本次一并提交。

### 新增单一事实源

| 文件 | 内容 |
|---|---|
| `.claude/skills/project-review/references/pitfalls.md` | **44 条踩坑**，6 组：A 环境与工程（5）/ B Libs 可插拔（9）/ C 摄取流水线（8）/ D 检索链路（6）/ E MCP·可观测·评估（8）/ F Dashboard·前端·本地模型（8）。每条 = **现象 → 根因 → 修法 → 一句话讲法 → 对应题号**；末尾三节：怎么用这份文件 / **Top 6 必背** / 已知上限（不是坑但要主动说） |

### 接入（4 处；不新增题池、不动骰子规则）

| 文件 | 加在哪 |
|---|---|
| `project-review/references/question_bank.md` | 末尾新增 **「附录：踩坑索引」**（按章 → 题号 → 坑 ID → 一句话，11 行）+「面试里怎么用这些坑」 |
| `project-review/SKILL.md` | Phase 0 读取清单挂 `pitfalls.md`；用法写清「学员答完一题，若该题挂着坑就追一句『这一块的坑你踩过吗』」 |
| `interview-prep/references/project_knowledge.md` | 新增 **模块十 · 实战排障库**：12 条最像面试题的坑 + 「面试官该往哪一刀切」+ 判分口径（能说出机制=真做过；只说「配置/网络问题」=可疑）+ 3 个开场问法 |
| `interview-prep/references/report_template.md` | 新增第 **15** 段预置答案 `<a id="a-踩坑">`（首选故事 = P-39 稀疏路恒 0；4 条 30 秒备选；收尾要讲「回归测试 + ADR」） |
| `interview-prep/SKILL.md` | 「知识库口径」段后加踩坑素材指引（指向 pitfalls.md + 模块十）；`14 段` → **`15 段`** |
| `resume-writer/references/project_highlights.md` | 新增 **亮点 11 · 实战排障复盘**（7 条要点 + 2 条话术 + 可量化） |

### 选材原则（也写进 pitfalls.md 了）

- **只收真实发生过的**：来源 = 本日志会话 1~18 + `AGENTS.md` §6 ADR 表 + `docs/lessons/lesson-0X.md` 复盘节；
- **根因必须落在「机制」上**：不许出现「配置问题 / 网络问题 / 重启就好了」这类讲不深的说法；
- **每条挂对应题号**：复习到那一题能翻回来（这就是附录存在的意义）；
- **一份事实源**：踩坑只写在 pitfalls.md，其余文档只做索引与精选（避免又一次「三个版本各自漂移」）。

### 为什么这么放

- 复习（project-review）要的是**按题找坑** → 附录索引；
- 面试（interview-prep）要的是**问什么、怎么判分** → 模块十 + 第 15 段答案；
- 简历（resume-writer）要的是**话术与量化** → 亮点 11。

### 下一步

- 继续复习：第 1 章 1-02 起（进度文件有效，1/75）。
- 课 9 · Agent Client（DEV_SPEC 第 7 章）。

### 收尾：删掉 `.github/skills/`（旧 Python 期副本）

- 该目录**从未被 git 跟踪**（`git ls-files .github` = **0**）→ `rm -rf .github` 之后工作区**没有 diff**，所以这次能提交的只有文档改动。
- 内容盘点（34 个文件 / 7 个 skill）：
  - 与 `.claude/skills` **重复且更旧**：auto-coder（diff 7 行）/ qa-tester（8 行）/ resume-writer（2 行）/ skill-creator（1 行）；
  - **唯一副本**：`package` / `project-learner`（学习教练）/ `setup`。
- 已先整目录备份到 **`/tmp/github_skills_backup`** —— 想找回 `project-learner` 就从这里拿（临时目录，重启会没）。
- 删前确认无活跃引用：`.claude/skills/**/*.md` 里 `.github` **0 命中**；只有本日志与 ADR 的历史叙述提到过（另有 github.com 的仓库 URL，与路径无关）。
- 结果：仓库里只剩**一套** skill = `.claude/skills/`（auto-coder · qa-tester · resume-writer · skill-creator · project-review · interview-prep）。
- 提交：`docs: 删除 .github/skills 旧副本（ADR 记录）`。


