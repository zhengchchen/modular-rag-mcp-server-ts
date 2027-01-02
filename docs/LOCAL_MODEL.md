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
| LLM | `qwen2.5:7b`（4.68 GB） | 给 LLM rerank / 精炼 / LLM-as-judge 用；中文好、非思考型（不会被 thinking 吃光 `num_predict`） |

```bash
ollama list                                # 看已装模型
curl -s http://localhost:11434/api/tags    # 服务活着吗
```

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
- `rerank.backend: llm`：本地跑 LLM 精排不要钱；小模型解析失败会**自动回退融合排序**并标 `fallback=true`（课 4 D6）。
  只看 RRF 融合顺序：`--no-rerank`，或把 `backend` 改 `none`。
- `ingestion.chunk_refiner.use_llm` / `metadata_enricher.use_llm` 默认 `false`（本地 7B 每个 chunk 一次 chat，慢）；
  想试就改 `true`，先拿 2~3 个文件喂。
- `vision` 段整段注释掉了：Ollama 有 OpenAI 兼容端点，想试图片描述就打开注释
  （`provider: openai` + `base_url: http://localhost:11434/v1` + `api_key: ollama` 占位，再 pull `qwen2.5vl:3b`）。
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

## 5. 想再往前走一步

- **LLM 精炼 / 元数据增强**：`ingestion.chunk_refiner.use_llm` 与 `metadata_enricher.use_llm` 改 `true`，先拿 2~3 个文件试；
  解析失败会退化成规则版（各 chunk 的 metadata 里能看到标记）。
- **LLM-as-judge**：`evaluation.backends: [custom_metrics, llm_judge]` → 多一个 `context_precision`（每条样本一次 chat）。
- **多模态**：pull `qwen2.5vl:3b` + 打开 `vision` 段 + `ingestion.image_captioning.enabled: true`（图片按 data URI 走 Ollama 的 `/v1`）。
- **换更强的本地模型**：`llm.model` 改 `qwen2.5:14b`；用 `qwen3:*` 时注意 thinking 会吃 `max_tokens`，必要时调大 `llm.max_tokens`。

## 6. 排障速查

| 现象 | 原因 / 处置 |
|---|---|
| `连接失败：fetch failed` | Ollama 没起：`curl -s http://localhost:11434/api/tags` |
| `服务端返回错误：model "xxx" not found` | 模型没 pull 或名字不对（`ollama list` 要有 `qwen2.5:7b` / `bge-m3`） |
| `rerank_backend` 是 `llm` 但 `fallback: true` | 小模型排序 JSON 不合法 → 已回退融合排序（设计好的降级，不是崩） |
| 检索 0 命中 | 先确认摄取过：`pnpm ingest --settings config/settings.ollama.yaml --collection local --path ...` |
| 想清掉本地数据重来 | `rm -rf data/local logs/traces.local.jsonl`（都是 gitignore 的运行时产物） |
