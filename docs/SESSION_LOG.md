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
