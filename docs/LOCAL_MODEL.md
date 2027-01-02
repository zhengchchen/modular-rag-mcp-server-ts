# 本地模型闭环（Ollama）— 不联网、不花钱把整条链路跑通

> 目的：用**本机 Ollama** 替代云端 LLM / Embedding，把「摄取 → 检索 → MCP 工具 → 评估」整条链路在本地跑一遍。
> 用到的都是课 2 就写好的 `ollama` provider（`src/libs/llm/ollama_llm.ts`、`src/libs/embedding/ollama_embedding.ts`），**零改码**，只换配置。
>
> 配套配置档：`config/settings.ollama.yaml`（入库，不含凭据）。

## 1. 需要什么

| 项 | 值 | 说明 |
|---|---|---|
| Ollama | ≥ 0.12（本机 0.40.26，`/usr/local/bin/ollama`） | Ollama.app 启动后监听 `127.0.0.1:11434` |
| Embedding 模型 | `bge-m3`（1.16 GB，**1024 维**） | 与云端那套 `BAAI/bge-m3` 同模型，维度一致 |
| LLM | `qwen3:32b`（20 GB，Q4_K_M） | 给 LLM rerank / 精炼 / 元数据 / LLM-as-judge 用。**它是思考型模型** → 配置里必须配 `llm.think: false`（见下） |

```bash
ollama list                                # 看已装模型
curl -s http://localhost:11434/api/tags    # 服务活着吗
```

### 1.1 思考型模型（qwen3 / deepseek-r1）必须关思考

同一条问题（「用一句话说什么是 BM25」）在本机实测：

| 配置 | 耗时 | 现象 |
|---|---|---|
| 默认（思考开） | **25 s** | `message.thinking` 一大段，**思考把 `num_predict` 吃满** → `content` 被截断/甚至为空 |
| `think: false` | **2 s** | `eval_count=27`，`content` 干净 |

所以 `config/settings.ollama.yaml` 里写了 `llm.think: false`
（对应 Ollama `/api/chat` 的**顶层**参数 `think`，不是 `options` 里）。

规则：**不配就不发这个键** → 非思考型模型（qwen2.5、llama3 等）行为完全不变。
本项目所有 LLM 调用点（精炼 / 元数据 / 精排 JSON / LLM-as-judge）都要「快 + 能被 JSON.parse 解析」，
思考模式对它们只有坏处（尤其精排——等你想完，检索早就超时回退了）。

### 1.2 这条链路里**到底哪几步在调真模型**

| 阶段（摄取） | 调模型？ | 本地档用什么 | 云端档用什么 |
|---|---|---|---|
| integrity（SHA256 幂等） | ❌ | 纯计算 | — |
| load（unpdf 解析 PDF / 图片落盘） | ❌ | 本地库 | — |
| split（递归切分 + 代码块占位） | ❌ | `@langchain/textsplitters` | — |
| transform · `chunk_refiner` | ⚙️ `use_llm` | qwen3:32b（**默认关**） | deepseek-flash（开） |
| transform · `metadata_enricher` | ⚙️ `use_llm` | qwen3:32b（**默认关**） | deepseek-flash（开） |
| transform · `image_captioner` | ⚙️ `image_captioning.enabled` | 无（没装 VL 模型，**关**） | deepseek-flash vision（开） |
| encode · **dense embedding** | ✅ **必用** | bge-m3（ollama） | BAAI/bge-m3（siliconflow） |
| encode · sparse（BM25 词频） | ❌ | 自研 tokenizer | — |
| store（LanceDB / BM25 / 图片索引） | ❌ | 本地 | — |

检索侧（`pnpm query` / MCP 工具 / Dashboard 查）：
`rerank.backend=llm` → qwen3:32b（可 `--no-rerank` 关掉）；评估侧 `llm_judge` 默认关。

> 一句话：**上传/摄取的必需路径上只有 embedding 一个真模型**（bge-m3）；
> LLM 精炼、元数据、图片描述、精排、LLM-as-judge 全是**开关型**的，代价是「每个 chunk 一次 chat」。
> 这也是为什么 `createIngestionPipeline` 只在 `use_llm` 为真时才去造 LLM 客户端 ——
> 默认配置下**不装 LLM 也能摄取**。

## 2. 拉模型时踩到的坑：Clash fake-IP 让 ollama 的 SSRF 保护拒收

现象：`ollama pull bge-m3` 永远停在 `pulling manifest`，然后失败：

```
redirect target not allowed: ...r2.cloudflarestorage.com resolves to non-public 198.18.0.58
```

原因链（一句话版）：模型 blob 由 `registry.ollama.ai` **302 重定向**到 Cloudflare R2；本机 Clash 的 **fake-IP**
模式把域名解析成 `198.18.0.0/15`（保留网段），而 ollama 对**重定向目标**做了 SSRF 校验，认定它是内网地址 → 拒绝。

三种解法（任选）：

1. **让 ollama 服务端走 HTTP 代理**（本次采用，最省事）：
   ```bash
   # 起一个走代理的临时 server（换端口 11499；模型目录 ~/.ollama/models 与 11434 共享）
   OLLAMA_HOST=127.0.0.1:11499 \
   HTTPS_PROXY=http://127.0.0.1:7897 HTTP_PROXY=http://127.0.0.1:7897 \
   NO_PROXY=localhost,127.0.0.1 \
   ollama serve &

   curl -s -X POST http://127.0.0.1:11499/api/pull -d '{"model":"bge-m3"}'
   curl -s -X POST http://127.0.0.1:11499/api/pull -d '{"model":"qwen2.5:7b"}'
   ```
   > 关键点：真正下载的是 **server 进程**（`ollama pull` 只是把请求发给它），所以代理必须挂在 server 上；
   > 给 CLI 挂 `HTTPS_PROXY` 没用。拉完两个端口都能看到模型，业务代码照常连 `localhost:11434`。
2. 把 Clash 的 DNS 模式从 `fake-ip` 改成 `redir-host`（或把 `registry.ollama.ai` / `*.r2.cloudflarestorage.com`
   加进 fake-ip-filter），让域名解析出真实公网 IP。
3. 手动下 GGUF 再用 `ollama create -f Modelfile` 导入（离线友好，但要自己找权重）。

## 3. 配置档 `config/settings.ollama.yaml`

和云端模板 `config/settings.yaml` 只有三处**故意不同**：

| 项 | 云端模板 | 本地档 | 为什么 |
|---|---|---|---|
| `llm` / `embedding` | `provider: openai` + key | `provider: ollama` + `base_url: http://localhost:11434` | 本地服务不要 api_key |
| 落盘路径 | `./data/...`、`./logs/traces.jsonl` | `./data/local/...`、`./logs/traces.local.jsonl` | **两套 embedding 不能混在一张 LanceDB 表里**；`ingestion_history.db` 也分开（幂等键按文件 hash，混用会互相 skip） |
| 集合名 | `corpus` / `golden` | `local` | 同上 |

其它说明：

- `embedding.dimensions: 1024` 与 bge-m3 对齐（LanceDB 建表时记住维度、写前校验，不一致直接报错而不是静默 pad）。
- `llm.think: false`：qwen3 是思考型模型，不关思考会慢一个量级（见 1.1）。
- `rerank.backend: llm`：本地跑 LLM 精排不要钱；输出解析失败会**自动回退融合排序**并标 `fallback=true`（课 4 D6）。
  只看 RRF 融合顺序：`--no-rerank`，或把 `backend` 改 `none`。
- `ingestion.chunk_refiner.use_llm` / `metadata_enricher.use_llm` 默认 `false`：**每个 chunk 一次 chat**，
  32B 模型上精炼一次要十几到几十秒（见 4.1 实测）；想试就改 `true`，先拿 1~2 个小文件喂。
- `vision` 段整段注释掉了：Ollama 有 OpenAI 兼容端点，想试图片描述就打开注释
  （`provider: openai` + `base_url: http://localhost:11434/v1` + `api_key: ollama` 占位，再 pull 一个 VL 模型）。
- **不需要** `config/settings.ollama.local.yaml`：`loadSettings('config/settings.ollama.yaml')` 只合并同名的
  `*.local.yaml`，所以这份本地档和你原来的云端凭据（`config/settings.local.yaml`）互不干扰。

## 4. 四条验证命令（就是闭环本身）

```bash
# ① 摄取（embedding 走本地 bge-m3；docs/lessons 8 篇 → 110 chunk）
pnpm ingest --settings config/settings.ollama.yaml --collection local --path docs/lessons

# ② 检索：只看「dense + BM25 + RRF」这一段（不调 LLM）
pnpm query --settings config/settings.ollama.yaml --collection local \
  --query "BM25 打分公式里的 k1 和 b 分别控制什么" --top-k 3 --no-rerank --verbose

# ③ 检索：加上 LLM 精排（profile 默认 backend=llm）
pnpm query --settings config/settings.ollama.yaml --collection local \
  --query "为什么 MCP 的日志必须写 stderr 而不能写 stdout" --top-k 3 --verbose

# ④ 评估：真实 golden set（13 条）+ 阈值门控
pnpm evaluate --settings config/settings.ollama.yaml --collection local \
  --test-set tests/fixtures/golden_test_set.real.json --verbose

# P.S. MCP Server 也用这份配置（stdio 的 argv[2] 就是配置路径）
pnpm dev config/settings.ollama.yaml
```

### 4.1 本机实测（2027-01-02，Apple M3 Max / 64 GB）

| 步骤 | 结果 |
|---|---|
| 冒烟 `POST /api/embed`（bge-m3） | 2 条文本 → 2×**1024** 维，`cos(q1,q2)=0.3368`，冷加载 0.96s |
| `pnpm ingest`（docs/lessons，8 篇） | **110 chunk**；lesson-07 单文件 17 chunk / **688 ms**；再跑一遍 → `成功 1 / 跳过 7`（幂等生效） |
| `pnpm query --no-rerank` | 3 条命中，总 **80 ms**（`dense.embed` 67ms / `sparse.load` 16ms / `sparse.fetch` 12ms / `fusion` 0ms）；rank1 = `lesson-04.md`（讲 k1/b 那课） |
| `pnpm query`（LLM 精排） | `rerank_backend: "llm"`、`fallback: false`、**14.8 s**（`rerank.rank` 14.76s = 首次加载 4.7GB 权重 + 生成排序 JSON）；rank1 = `lesson-00.md`（含「为什么日志走 stderr」），score 1.0 |
| MCP stdio（`node --import tsx src/cli.ts config/settings.ollama.yaml`） | `tools/list` 3 个工具；`query_knowledge_hub` → `status: ok` + `trace_id` + 3 条 citation；`list_collections` → `local：8 篇 / 110 片段`；`get_document_summary`（传 citation 的 chunk_id）→ 摘要/标签正常 |
| `pnpm evaluate`（13 条 golden set，**`rerank=llm`**） | `hit_rate=0.9231` / `mrr=0.8333` / **`ndcg=0.8260`** → **阈值门控未通过**（退出码 1，差在 ndcg < 0.85）；`eval.retrieve` 总 150.9s（13 条，`rerank.rank` 占 150.6s） |
| `pnpm evaluate --no-rerank`（同语料，只看 RRF 融合） | `hit_rate=1.0000` / `mrr=0.8590` / **`ndcg=0.8557`** → **通过**（退出码 0） |
| trace 落盘 | `logs/traces.local.jsonl`（每次 query 一行，含父子 span 与 `rerank.rank`） |

> 观感：**瓶颈只在 LLM 精排**（7B 生成排序 JSON ≈ 10~15s/次）；dense + sparse 两路加起来不到 100ms。
> 这正好是面试可讲的点：为什么 Rerank 放在链路最后、为什么它必须有超时回退 —— 它是整条链路里最贵的一步。
>
> 另外一个**很值得讲的现象**：本地 7B 精排把 ndcg 从 `0.8557` **拉低**到 `0.8260`（hit_rate 1.0 → 0.9231）。
> 也就是说「加了 rerank 一定更好」是错的 —— 小模型重排会打乱本来对的顺序。
> 这正是课 7 阈值门控存在的意义：**指标掉了要让 CI/脚本红，而不是靠感觉上线**；
> 也说明 reranker 该按语料评估后再决定（云端那次融合顺序 hit_rate 1.0 / mrr 0.9038 / ndcg 0.9010）。

### 4.2 换成 `qwen3:32b`（+ `think: false`）后的实测（2027-01-02，Apple M3 Max / 64 GB）

`llama-server print_timing`：`n_gen = 377, tg = 14.97 t/s` —— 32B Q4 的生成速度约 **15 tok/s**，这是所有数字的源头。

| 场景 | 结果 |
|---|---|
| 一条短问题（`/api/chat`，思考开） | **25 s**，`message.thinking` 一大段、正文被 `num_predict` 截断 |
| 同一问题 `think: false` | **2 s**，`eval_count=27`，`content` 干净 |
| `pnpm query`（LLM 精排，冷启动） | `rerank_backend: llm`、`fallback: false`；总 **47.0 s**（`rerank.rank` 46.8 s，含加载 30 GB 权重）；`dense.embed` 141 ms |
| `pnpm ingest`（**关**精炼/元数据，8 chunk 的 `lesson-00.md`） | **0.42 s**（`dense_encoder` 313 ms / `bm25_upsert` 3 ms） |
| `pnpm ingest`（**开**精炼 + 元数据，同一文件 8 chunk） | **255.0 s**：`chunk_refiner` **175.9 s**（8 次 chat，0 回退 ≈ 22 s/chunk）、`metadata_enricher` **78.8 s**（8 次 ≈ 10 s/chunk）、`encode` 316 ms；`chunk_count` 与关着时一致（8） |

> 两条结论（面试可讲）：
> 1. **冷启动 >> 推理**：30 GB 权重加载一次要几十秒，所以「本地模型」要想好用必须**常驻**（`ollama ps` 里 keep-alive）；
> 2. **输出长度决定成本**：精炼要「吐整段正文」（输出 ≈ 输入长度）→ 22 s/chunk；元数据只吐一行 JSON → 10 s/chunk；
>    精排要吐 10 条分数 → 冷启动那一次 46 s。**同一个模型，不同的输出形状差 10 倍**。
>    所以 `use_llm` 默认关不是保守，是「默认必须快」。

## 5. 想再往前走一步

- **LLM 精炼 / 元数据增强**：`ingestion.chunk_refiner.use_llm` 与 `metadata_enricher.use_llm` 改 `true`，先拿 1~2 个小文件试
  （32B 上精炼 ≈ 22 s/chunk，见 4.2）；解析失败会退化成规则版（各 chunk 的 metadata 里能看到标记）。
- **LLM-as-judge**：`evaluation.backends: [custom_metrics, llm_judge]` → 多一个 `context_precision`（每条样本一次 chat）。
- **多模态**：pull 一个 VL 模型 + 打开 `vision` 段 + `ingestion.image_captioning.enabled: true`（图片按 data URI 走 Ollama 的 `/v1`）。
- **换/加本地模型**：`llm.model` 直接改名字即可（`ollama list` 里有的都行）；
  用 `qwen3:*` / `deepseek-r1:*` 这种**思考型**模型时记得保留 `llm.think: false`（见 1.1）。

## 6. 排障速查

| 现象 | 原因 / 处置 |
|---|---|
| `连接失败：fetch failed` | Ollama 没起：`curl -s http://localhost:11434/api/tags` |
| `服务端返回错误：model "xxx" not found` | 模型没 pull 或名字不对（`ollama list` 要有 `qwen3:32b` / `bge-m3`）；**换过模型一定要同步改配置** |
| 回答很慢（几十秒）/ 正文被截断 / 出现 `<think>` | 思考型模型没关思考 → 配 `llm.think: false`（或改用非思考型模型） |
| `rerank_backend` 是 `llm` 但 `fallback: true` | 排序 JSON 不合法 → 已回退融合排序（设计好的降级，不是崩）；32B 上更常见的原因是**没关思考**导致输出不是 JSON |
| 第一次调用特别慢、后面很快 | 权重冷加载（30 GB ≈ 几十秒）。`curl -s http://localhost:11434/api/ps` 看它在不在显存里 |
| 检索 0 命中 | 先确认摄取过：`pnpm ingest --settings config/settings.ollama.yaml --collection local --path ...` |
| 想清掉本地数据重来 | `rm -rf data/local logs/traces.local.jsonl`（都是 gitignore 的运行时产物） |
