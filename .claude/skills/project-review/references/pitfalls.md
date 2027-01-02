# 实践踩坑与解法库（面试素材 · TypeScript 版）

> **这份文件是「踩坑」的单一事实源**：`project-review/question_bank.md` 的附录、`interview-prep/references/project_knowledge.md` 模块十、
> `report_template.md` 的「讲一个你踩过的坑」、`resume-writer` 的亮点 11 都引用这里的条目。
>
> 每条 = **现象（怎么发现的）→ 根因 → 修法 → 一句话讲法（面试怎么说）→ 对应题号**。
> 全部来自本仓库真实开发过程（`docs/SESSION_LOG.md` 会话 1~18、`AGENTS.md` §6 ADR 表、`docs/lessons/lesson-0X.md` 的复盘章节）。
> **「讲一个你踩过的坑」的高分公式**：现象具体（有日志/数字）→ 根因是机制而不是疏忽 → 修法带回归测试 → 收尾说一句「所以我后来怎么防」。

## A 组 · 环境与工程（课 0~1）

| ID | 现象 | 根因 | 修法 | 对应题号 | 一句话讲法 |
|---|---|---|---|---|---|
| P-01 | `pnpm install` 全部卡死 | 全局 `~/.npmrc` 的 registry 还指向已失效的公司内网源 | 改回 `https://registry.npmjs.org/` | 1-04 | 「装不上先怀疑环境：registry 是内网失效源」 |
| P-02 | tsc 报 `ToolResult` 不能赋给 SDK handler 返回类型 | SDK 的 `CallToolResult` 是**带 index signature** 的结果对象，接口类型赋不过去 | `server.ts` 显式映射一层，只透出 `content / structuredContent / isError` | 4-01 | 「SDK 的类型比我的接口宽，就在边界处做一次显式映射」 |
| P-03 | 测试里 `result.content` 报 `unknown` | `client.callTool()` 返回**联合类型**（标准 ContentBlock 形状 \| 旧版 `toolResult` 形状） | 先按标准形状收窄再断言 | 4-01 | 「联合类型先收窄再断言，别用 as 蒙过去」 |
| P-04 | 手工冒烟「Server 没输出」 | shell 里拼 JSON 引号拼坏了（不是 Server 挂了） | 用文件喂 stdin；约定「空输出先在引号上找原因」 | 4-03 | 「排障顺序：先证伪自己的测试方法」 |
| P-05 | pnpm 10 提示 esbuild 的 build script 被忽略 | pnpm 10 默认拦截依赖的安装脚本 | 目前不影响 vitest；真要跑就 `pnpm approve-builds` | 8-01 | 「pnpm 10 的默认安全策略，别一上来就 `--force`」 |

## B 组 · Libs 可插拔层（课 2）

| ID | 现象 | 根因 | 修法 | 对应题号 | 一句话讲法 |
|---|---|---|---|---|---|
| P-06 | tsc `TS2561: … 'maxTokens' … did you mean 'max_tokens'?` | 库层参数名与 `config/settings.yaml` 命名不一致 | 定死约定：**Libs 参数名与 settings 同名 snake_case**（函数名仍 camelCase） | 5-05 | 「同一概念不许有两个名字，编译器帮我抓过一次」 |
| P-07 | 只改 `settings.yaml`，4 处测试连带变红（config-loading / llm / embedding / splitter factory） | 测试拿「真实配置」当输入，模板一改断言就碎 | 引入 `settings.local.yaml` 本地覆盖（gitignore）+ 测试**只断言「按配置路由/透传」**，不断言具体取值 | 5-06 | 「测试依赖了配置的**取值**，那配置一改就是一片红」 |
| P-08 | cross-encoder 离线加载失败 / 走了错误镜像 | transformers.js 的 `env.remoteHost` **不读任何环境变量**（`HF_ENDPOINT` 也不认） | 镜像必须显式传 `endpoint`；另给 `localModelPath` 支持离线 | 3C-03 | 「库文档说读 env、源码说不读 —— 我读了源码」 |
| P-09 | cross-encoder 冷启动 8.59s；默认模型 ~90MB | 默认 `dtype: fp32` + 联网下载 | 改 `dtype:'q8'`（~23MB）+ 权重落 `data/models/`，**实测离线 112ms** | 3C-03 | 「8.59s → 112ms：量化 + 本地权重」 |
| P-10 | `pnpm test` 要联网、要花钱、慢 | 真机测试混在默认套件里 | 一律 `describe.skipIf(!process.env.RUN_*_TESTS)` 门控（MODEL / LLM / EMBEDDING / MCP_QUERY / MCP_CORPUS / EVAL） | 8-01 | 「默认套件必须秒过、离线、不花钱；真机单列」 |
| P-11 | embedding 真机断言用 `toEqual` 必红 | bge-m3 同文本两次调用有 **~3e-4 元素级抖动**（batch 3→1、服务端浮点顺序） | 断言改成「几乎同向」：`cosine > 0.999` | 2D-01 | 「向量断言不该逐元素比，比方向；抖动是真实存在的」 |
| P-12 | DeepSeek 调 embedding 直接 404；本机没 ollama/docker | DeepSeek 官方**没有** embeddings 接口 | 用 `provider: openai` + `base_url`（硅基流动，`BAAI/bge-m3` 1024 维）零改码接入 | 5-04 | 「OpenAI 兼容协议就是最大的适配器」 |
| P-13 | 本地 `qwen3:32b` 一条问题 25s，正文还被截断 | 思考模式把 `num_predict` 吃满（`message.thinking` 一大段） | `llm.think: false` 写进 `/api/chat` **顶层**（不是 options），**没配就不发这个键** → 25s **→ 2s** | 3C-04 | 「思考型模型烧的是输出预算；默认不能改所有模型的行为，所以做成可选键」 |
| P-14 | vision 调用返回 `content` 空串 | `max_tokens: 512` 被思考吃光（`completionTokens=512`、正文仅 85 字或空） | 抬到 2048（实测 680 tokens / 149 字完整）；空内容仍按「Vision 返回空」降级 | 2C-02 | 「空返回先看 token 预算，不是先怀疑模型」 |

## C 组 · 摄取流水线（课 3）

| ID | 现象 | 根因 | 修法 | 对应题号 | 一句话讲法 |
|---|---|---|---|---|---|
| P-15 | 切出来的 chunk 与 Python 版对不上：`\n# ` 分不开、代码块被切成两半 | `@langchain/textsplitters` 的 **JS 版**把分隔符当**字面量**（Python 版可是正则），且 Markdown 分隔符表**不含 `"\n# "`**、**没有围栏意识** | 自己补 `'\n# '` + 代码块用**占位符先藏后放**；并把「含代码块的 chunk 允许超 chunk_size」写成契约例外 + 测试钉住 | 2B-01 | 「同一个库的 Python 和 JS 实现不一样 —— 我读了安装版本的源码 + 做了最小实验」 |
| P-16 | 往 3 维表写 2 维向量**不报错**，读回 `[1,0,null]`，等查询才炸 | LanceDB 维度不一致会**静默 pad null** | 从 `table.schema()` 解析 `FixedSizeList[n]` 记住维度，写前 `validateRecords` 拦截（测试断言「报错 + count 不变」） | 5-04 / 2D-05 | 「向量库不校验维度是把炸弹埋到查询期」 |
| P-17 | 语料里带 `__proto__` 的词，写完读回就没了 | **zod 4.6.7 的 `z.record` 会丢掉 `__proto__` 键**（内部赋值触发了原型 setter） | `terms` 校验改走 `Object.entries` + `Object.fromEntries` 重建 | 8-02 | 「序列化最容易悄悄丢键；代码文档里真的有 `__proto__` 这个词」 |
| P-18 | BM25 索引偶发 `Unexpected end of JSON input` | 直接写目标文件，写到一半崩溃 = 半截 JSON | **tmp + rename 原子写**；`load` 用 zod 校验、坏数据抛 `LibsError`（带集合名与路径） | 9-04 | 「原子写不是洁癖：append-only 的索引文件必须能承受中途崩溃」 |
| P-19 | 「半成功」的库最难查：向量写了、metadata 只写了一半 | 边转换边写，中途抛错就留脏数据 | metadata **先全部压平转换再写**；写入前统一 `validateRecords` | 2D-05 | 「要么不写，要么一次写干净 —— 半成功比失败更难排查」 |
| P-20 | Vision 真机测试被服务端 400 拒 | 门控夹具里那张 1×1 PNG 的 **IDAT 校验和算错了**（`zlib.decompress` 报 `incorrect data check`） | 按 PNG 规范现算一张合法 1×1 PNG（`tests/fixtures/pdf_factory.ts` 同思路） | 2C-02 | 「门控测试默认不跑，坏夹具能躺很久；判据要指向真实错误码」 |
| P-21 | 浏览器上传**永远 400「落盘路径越界」** | 配置写的是 `./data/uploads`，`join` 把开头 `./` 规范化掉 → `finalPath.startsWith(dir)` 恒为 false | 构造里 `resolve(dir)` 统一绝对路径，校验收紧为 **`dirname(finalPath) === dir`**（`startsWith` 对同前缀兄弟目录也会放行，本来就不够严） | 2E-02 / 6-04 | 「`startsWith` 判越界是经典错法；而且 `./` 会被规范化掉」 |
| P-22 | 上面这个 bug 单测全绿、只有真机烟测照出来 | 单测用的都是 `mkdtempSync` 的**绝对路径**，配置形态（相对路径）没被覆盖 | 加回归用例，并把教训写进 lesson-08：**真机烟测照的是「配置形态」的差异** | 8-01 | 「真机跑一遍不是形式主义：它照的是配置形态」 |

## D 组 · 检索链路（课 4）

| ID | 现象 | 根因 | 修法 | 对应题号 | 一句话讲法 |
|---|---|---|---|---|---|
| P-23 | 小语料上 BM25 打分「反了」：含关键词的 chunk 反而被扣分 | spec 原式 `ln((N−df+0.5)/(df+0.5))` 在 **`df > N/2` 时为负**（小语料几乎必然） | **只改打分侧**换 Lucene 恒正版 `ln(1+(N−df+0.5)/(df+0.5))`；索引格式与 `idf` 字段不动（课 3 契约测试钉着原式的确切数值与负值） | 2D-04 / 3B-02 | 「公式是契约，但契约会咬人：改打分不改格式，把破坏面控制在一处」 |
| P-24 | 一路检索挂掉导致整次查询 500 | 用 `Promise.all` 编排两路 | **`Promise.allSettled`** + 单路降级（丢那一路，warn）；两路都失败才抛 `LibsError`（消息带两侧错因） | 3B-03 | 「降级是编排层的职责，`all` 是一崩全崩」 |
| P-25 | 过滤掉第一名后返回空结果 | 过滤放在「截断之后」 | 固定顺序：**融合 → metadata 过滤 → 截断**（加测试钉住这个顺序） | 3C-01 | 「顺序错一步，选择性高的过滤就白返空」 |
| P-26 | Query trace 的瀑布图上，sparse 的父 span 认成了 dense | 父子 span 若用**实例级栈**：`dense` 压栈后 await，`sparse` 压栈时栈顶已是 dense | 改 **`AsyncLocalStorage`**（`node:async_hooks`），挂在异步上下文上天然并行安全；`measure()` 签名不变，20+ 调用方零改动 | 6-02 | 「栈是单点的，并行就错；这也是 OpenTelemetry JS 的做法」 |
| P-27 | 本地 LLM 精排一次 47s（30GB 权重冷加载），把整次查询拖死 | 精排串在用户请求路径上，没有超时与兜底 | `CoreReranker` 加 `timeoutMs` + **失败/超时都回退融合顺序**并标 `fallback: true` + warn；对迟到 promise 挂 `catch`（否则 unhandledRejection） | 3C-02 / 3C-04 | 「外挂在请求路径上的模型必须有超时和降级，而且降级要能被看见」 |
| P-28 | 想过要不要顺手实现 `weighted_sum` 融合 | 没数据支撑的算法分支 | **不写**：`fusion_algorithm` 只实现 `rrf`，配别的值 fail-fast 抛错 | 3B-02 | 「没实现的分支静默降级 = 骗调用方；没数据支撑就先不做」 |

## E 组 · MCP · 可观测 · 评估（课 5~7）

| ID | 现象 | 根因 | 修法 | 对应题号 | 一句话讲法 |
|---|---|---|---|---|---|
| P-29 | Client 连上就断、`JSON.parse` 报错 | 有日志/banner 写到了 **stdout**（那是协议帧通道） | banner 与 logger 全部走 stderr；再加一条 e2e 用**裸 JSON-RPC** 喂 stdin，断言 stdout 纯净 + 未知方法 `-32601` | 4-03 | 「stdout 是协议帧，混一行日志就断会话；规矩要靠测试守住」 |
| P-30 | 并发时 A 请求的阶段被记到 B 的 trace 上 | 把 `TraceContext` 做成**全局单例** | 显式传参（每个入口自己 new 一个）；父子关系再交给 `AsyncLocalStorage` | 6-01 | 「请求级上下文不能是全局单例 —— 显式传参是最省的并发安全」 |
| P-31 | 并发首个请求造出了**两套**客户端 | 懒加载若「缓存结果」，两个并发请求都会各自构建一次 | `createLazyProvider` **缓存 promise**（失败也缓存，不反复重试慢初始化） | 4-04 / 5-06 | 「懒加载要缓存 promise，不是缓存结果」 |
| P-32 | 线上出事想查，发现**没有那条 trace** | 早期只有 `--verbose` 才创建 TraceContext | trace **始终创建**，落不落盘由 collector 按配置决定；`--verbose` 只决定要不要打 stderr | 6-01 | 「trace 的开关不该和『用户要不要看』绑在一起」 |
| P-33 | 磁盘写满 / trace 目录没权限时，检索接口变 `-32603` | 可观测性写盘失败被当成业务失败抛出 | `TraceCollector` **旁路**：内部 catch 一切 → warn → 返回 false，永不抛；`WeakSet` 幂等、`trace_enabled:false` 一条不写 | 6-01 | 「可观测性不能成为故障源：它挂了，业务照跑」 |
| P-34 | `pnpm evaluate` 跑一次要十几分钟 | 本地 `settings.local.yaml` 开着 `use_llm`（课 3 真机验证留下的），16s/次 LLM 拖死摄取 | 评估用**临时 settings 文件**把 `ingestion.*.use_llm` 关掉（评估语料不需要精炼） | 7-05 | 「评估要快才有意义，慢到没人跑就等于没有」 |
| P-35 | 一改 `chunk_size`，golden set 报「命中率 0」 | chunk id 含内容哈希 → 改参数全变；把 id 写死等于「调参即全红」 | **双轨 ground truth**：`expected_chunk_ids` ∪ `expected_sources`（文件名），在 `EvalRunner` 里投影，不动 `EvalCase` 契约 | 7-04 / 7-05 | 「ground truth 要选**不会被参数漂移**的锚点」 |
| P-36 | 配了阈值却「默认通过」 | 报告里根本没有那个指标 → 阈值检查读不到值 | `evaluateThresholds` 纯函数：**`missing` 即不通过**（配了阈值就等于闸门，不能默认放行） | 7-05 | 「闸门没关上比没闸门更危险」 |

## F 组 · Dashboard / 前端 / 本地模型（课 8）

| ID | 现象 | 根因 | 修法 | 对应题号 | 一句话讲法 |
|---|---|---|---|---|---|
| P-37 | 用户报「**切路由后进度条消失**」 | 任务状态放组件 `useState` + 轮询在 `useEffect` → 切路由=卸载，状态和定时器一起没 | 状态搬到**模块单例 `jobStore`** + `useSyncExternalStore`；`getSnapshot()` 引用必须稳定（否则死循环）、generation 守卫丢弃迟到响应、`sessionStorage` 记 `job_id` 支持刷新接上 | 6-04 | 「任务生命周期比页面渲染长，就不该住在组件里」 |
| P-38 | 用户报「上传**默认进 docs** 且没得选」 | `useState('docs')` 默认值写死 + 集合选择器只长在另一张卡片里 | 默认值**不写死**（`''` → 加载后取第一个已有集合兜一次，`defaultedRef` 防重复兜）；抽 `CollectionPicker` 两张卡片共用 state；空则禁用提交 | 6-04 | 「默认值不该产生看不见的副作用」 |
| P-39 | Query 追踪页 Sparse 召回**永远是 0** | 存储形态不对称：dense 全表一张；sparse 每集合一个文件，而 `collection` 是可选参数 → 不传就跳过 | `listCollections()` + `retrieveAll()` fan-out，**按名次 RRF 合并**（跨集合 BM25 分数量纲不可比）；并补 `sparse.skip{reason}` 四档让空因可见 | 3B-01 / 6-06 | 「**可观测性缺失把这个真 bug 伪装成了正常现象** —— 这才是我补 reason 的原因」 |
| P-40 | 追踪页只能看到 `chunk_id`，看不出是哪个文件 | trace 里只有 id（快照只存 id+score，jsonl 不该膨胀） | 新增轻量反查 `GET /api/chunks/resolve?ids=…`（`chunk_id` 第一段 = `doc_id` → 查历史拿 `file_path`），不取正文 | 6-04 | 「别把展示需要塞进 append-only 的 trace，也别为拿文件名去拉整篇正文」 |
| P-41 | 浏览器上传方案纠结：`multipart` 没人解析、base64 体积 +33% | Node 无内置 multipart 解析器；base64 JSON 体积膨胀 | 用**原始字节流**：`POST /api/uploads?filename=x.pdf`，body 就是 `File`；零依赖 + 流式 | 2E-02 / 6-04 | 「没有解析器就不要引入协议，字节流 + 内容寻址更简单」 |
| P-42 | `ollama pull` 一直失败：`redirect target not allowed … 198.18.0.58` | 系统代理是 Clash **fake-IP 模式**，Ollama 的 SSRF 校验把映射地址判成内网 | 起一个**走 HTTP 代理的临时 `ollama serve`**（另给 `OLLAMA_HOST`）用 `/api/pull` 拉；模型目录与主实例共享 | （环境类，可挂 2D-01） | 「代理要挂在 server 进程上，CLI 只是把请求发给 server」 |
| P-43 | 切本地模型后，本地集合被「跳过」、云端向量被污染 | 两个 embedding（云端 bge-m3 / 本地 bge-m3）**不能混在一张 LanceDB 表**；`ingestion_history` 的幂等键是文件 hash → 本地会直接 skip | 独立配置档 `config/settings.ollama.yaml` + 独立数据根 `data/local/` | 5-06 | 「换了 embedding 就等于换了向量空间，数据必须物理隔离」 |
| P-44 | `pnpm test` 之后仓库里多了 `data/`、`logs/` 垃圾 | 测试用了配置里的默认相对路径 | 测试里的 sqlite / bm25 / images / trace 路径**一律指 `os.tmpdir()`** | 8-01 | 「测试必须 hermetic：不该在仓库里留痕」 |

---

## 怎么用这份文件

1. **复习时**：做到某道题，先看它「对应题号」列有没有挂坑 → 有就顺手记；老师会追问「这个坑你当时怎么发现的」。
2. **面试前**：只背下面 **Top 6**（时间不够就背这 6 条，每条都能讲 60~90 秒）。
3. **被问「你遇到过最难的问题」**：从 P-39（稀疏路 0 命中 + 可观测性缺失）或 P-21（`startsWith` 越界误判）或 P-17（zod 丢 `__proto__`）里挑一个讲完整 STAR。

### Top 6 必背（按「能讲出机制」排序）

| 排名 | ID | 一句话 | 为什么值得讲 |
|---|---|---|---|
| 1 | **P-39** | 稀疏路恒 0 = 存储形态不对称；**可观测性缺失把 bug 伪装成正常** | 有「真 bug → 真根因 → 真修法 → 顺手补可观测性」的完整叙事 |
| 2 | **P-26** | 并行 span 的父认错 → `AsyncLocalStorage` | 能直接引出「为什么不用栈」「OTel 也这么做」 |
| 3 | **P-15** | 同一个切分库的 Python / JS 实现不同 | 证明「我读了源码 + 做最小实验，而不是信文档」 |
| 4 | **P-21** | `startsWith` 判越界 + `./` 规范化 | 安全 + 路径处理 + 「单测照不出配置形态」 |
| 5 | **P-17** | zod `z.record` 丢 `__proto__` | 冷门但硬，能讲「序列化会悄悄丢键」 |
| 6 | **P-27** | 外挂在请求路径上的 LLM 必须有 timeout + fallback | 生产思维：降级要能被看见（`fallback: true`） |

### 已知上限（不是坑，但被追问时要主动说）

- metadata 过滤**没下推**（融合后才过滤）→ 选择性极高时会不足 `top_k`；
- 逐 chunk 差量**没做**（改一行要重算整篇 embedding）；
- v1 **不清理孤儿块**（chunk id 变了老块留在库里）；
- `JobRegistry` 重启丢历史、trace jsonl **不轮转**、`web/dist` ~1.1MB 未分包、Dashboard **无鉴权**（靠只绑 `127.0.0.1`）；
- E6 多模态返回（base64 图片）**明确不做**。





