/**
 * B7.4 · Ollama Embedding（本地后端）
 *
 * 与 OpenAI / Azure 的差别（所以不复用 OpenAICompatibleEmbedding）：
 *  - 协议不同：`/api/embed`，body 是 `{ model, input: [...] }`，返回 `{ embeddings: number[][] }`
 *    （旧版 `/api/embeddings` 一次只能一条；这里用新版批量接口）
 *  - 无认证（本地服务，不需要 api_key）
 *  - 本地模型冷启动慢 → 需要超时保护（复用 ollama_http.ts）
 *
 * 但**对外契约完全一致**：输出长度 === 输入长度、空输入短路、维度稳定。
 * 这里额外把契约 1 与 3 在运行时校验 —— 因为本地模型换版本/换量化格式时，
 * 维度可能会变，宁可报错也不要让脏数据写进向量库。
 */
import { z } from 'zod';

import { BaseEmbedding } from '@/libs/embedding/base_embedding';
import type { EmbeddingSettings } from '@/libs/embedding/embedding_factory';
import { ProviderCallError } from '@/libs/errors';
import type { FetchLike } from '@/libs/fetch';
import {
  OLLAMA_DEFAULT_TIMEOUT_MS,
  postOllamaJson,
  resolveOllamaBaseURL,
  type OllamaEndpoint,
} from '@/libs/ollama_http';

export interface OllamaEmbeddingOptions {
  /** 测试注入 stub fetch；生产不传（用全局 fetch） */
  readonly fetch?: FetchLike;
  /** 覆盖超时（毫秒），测试里可给 10ms 验证超时路径 */
  readonly timeout_ms?: number;
}

/** /api/embed 的响应形状：只校验我们真正用到的字段 */
const OllamaEmbedResponseSchema = z.object({
  model: z.string().optional(),
  embeddings: z.array(z.array(z.number())),
});

export class OllamaEmbedding extends BaseEmbedding {
  readonly provider = 'ollama';
  readonly model: string;
  readonly dimensions?: number;

  private readonly endpoint: OllamaEndpoint;

  constructor(cfg: EmbeddingSettings, options: OllamaEmbeddingOptions = {}) {
    super();
    this.model = cfg.model;
    // 配置里给了就带上；没给就 undefined（不瞎猜，本地模型维度由权重决定）
    this.dimensions = cfg.dimensions;
    this.endpoint = {
      provider: this.provider,
      baseURL: resolveOllamaBaseURL(cfg.base_url),
      fetchImpl: options.fetch ?? globalThis.fetch,
      timeoutMs: options.timeout_ms ?? OLLAMA_DEFAULT_TIMEOUT_MS,
    };
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    // 契约第 2 条：空输入不发请求
    if (texts.length === 0) {
      return [];
    }

    const payload = await postOllamaJson(this.endpoint, '/api/embed', {
      model: this.model,
      input: [...texts],
    });

    const parsed = OllamaEmbedResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ProviderCallError(
        this.provider,
        '响应格式不符合 /api/embed 契约（缺少 embeddings）',
      );
    }

    const { embeddings } = parsed.data;

    // 契约第 1 条：条数必须与输入一一对应
    if (embeddings.length !== texts.length) {
      throw new ProviderCallError(
        this.provider,
        `返回条数（${embeddings.length}）与输入条数（${texts.length}）不一致`,
      );
    }

    // 契约第 3 条：所有向量维度必须一致（混维度会让向量库无法比较）
    const dimension = embeddings[0]?.length ?? 0;
    if (embeddings.some((vector) => vector.length !== dimension)) {
      throw new ProviderCallError(this.provider, '返回向量维度不一致');
    }

    return embeddings;
  }
}

export function createOllamaEmbedding(
  cfg: EmbeddingSettings,
  options: OllamaEmbeddingOptions = {},
): OllamaEmbedding {
  return new OllamaEmbedding(cfg, options);
}
