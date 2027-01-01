/**
 * B7.3 · Azure OpenAI Embedding 实现（复用 OpenAI 的核心逻辑，保持行为一致 —— spec B7.3 要求）
 *
 * 差异只有请求怎么发（和 azure_llm.ts 一模一样）：
 *  - `api-key` 头，不是 `Authorization: Bearer`
 *  - URL 带部署名：{endpoint}/openai/deployments/{deployment}/embeddings?api-version=...
 *  - 必填 endpoint + api_version（缺了先报我们的 ProviderConfigError）
 *
 * 约定（与 azure_llm.ts 一致，见课 2 ADR）：`settings.embedding.model` 在 Azure 下当部署名用。
 */
import { AzureOpenAI } from 'openai';

import { missingAzureFields } from '@/libs/azure_config';
import type { EmbeddingSettings } from '@/libs/embedding/embedding_factory';
import { OpenAICompatibleEmbedding } from '@/libs/embedding/openai_embedding';
import { ProviderConfigError } from '@/libs/errors';
import type { FetchLike } from '@/libs/fetch';

export interface AzureEmbeddingOptions {
  /** 测试注入 stub fetch；生产不传 */
  readonly fetch?: FetchLike;
}

export function createAzureEmbedding(
  cfg: EmbeddingSettings,
  options: AzureEmbeddingOptions = {},
): OpenAICompatibleEmbedding {
  const missing = missingAzureFields(cfg);
  if (missing.length > 0) {
    throw new ProviderConfigError('azure', missing);
  }

  const client = new AzureOpenAI({
    apiKey: cfg.api_key ?? '',
    endpoint: cfg.endpoint ?? '',
    apiVersion: cfg.api_version ?? '',
    deployment: cfg.model, // model 即部署名
    maxRetries: 0,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  return new OpenAICompatibleEmbedding(cfg, { provider: 'azure', client });
}
