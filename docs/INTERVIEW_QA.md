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

<!-- 课 1 起，逐节追加 -->
