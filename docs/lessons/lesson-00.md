# 课 0 学习总结 · 工程骨架 + Settings（对应 DEV_SPEC A1~A3）

> 日期：2026-12-27 ｜ 提交：课 0 代码 `feat(lesson-0)`（`293975a`），其后补了打包与文档
> 面试卡片全文见 `docs/INTERVIEW_QA.md` 课 0。

## 一、今天学到的原理（6 条）

1. **骨架先行**：`tsconfig`（能不能编译）+ `vitest`（能不能测）+ 路径别名（import 稳定），没有这层后面每写一个模块都在跟环境搏斗。
2. **配置 fail-fast**：配置错误是部署期错误，启动即失败并指出字段路径（`embedding.provider`），比运行到一半才炸好得多。
3. **zod = 运行时校验 + 编译期类型同源**：`z.infer<typeof Schema>` 让类型跟着 schema 走，替代 Python 的 dataclass + 手写 validate。
4. **required vs default**：「选择类」（provider / backend / persist_directory）必须显式给；「调参类」（`rrf_k=60`、`chunk_size=1000`、`top_k`）给合理默认值。
5. **stdout 是协议通道**：日志一律 `stderr`，为课 1 的 MCP stdio 传输铺路（MCP 用 stdout 传 JSON-RPC）。
6. **别名要配两处**：`tsconfig.paths` 管类型检查，`vitest.resolve.alias` 管测试运行器；两处不一致 → 「tsc 过、测试挂」。

## 二、代码地图（今天的产出都在哪）

| 主题 | 文件 | 位置（行号） | 说明 |
|---|---|---|---|
| 配置契约（8 个 schema） | `src/core/settings.ts` | 19-28 llm / 30-38 embedding / 40-44 vector_store / 46-53 retrieval / 55-59 rerank / 61-64 evaluation / 66-71 observability / 73-84 ingestion | required 与 default 的分界就在这里 |
| 顶层 Settings | `src/core/settings.ts` | 86-95；98 | `SettingsSchema` + `type Settings = z.infer<...>` |
| 错误类型 | `src/core/settings.ts` | 104-113 | `SettingsError`，`issues` 保留字段路径 |
| 错误格式化 | `src/core/settings.ts` | 119-124 | `formatIssues`：`path: message` |
| 集中校验 | `src/core/settings.ts` | 130-140 | `validateSettings(raw)`（替代 Python 的 `validate_settings`） |
| 加载入口 | `src/core/settings.ts` | 143-164 | `loadSettings(path)`：读文件 → 解析 YAML → 校验，任一步失败抛 `SettingsError` |
| 结构化日志 | `src/observability/logger.ts` | 23-43（`34` 行写 stderr） | `getLogger(level)` → JSON Lines |
| 业务入口 | `src/main.ts` | 13-15（配置路径）、17-40（`main()`） | 加载配置 → 打日志 → 返回退出码 |
| 进程入口（薄壳） | `src/cli.ts` | 全文 | 只负责接 argv / 设 `exitCode`，`main.ts` 保持纯函数好测 |
| 配置文件 | `config/settings.yaml` | — | 唯一配置来源（`backend: lancedb`、`rrf_k: 60`、`chunk_size: 1000`） |
| Prompt 占位 | `config/prompts/*.txt` | — | 课 3/4 填充 |
| 测试 · 配置加载 | `tests/unit/config-loading.test.ts` | 6 个用例 | 正常加载 / 默认值回落 / 缺 `embedding` 报错含路径 / 非法 provider / 文件不存在 / YAML 语法错 |
| 测试 · 冒烟 | `tests/unit/smoke-imports.test.ts` | 3 个用例 | 关键模块可导入、3 个 prompt 可读、样例文档存在 |
| 打包配置 | `tsup.config.ts` | 全文 | 打包成 `dist/index.js`（ESM 单文件 + sourcemap） |
| 工程配置 | `package.json` / `tsconfig.json` / `vitest.config.ts` / `.npmrc` | — | 脚本、严格模式、别名、npm 源说明 |

## 三、验证结果（当时真实输出）

```text
vitest run      → 2 files / 9 tests passed (152ms)
tsc --noEmit    → 退出码 0
tsx src/cli.ts  → stdout: Modular RAG MCP Server (TS) - Starting...
                  stderr: {"ts":"...","level":"INFO","message":"settings loaded",
                           "llm":"openai/gpt-4o","embedding":"openai/text-embedding-3-small",
                           "vectorStore":"lancedb","collection":"knowledge_hub"}
                  exit 0
缺字段时         → 配置校验失败，请检查 config/settings.yaml：
                    - embedding: Invalid input: expected object, received undefined
```

## 四、面试题速览（详细版见 `docs/INTERVIEW_QA.md` 课 0）

| # | 问题 | 一句话答案 |
|---|---|---|
| 1 | 为什么启动就校验配置（fail-fast）？ | 部署期错误越早暴露越便宜；provider 决定后续工厂路由，晚炸会变成难懂的运行时异常 |
| 2 | TS 为什么用 zod 而不是 `interface`？ | `interface` 编译后消失、运行时零校验；zod 一份定义同时产出校验与类型 |
| 3 | 哪些字段 required / default？ | 「选择」必填（provider/backend），「调参」给默认（rrf_k/top_k/chunk_size） |
| 4 | 为什么日志走 stderr？ | stdout 要留给 MCP 的 JSON-RPC，混日志会破坏协议解析 |
| 5 | 路径别名为什么要配两处？ | `tsconfig.paths` 管编译/类型，`vitest.alias` 管测试运行，缺一个就「tsc 过、测试挂」 |

### 延伸问答（可能被追问）

- **zod vs joi / yup / valibot？** zod 的卖点是 TS 类型推导最顺手（`z.infer`）；valibot 体积小、tree-shaking 好；项目里 zod 是 MCP SDK 的 peer 依赖，正好统一。
- **为什么 JSON Lines 而不是普通文本日志？** 每行一个 JSON，能被 `jq`/程序直接解析，也为后面 Trace（`logs/traces.jsonl`）和 Dashboard 复用同一格式。
- **为什么把 `main()` 和 CLI 入口拆开？** 入口有副作用（读 argv、设 exitCode），被测试 import 会误触发；拆开后 `main()` 是纯函数，可单测、可复用（课 1 换成 MCP Server 启动时也方便）。
- **`moduleResolution: bundler` 和 `nodenext` 的区别？** nodenext 要求相对导入写 `.js` 后缀（Node 原生 ESM 规则）；bundler 允许省略后缀但要靠打包器/运行时（tsx）解析。我们统一走打包，所以用 bundler + 别名。
- **为什么要打包（tsup）而不是 `tsc` 直接出？** Node 的 ESM 不认 `tsconfig.paths` 的 `@/`；esbuild 原生支持 paths，能直接产出可执行单文件（带 shebang），后续给 MCP Client 当命令用。
- **pnpm 的 node_modules 和 npm 有什么不同？** pnpm 用内容寻址 store + 硬链接 + 非扁平结构（依赖只能访问自己声明的包），更省空间、更严格；代价是某些包要 `approve-builds` 才能跑 postinstall。

## 五、下一步

- **课 1 · MCP 最小 Server（spec E1~E3）**：引入 `@modelcontextprotocol/sdk`，实现 `initialize` / `tools/list` / `tools/call`，并把启动 banner 从 stdout 挪到 stderr。
