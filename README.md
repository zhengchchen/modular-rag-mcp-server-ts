# Modular RAG MCP Server（TypeScript）

> 用 **TypeScript** 从 0 重写 `DEV_SPEC.md` 描述的 RAG + MCP 服务，作为**前端 → Agent 开发**转型的**学习 / 面试项目**。
> 目标不是功能对齐 Python 原版，而是：**讲得清原理 · 写得出代码 · 答得上高频面试题**。

仓库：<https://github.com/zhengchchen/modular-rag-mcp-server-ts>

## 当前进度

| 课 | 主题 | 状态 |
|---|---|---|
| 0 | 工程骨架 + Settings（对应 `DEV_SPEC.md` 阶段 A：A1~A3） | ✅ |
| 1 | MCP 最小 Server（阶段 E：E1~E3） | ⬜ 下一课 |
| 2 | Libs 可插拔层（阶段 B） | ⬜ |
| 3 | Ingestion 管线（阶段 C） | ⬜ |
| 4 | 检索链路 BM25 / RRF / Rerank（阶段 D） | ⬜ |
| 5 | 可观测性 Trace（阶段 F） | ⬜ |
| 6 | 评估体系（阶段 H） | ⬜ |
| 7 | Dashboard（阶段 G，选做） | ⬜ |
| 8 | Agent Client（加分） | ⬜ |

> 进度唯一事实来源：`LEARNING_PLAN.md` 第 7 节。
> 现在 `pnpm dev` 只做「加载配置 → 打一行日志」，MCP Server 在**课 1** 落地。

## 技术栈

| 用途 | 选型 |
|---|---|
| 语言 / 运行 | TypeScript（strict）+ Node 24 ESM（`"type": "module"`） |
| 包管理器 | pnpm 10.32.1（勿用 npm / yarn） |
| 校验 | zod（运行时校验 + `z.infer` 编译期类型同源） |
| 配置 | yaml（只被 `src/core/settings.ts` 读取） |
| 测试 / 打包 | vitest（unit / integration / e2e 三层）/ tsup（→ `dist/index.js`） |

后续课会用到的依赖（`unpdf`、`@lancedb/lancedb`、`better-sqlite3`、`@modelcontextprotocol/sdk` 等）见 `LEARNING_PLAN.md` 第 5 节。

## 快速开始

```bash
pnpm install
pnpm dev           # tsx src/cli.ts：加载 config/settings.yaml 并打印一行 JSON 日志
pnpm test          # vitest run（当前 2 files / 9 tests passed）
pnpm typecheck     # tsc --noEmit
pnpm build         # tsup → dist/index.js
pnpm start         # node dist/index.js
```

可选：`pnpm link --global` 后可执行 `modular-rag-mcp`；`pnpm dev -- <settings.yaml 路径>` 可指定配置文件。

## 配置

唯一配置文件是 `config/settings.yaml`（字段契约见 `DEV_SPEC.md` 3.3.5），全系统只有 `src/core/settings.ts` 读它：

- **fail-fast**：缺字段 / 非法值在启动时立刻抛 `SettingsError`，错误信息带字段路径（例如 `embedding`、`llm.provider`）。
- **required vs default**：「选择类」（`provider` / `backend` / `persist_directory`）必须显式给；「调参类」（`rrf_k`、`top_k`、`chunk_size`）有默认值。
- **日志一律 stderr**：stdout 要留给 MCP 的 JSON-RPC 消息（课 1 验证）。

## 目录结构（当前真实存在）

```text
config/
  settings.yaml          # 唯一配置来源
  prompts/               # image_captioning / chunk_refinement / rerank（占位，课 3~4 填充）
src/
  core/settings.ts       # SettingsSchema + SettingsError + validateSettings + loadSettings
  observability/logger.ts # getLogger(level) → JSON Lines，写 stderr
  main.ts                # 纯函数 main()：加载配置 → 打日志 → 返回退出码
  cli.ts                 # 进程入口薄壳（接 argv / 设 exitCode）
tests/
  unit/                  # 单测（smoke-imports / config-loading）
  fixtures/sample_documents/sample.md
```

`DEV_SPEC.md` 5.2 的完整目录树是**规划参照**：本仓库**目录按需新建**（实现到哪建到哪），不预建未实现的空目录。

## 文档导航

| 文档 | 作用 |
|---|---|
| `AGENTS.md` | 长期记忆：项目背景、技术约定、命令、决策记录（ADR） |
| `LEARNING_PLAN.md` | 学习总纲：路线、范围取舍、依赖、**进度表（唯一事实来源）** |
| `DEV_SPEC.md` | 设计与验收标准（原文 Python 绑定，TS 替换见 `LEARNING_PLAN.md` 第 4 节） |
| `docs/INTERVIEW_QA.md` | 面试题库：每课 3~5 题，答案落到自己的代码 |
| `docs/SESSION_LOG.md` | 会话交接日志（换个会话先读最后 1 条） |
| `docs/lessons/lesson-XX.md` | 每课学习总结 + 代码位置地图 |
| `docs/GIT_AND_RELEASE.md` | 推送远程 / 打包运行 / 常见报错排查 |

## 开发约定

- 每课固定 5 步：**原理 → 契约 → 先写失败测试 → 最小实现 → 复盘**。
- commit 规范：类型用英文缩写（`feat` / `fix` / `docs` / `chore` / `test` / `refactor`），**描述用中文**，如 `feat: 新增 MCP Server 最小实现`。
- `@/` 别名 = `src/`；改别名时 `tsconfig.json` 的 `paths` 与 `vitest.config.ts` 的 `resolve.alias` **必须同时改**。
