# AGENTS.md — 本仓库的「长期记忆」

> 任何**新会话**开工前按顺序读：本文件 → `LEARNING_PLAN.md` 第 7 节（进度表）→ `docs/INTERVIEW_QA.md`（已覆盖的面试点）→ `docs/SESSION_LOG.md` 最后 1 条（上次结论与下一步）。

## 1. 项目背景（一句话）

用 **TypeScript** 从 0 重写 `DEV_SPEC.md` 描述的 RAG + MCP 服务，作为**前端转型 Agent 开发**的学习 / 面试项目。
目标不是功能对齐 Python 原版，而是：**讲得清原理 · 写得出代码 · 答得上高频面试题**。

- 学习总纲（顺序、取舍、协作节奏）：`LEARNING_PLAN.md`
- 设计与验收标准（原文 Python 绑定）：`DEV_SPEC.md`
- 面试题库（每课 3~5 题，答案落到自己的代码）：`docs/INTERVIEW_QA.md`
- 会话交接日志：`docs/SESSION_LOG.md`
- 每课学习总结（代码位置 + 面试题速览）：`docs/lessons/lesson-XX.md`
- 推送远程 & 打包运行：`docs/GIT_AND_RELEASE.md`
- **编码设计规范（skills，已纳入版本管理）**：`.claude/skills/auto-coder/references/`
  - `02-features`（特性边界）、`04-testing`（TDD + 分层）、`05-architecture`（目录 / 模块 / 数据契约）= **规范**
  - `06-schedule` = 课 0~8 任务级排期（与 `LEARNING_PLAN.md` §7 同步，冲突时以 §7 为准）
  - `03-tech-stack` = 原 Python 选型快照（TS 选型看 `LEARNING_PLAN.md` §5）
  - 可用技能：`auto-coder`（按 spec 自动推进一课）、`qa-tester`（按证据把 QA 记录写进 `docs/QA_PROGRESS.md`）

## 2. 当前状态

| 项 | 值 |
|---|---|
| 最近提交 | `git log --oneline -1`（课 1 摘要见 `docs/SESSION_LOG.md` 最后 1 条） |
| 已完成 | 课 0 ✅（工程骨架 + Settings + logger + main）→ 课 1 ✅（stdio MCP Server：initialize / tools/list / tools/call + 3 个占位工具） |
| 下一课 | 课 2 · Libs 可插拔层（spec B1~B7） |
| 进度唯一来源 | `LEARNING_PLAN.md` 第 7 节（本文件不重复维护状态） |

## 3. 技术约定

| 约定 | 说明 |
|---|---|
| 语言 / 运行 | TypeScript（strict）+ Node 24 ESM（`"type": "module"`） |
| 包管理器 | **pnpm**（`packageManager: pnpm@10.32.1`），勿用 npm/yarn |
| 路径别名 | `@/` = `src/`，`tsconfig.json` 的 `paths` 与 `vitest.config.ts` 的 `resolve.alias` **必须同时改** |
| 配置 | 只有 `src/core/settings.ts` 读 `config/settings.yaml`；类型用 `z.infer<typeof SettingsSchema>` 推导 |
| 日志 | 一律 `process.stderr`（stdout 只留给 MCP 的 JSON-RPC，见课 1） |
| 目录 | 规划对齐 `DEV_SPEC.md` 5.2（TS 版把 `.py` 换成 `.ts`），但**目录随课按需新建**：不预建未实现的空目录、不用 `.gitkeep` 占位 |
| 测试 | `tests/unit|integration|e2e/*.test.ts`（对应 spec 的 `test_*.py`）；三层 + fixtures |
| 依赖版本 | 见 `LEARNING_PLAN.md` 第 5 节（实测版本 + Node 要求） |

## 4. 常用命令（在仓库根目录）

```bash
pnpm install
pnpm dev           # tsx src/cli.ts（开发运行；课 1 后换成 MCP Server）
pnpm test          # vitest run
pnpm test:unit     # 只跑单测
pnpm typecheck     # tsc --noEmit
pnpm build         # tsup -> dist/index.js（打包）
pnpm start         # node dist/index.js（跑打包产物）
pnpm link --global # 全局命令 modular-rag-mcp
```

> 若 `run_commands` 的 cwd 与 VS Code 终端不一致（Cline 常见），用 `pnpm --dir <仓库绝对路径> ...`。

## 5. 协作协议（每节课固定 5 步）

1. **原理**：中文 + 用前端熟悉的类比讲清「为什么存在、代价是什么」
2. **契约**：先定 TS `interface` / `zod` schema，不写实现
3. **测试**：先写失败测试（vitest），把验收标准写死
4. **实现**：最小可用切片，讲关键行；**不要一次性甩整个模块**
5. **复盘**：更新 `LEARNING_PLAN.md` 第 7 节 → 追加 `docs/INTERVIEW_QA.md` 本课 3~5 题 → 追加 `docs/SESSION_LOG.md` → `git commit`
   - **commit 规范**：类型用英文缩写（`feat` / `fix` / `docs` / `chore` / `test` / `refactor`），**描述用中文**，如 `feat: 新增 MCP Server 最小实现`、`fix: 修正配置缺失时的错误提示`

## 6. 决策记录（ADR 简表，后续决策继续往下加）

| 日期 | 决策 | 原因 |
|---|---|---|
| 2026-12-27 | 新建独立仓库 `MODULAR-RAG-MCP-SERVER-TS` 做 TS 版，**原 Python 仓库不动** | 学习目的，原仓库可随时对照 |
| 2026-12-27 | 包管理器 pnpm 10.32.1 | 用户指定 |
| 2026-12-27 | 全局 `~/.npmrc` 的 registry 由旧公司内网源改为 `https://registry.npmjs.org/` | 旧地址已失效，安装全部卡死 |
| 2026-12-27 | 只做「必做」课 0~6；Dashboard（课 7）用 React 轻量版；Ragas 换自研指标 | 面试核心优先，拒绝 100% 复刻 |
| 2026-12-27 | `vector_store.backend` 按 spec 3.3.5（原 Python 实现叫 `provider`） | 跟随 spec |
| 2026-12-27 | `rerank` 独立成 section（而不放在 `retrieval.rerank_backend`） | 便于课 4 工厂按 section 路由 |
| 2026-12-27 | 用 `validateSettings(raw)` 代替 `validate_settings(settings)` | zod 是 parse 即校验；职责等价 |
| 2026-12-27 | 测试文件 `config-loading.test.ts` ↔ spec `test_config_loading.py` | TS/vitest 命名约定 |
| 2026-12-27 | 删除所有未实现的占位空目录与 21 个 `.gitkeep`，**目录实现到哪建到哪**（`logs/`、`data/`、`cache/` 等运行时目录由代码需要时自行创建） | 课 0 实际只用到 `src/core`、`src/observability`、`tests/unit`；预建 20+ 空目录纯噪音 |

## 7. 环境注意

- Node **v24.14.0**；`promptfoo`（选做评估）要求 ≥24.15，用到时再升级。
- pnpm 10 默认拦截依赖 build scripts（`esbuild@0.28.2` 被忽略，目前不影响 vitest；报错时 `pnpm approve-builds`）。
- `DEV_SPEC.md` 里 7 个 `✅` 是**原项目**的进度标记，不代表本仓库进度；本仓库进度只看 `LEARNING_PLAN.md` 第 7 节。
