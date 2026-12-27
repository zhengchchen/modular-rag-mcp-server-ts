/**
 * Settings：配置加载与校验（对应 DEV_SPEC A3 / 5.3.2 的 settings 模块）
 *
 * 设计要点：
 * 1. 全系统只有这里读 config/settings.yaml；其它模块一律接收「已校验的 Settings」对象。
 * 2. 用 zod 同时得到「运行时校验」+「编译期类型」（z.infer），不会出现两份不一致的定义。
 * 3. fail-fast：缺字段 / 非法值在启动时立刻抛 SettingsError，且错误信息包含字段路径
 *    （例如 embedding.provider），满足 A3 的验收标准。
 */
import { readFileSync } from 'node:fs';

import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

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

const VectorStoreSettingsSchema = z.object({
  backend: z.enum(['lancedb', 'chroma', 'qdrant', 'pinecone']),
  persist_directory: z.string().min(1),
  collection_name: z.string().min(1).default('knowledge_hub'),
});

const RetrievalSettingsSchema = z.object({
  sparse_backend: z.enum(['bm25']).default('bm25'),
  fusion_algorithm: z.enum(['rrf', 'weighted_sum']).default('rrf'),
  dense_top_k: z.number().int().positive().default(20),
  sparse_top_k: z.number().int().positive().default(20),
  fusion_top_k: z.number().int().positive().default(10),
  rrf_k: z.number().int().positive().default(60),
});

const RerankSettingsSchema = z.object({
  backend: z.enum(['none', 'cross_encoder', 'llm']).default('none'),
  model: z.string().optional(),
  top_k: z.number().int().positive().default(5),
});

const EvaluationSettingsSchema = z.object({
  backends: z.array(z.enum(['custom_metrics', 'ragas', 'deepeval'])).default(['custom_metrics']),
  metrics: z.array(z.string()).default([]),
});

const ObservabilitySettingsSchema = z.object({
  log_level: z.enum(['DEBUG', 'INFO', 'WARNING', 'ERROR']).default('INFO'),
  trace_enabled: z.boolean().default(true),
  trace_file: z.string().default('./logs/traces.jsonl'),
  structured_logging: z.boolean().default(true),
});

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
});

export const SettingsSchema = z.object({
  llm: LlmSettingsSchema,
  embedding: EmbeddingSettingsSchema,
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

/** 读文件 → 解析 YAML → 校验，任何一步失败都抛 SettingsError */
export function loadSettings(path: string | URL): Settings {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (cause) {
    throw new SettingsError(`无法读取配置文件：${String(path)}`, [String(path)], { cause });
  }

  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new SettingsError(
      `配置文件不是合法的 YAML：${String(path)}（${reason}）`,
      [],
      { cause },
    );
  }

  return validateSettings(raw);
}
