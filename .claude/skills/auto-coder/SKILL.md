---
name: auto-coder
description: Autonomous spec-driven development agent for the TypeScript RAG+MCP learning repo. Reads the spec (DEV_SPEC.md + references), picks the next pending lesson from LEARNING_PLAN.md §7 / references/06-schedule.md, writes a failing test first, implements, runs pnpm test / typecheck, and persists progress (progress table + INTERVIEW_QA + SESSION_LOG + 中文 commit). Use when user says "auto code", "自动开发", "自动写代码", "auto dev", "一键开发", "autopilot".
---

# Auto Coder（TypeScript 学习版）

One trigger completes **read spec → find task → test first → code → verify → persist progress**.

Optional modifiers: `auto code 课1` / `auto code E1`（指定任务），或 `--no-commit`（跳过提交）。

> **⚠️ 技术栈：TypeScript + Node 24 ESM + pnpm + vitest + tsup。禁止 python / pip / .venv / pytest。**
>
> ```bash
> pnpm install
> pnpm test                                        # 全部测试
> pnpm test -- tests/unit/config-loading.test.ts   # 单个文件
> pnpm typecheck                                   # tsc --noEmit
> pnpm build                                       # tsup -> dist/index.js
> pnpm dev                                         # tsx src/cli.ts
> ```
> shell 的 cwd 若不在本仓库：`pnpm --dir /abs/path/to/repo ...`

## 进度与真相来源

| 文件 | 作用 |
|---|---|
| `LEARNING_PLAN.md` 第 7 节 | **唯一进度事实来源**（课 0~8 的 ⬜/🔶/✅） |
| `references/06-schedule.md` | 课 0~8 的任务级展开（目标 / 验收 / 测试命令） |
| `DEV_SPEC.md` | 设计与验收标准（**原文为 Python**；替换规则见 `LEARNING_PLAN.md` 第 4 节） |
| `AGENTS.md` | 长期记忆：技术约定、常用命令、决策记录 |

> ⚠️ `DEV_SPEC.md` 里的 `✅` 是**原 Python 项目**的进度，不代表本仓库进度。

## Reference Map

`.claude/skills/auto-coder/references/`（**是原 Python 版 DEV_SPEC 的章节快照**）

| File | Content | When to Read |
|---|---|---|
| `01-overview.md` | 项目定位 | 首次 / 需要背景 |
| `02-features.md` | 特性边界 | 实现功能相关任务 |
| `03-tech-stack.md` | 原技术选型（Python） | 理解原设计时；**TS 选型看 `LEARNING_PLAN.md` §4~§5** |
| `04-testing.md` | TDD 与分层测试原则 | 写测试（命令换成 vitest） |
| `05-architecture.md` | 目录树 / 模块职责 / 数据契约 | 新建或修改模块（`.py` → `.ts`） |
| `06-schedule.md` | **TS 课 0~8 排期** | 每次干活前 |
| `07-future.md` | 未来展望 | 规划 / 取舍 |

**TS 映射**：MarkItDown→`unpdf`、Chroma→`@lancedb/lancedb`、Ragas→自研指标、Streamlit→React、pytest→`vitest`；
`@/` = `src/`；入口 `src/cli.ts`（业务纯函数在 `src/main.ts`）。

---

### 1. Sync Spec

- 读 `LEARNING_PLAN.md` 第 7 节 + `references/06-schedule.md`，确定本课状态与下一课。
- **不需要**跑 `scripts/sync_spec.py`（原 Python 工具；仅当 `DEV_SPEC.md` 更新后想重建 references 时可用 `python3 .claude/skills/auto-coder/scripts/sync_spec.py`）。

Task markers：

| Marker | Status |
|---|---|
| `⬜` | Not started |
| `🔶` | In progress |
| `✅` | Completed |

### 2. Find Task

取第一个 `🔶`，否则第一个 `⬜`；用户指定了任务就直接用。
先做前提检查（相关文件是否存在）；不满足就告警并继续，**只有目标任务被阻塞时才停**。

### 3. Implement

1. 读相关 spec：`05-architecture.md`（结构）、`04-testing.md`（测试）、`02-features.md` + `DEV_SPEC.md` 里对应任务（如 `E1`）。
2. 抽出：输入 / 输出、数据契约、文件清单、验收标准。
3. 先写计划（要创建/修改哪些文件）。
4. **先写失败测试**（vitest），再写实现。TS 项目规则：
   - 配置只经 `src/core/settings.ts`（zod schema），**禁止直接读 `config/settings.yaml`**
   - 日志写 **stderr**（stdout 留给 MCP 的 JSON-RPC）
   - import 用 `@/` 别名（`tsconfig.paths` + `vitest.resolve.alias` 两处已配，改动要同步）
   - 新增依赖必须 `pnpm add`，并在 commit 里说明理由
5. 自检：`pnpm typecheck`。

### 4. Test & Auto-Fix

```
Round 0..2:
  pnpm test -- <相关测试文件>（或 pnpm test）
  pass → step 5
  fail → 分析报错 → 最小修复 → 重跑
Round 3 仍失败 → STOP，输出失败报告
```

### 5. Persist

1. `LEARNING_PLAN.md` 第 7 节：本课 `⬜/🔶` → `✅`，写上产出文件与复盘
2. `references/06-schedule.md`：同步本课状态
3. `docs/INTERVIEW_QA.md`：追加本课 3~5 题（答案落到自己的代码）
4. `docs/lessons/lesson-XX.md`：原理 + 代码位置（行号）+ 面试题速览
5. `docs/SESSION_LOG.md`：追加一条（做了什么 / 结论 / 下一步）
6. commit：**类型用英文缩写、描述用中文**（`feat: ...` / `fix: ...` / `docs: ...`）

然后输出摘要并询问：

```
✅ [课 1] MCP 最小 Server — done
   Files: src/mcp_server/server.ts, tests/e2e/mcp-client.test.ts
   Tests: pnpm test → 12 passed
   Commit: feat: 实现 MCP 最小 Server（对应 E1~E3）

   "commit" → git add + commit
   "skip"   → end
   "next"   → commit + 开始下一课
```
