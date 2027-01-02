/**
 * Settings：配置加载与校验（对应 DEV_SPEC A3 / 5.3.2 的 settings 模块）
 *
 * 设计要点：
 * 1. 全系统只有这里读 config/settings.yaml；其它模块一律接收「已校验的 Settings」对象。
 * 2. 用 zod 同时得到「运行时校验」+「编译期类型」（z.infer），不会出现两份不一致的定义。
 * 3. fail-fast：缺字段 / 非法值在启动时立刻抛 SettingsError，且错误信息包含字段路径
 *    （例如 embedding.provider），满足 A3 的验收标准。
 */
import { existsSync, readFileSync } from 'node:fs';

import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

import { DEFAULT_EVAL_THRESHOLDS } from '@/core/evaluation/thresholds';

// ---------------------------------------------------------------------------
// 1. Schema（契约）：required = 必须显式选择；default = 有合理默认值的可调参数
// ---------------------------------------------------------------------------

const LlmSettingsSchema = z.object({
  provider: z.enum(['azure', 'openai', 'ollama', 'deepseek']),
  model: z.string().min(1),
  api_key: z.string().optional(),
  base_url: z.url().optional(),
  endpoint: z.url().optional(),
  api_version: z.string().optional(),
  temperature: z.number().min(0).max(2).default(0),
  max_tokens: z.number().int().positive().default(4096),
  /**
   * **思考型模型的开关（可选项，目前只有 ollama 后端会用它）**。
   * qwen3 / deepseek-r1 这类模型默认「先想一大段再答」：实测 qwen3:32b 同一条问题
   * 开思考 25s（思考把 `num_predict` 吃满）→ `think:false` 2s。
   * 本项目的 LLM 调用点（精炼 / 元数据 / 精排 JSON / LLM-as-judge）要的是「快 + 能解析」，
   * 所以本地档配 `think: false`。**不配 = 不发给服务端**，非思考型模型的行为完全不变。
   */
  think: z.boolean().optional(),
});

const EmbeddingSettingsSchema = z.object({
  provider: z.enum(['openai', 'azure', 'ollama']),
  model: z.string().min(1),
  dimensions: z.number().int().positive().optional(),
  api_key: z.string().optional(),
  base_url: z.url().optional(),
  endpoint: z.url().optional(),
  api_version: z.string().optional(),
});

/**
 * Vision LLM 段（课 3 C7 ImageCaptioner 用）。
 * **可选段**：不配 = 不做图片描述（`ingestion.image_captioning.enabled` 默认 false），
 * 所以老配置不会因为新增这一段而报「缺字段」。
 * provider 只枚举已实现的那一个（openai 兼容协议）；`base_url` 可以指向任何兼容网关。
 */
const VisionSettingsSchema = z.object({
  provider: z.enum(['openai']),
  model: z.string().min(1),
  api_key: z.string().optional(),
  base_url: z.url().optional(),
  max_tokens: z.number().int().positive().default(512),
});

const VectorStoreSettingsSchema = z.object({
  backend: z.enum(['lancedb', 'chroma', 'qdrant', 'pinecone']),
  persist_directory: z.string().min(1),
  collection_name: z.string().min(1).default('knowledge_hub'),
});

/**
 * 检索配置段（课 4 D3 起用）。
 *
 * `k1` / `b` 是 **BM25 打分公式的两个超参**（课 4 新增）：
 *  - `k1`：词频饱和系数。越大 → 同一个词出现更多次的收益越「不值钱」得慢（经典取值 1.2~2.0）；
 *  - `b`：长度归一化强度。0 = 不按长度归一（长 chunk 天然占便宜），1 = 完全归一（经典取值 0.75）。
 * 为什么进配置而不写死在代码里：调参是评估（课 6）的日常动作，改代码常量等于「调参 = 发版」。
 * 为什么给默认值：它们不是「选哪个后端」，绝大多数人不需要动。
 */
const RetrievalSettingsSchema = z.object({
  sparse_backend: z.enum(['bm25']).default('bm25'),
  fusion_algorithm: z.enum(['rrf', 'weighted_sum']).default('rrf'),
  dense_top_k: z.number().int().positive().default(20),
  sparse_top_k: z.number().int().positive().default(20),
  fusion_top_k: z.number().int().positive().default(10),
  rrf_k: z.number().int().positive().default(60),
  k1: z.number().positive().default(1.2),
  b: z.number().min(0).max(1).default(0.75),
});

const RerankSettingsSchema = z.object({
  backend: z.enum(['none', 'cross_encoder', 'llm']).default('none'),
  model: z.string().optional(),
  top_k: z.number().int().positive().default(5),
});

const EvaluationSettingsSchema = z.object({
  backends: z
    .array(z.enum(['custom_metrics', 'llm_judge', 'ragas', 'deepeval']))
    .default(['custom_metrics']),
  metrics: z.array(z.string()).default([]),
  /**
   * 达标线（课 7 · spec 4.3 L1216：Hit Rate@K ≥ 0.9 / MRR ≥ 0.8 / NDCG@K ≥ 0.85）。
   * 为什么进配置：调阈值是评估的日常动作（同 `retrieval.k1/b` 的先例）；
   * 只给一项时其余仍取默认（内层字段各自有 `.default()`）。
   */
  thresholds: z
    .object({
      hit_rate: z.number().min(0).max(1).default(DEFAULT_EVAL_THRESHOLDS.hit_rate),
      mrr: z.number().min(0).max(1).default(DEFAULT_EVAL_THRESHOLDS.mrr),
      ndcg: z.number().min(0).max(1).default(DEFAULT_EVAL_THRESHOLDS.ndcg),
    })
    .default(DEFAULT_EVAL_THRESHOLDS),
});

const ObservabilitySettingsSchema = z.object({
  log_level: z.enum(['DEBUG', 'INFO', 'WARNING', 'ERROR']).default('INFO'),
  trace_enabled: z.boolean().default(true),
  trace_file: z.string().default('./logs/traces.jsonl'),
  structured_logging: z.boolean().default(true),
});

/**
 * 摄取产物落盘位置（课 3 C2/C11/C13）。
 * 集中成一段是为了让测试能把所有路径指到 tmp 目录，不写仓库的 `data/`
 * （同 vector_store.persist_directory 的思路）。
 */
export const DEFAULT_INGESTION_PATHS = {
  images_dir: './data/images',
  bm25_dir: './data/db/bm25',
  integrity_db: './data/db/ingestion_history.db',
  image_db: './data/db/image_index.db',
  /** 课 8 切片 10：Dashboard 浏览器上传的落盘目录（`POST /api/uploads`） */
  uploads_dir: './data/uploads',
} as const;

const IngestionPathsSchema = z.object({
  images_dir: z.string().min(1).default(DEFAULT_INGESTION_PATHS.images_dir),
  bm25_dir: z.string().min(1).default(DEFAULT_INGESTION_PATHS.bm25_dir),
  integrity_db: z.string().min(1).default(DEFAULT_INGESTION_PATHS.integrity_db),
  image_db: z.string().min(1).default(DEFAULT_INGESTION_PATHS.image_db),
  // 带 default → 老配置（只写了前四个）照样校验通过（渐进增强，不是破坏性变更）
  uploads_dir: z.string().min(1).default(DEFAULT_INGESTION_PATHS.uploads_dir),
});

/**
 * 图片描述总开关（课 3 C7）。默认关：Vision 是按图计费的，不该「装上就花钱」。
 */
export const DEFAULT_IMAGE_CAPTIONING = { enabled: false } as const;

const IngestionSettingsSchema = z.object({
  chunk_size: z.number().int().positive().default(1000),
  chunk_overlap: z.number().int().nonnegative().default(200),
  splitter: z.enum(['recursive', 'semantic', 'fixed_length']).default('recursive'),
  batch_size: z.number().int().positive().default(100),
  chunk_refiner: z
    .object({ use_llm: z.boolean().default(false) })
    .default({ use_llm: false }),
  metadata_enricher: z
    .object({ use_llm: z.boolean().default(false) })
    .default({ use_llm: false }),
  image_captioning: z
    .object({ enabled: z.boolean().default(DEFAULT_IMAGE_CAPTIONING.enabled) })
    .default({ enabled: DEFAULT_IMAGE_CAPTIONING.enabled }),
  paths: IngestionPathsSchema.default(DEFAULT_INGESTION_PATHS),
});

export const SettingsSchema = z.object({
  llm: LlmSettingsSchema,
  embedding: EmbeddingSettingsSchema,
  /** 可选：不配 vision 也能跑完整条摄取链（C7 默认关闭） */
  vision: VisionSettingsSchema.optional(),
  vector_store: VectorStoreSettingsSchema,
  retrieval: RetrievalSettingsSchema,
  rerank: RerankSettingsSchema,
  evaluation: EvaluationSettingsSchema,
  observability: ObservabilitySettingsSchema,
  ingestion: IngestionSettingsSchema,
});

/** 类型由 schema 推导而来：改 schema 就自动改类型 */
export type Settings = z.infer<typeof SettingsSchema>;

// ---------------------------------------------------------------------------
// 2. 错误类型
// ---------------------------------------------------------------------------

export class SettingsError extends Error {
  /** 每个元素形如 `embedding: ...`，方便测试断言与日志检索 */
  readonly issues: readonly string[];

  constructor(message: string, issues: readonly string[] = [], options?: ErrorOptions) {
    super(message, options);
    this.name = 'SettingsError';
    this.issues = issues;
  }
}

// ---------------------------------------------------------------------------
// 3. 校验 + 加载
// ---------------------------------------------------------------------------

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join('.') : '<root>';
    return `${path}: ${issue.message}`;
  });
}

/**
 * 集中校验：把 `unknown`（YAML/JSON 解析结果）校验成类型化的 Settings。
 * 对应 spec 里 `validate_settings(settings) -> None` 的职责（zod 是 parse 即校验）。
 */
export function validateSettings(raw: unknown): Settings {
  const result = SettingsSchema.safeParse(raw);
  if (!result.success) {
    const issues = formatIssues(result.error);
    throw new SettingsError(
      `配置校验失败，请检查 config/settings.yaml：\n  - ${issues.join('\n  - ')}`,
      issues,
    );
  }
  return result.data;
}

/** 读文件 → 解析 YAML（任何一步失败都抛 SettingsError，消息带文件路径） */
function readYamlFile(path: string | URL): unknown {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (cause) {
    throw new SettingsError(`无法读取配置文件：${String(path)}`, [String(path)], { cause });
  }

  try {
    return parseYaml(text);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new SettingsError(
      `配置文件不是合法的 YAML：${String(path)}（${reason}）`,
      [],
      { cause },
    );
  }
}

// ---------------------------------------------------------------------------
// 4. 本地覆盖（凭据不入库）：config/settings.yaml（模板）+ config/settings.local.yaml（本地）
// ---------------------------------------------------------------------------

/** 本地覆盖文件路径规则：`config/settings.yaml` → `config/settings.local.yaml` */
export function localSettingsPath(path: string): string {
  return /\.ya?ml$/i.test(path) ? path.replace(/\.ya?ml$/i, '.local.yaml') : `${path}.local.yaml`;
}

function localPathOf(path: string | URL): string | URL {
  if (path instanceof URL) {
    const name = path.pathname.split('/').pop() ?? 'settings.yaml';
    return new URL(localSettingsPath(name), path);
  }
  return localSettingsPath(path);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 深合并：**普通对象逐层合并，其余（标量 / 数组 / null）整体替换**。
 * 为什么数组不合并：`evaluation.metrics: [hit_rate]` 想删掉某项时，
 * 「合并」会让旧值删不掉；替换语义才符合「本地覆盖」的直觉。
 */
export function mergeConfig(base: unknown, override: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return override;
  }
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    merged[key] = key in base ? mergeConfig(base[key], value) : value;
  }
  return merged;
}

export interface LoadSettingsOptions {
  /**
   * 是否合并同目录的 `*.local.yaml`（真实凭据放那儿）。默认 true。
   * 只想读这一个文件时传 `{ withLocal: false }`（测试常用）。
   */
  readonly withLocal?: boolean;
}

/**
 * 读文件 →（可选）合并本地覆盖 → 解析 YAML → 校验，任何一步失败都抛 SettingsError。
 *
 * 分离管理的理由：`config/settings.yaml` 是**模板**（占位值、可入库、可 review），
 * 真实 api_key 放 `config/settings.local.yaml`（gitignore）。合并后**统一校验一次**，
 * 所以「本地写错字段」照样 fail-fast 并指出字段路径。
 */
export function loadSettings(path: string | URL, options: LoadSettingsOptions = {}): Settings {
  const base = readYamlFile(path);
  if (options.withLocal === false) {
    return validateSettings(base);
  }

  const localPath = localPathOf(path);
  if (!existsSync(localPath)) {
    return validateSettings(base);
  }

  return validateSettings(mergeConfig(base, readYamlFile(localPath)));
}
