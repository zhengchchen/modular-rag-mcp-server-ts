/**
 * B7.3 · OpenAI-Compatible Embedding 实现（OpenAI，Azure 复用同一份）
 *
 * 与 LLM 那边完全同构的三件事：
 *  1. 构造期 fail-fast：缺 api_key 抛 ProviderConfigError
 *  2. fetch / client 可注入：测试断言「真正发出去的请求」，不打网络
 *  3. 错误脱敏：api_key 不出现在错误消息里
 *
 * Embedding 特有的两点：
 *  - **批量**：`input` 是字符串数组，一次请求拿回多条向量（省时间也省钱）
 *  - **顺序**：API 返回的 `data[].index` 不保证有序，要按 index 排序后再映射，
 *    否则「第 i 条文本的向量」会错位（这正是 BaseEmbedding 契约第 1 条要防的）
 */
import OpenAI from 'openai';

import { BaseEmbedding } from '@/libs/embedding/base_embedding';
import type { EmbeddingSettings } from '@/libs/embedding/embedding_factory';
import {
  describeProviderError,
  ProviderCallError,
  ProviderConfigError,
  statusOfError,
} from '@/libs/errors';
import type { FetchLike } from '@/libs/fetch';

/** OpenAI 默认 baseURL（SDK 默认值，这里显式写出来便于阅读与断言） */
export const OPENAI_EMBEDDING_DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export interface OpenAICompatibleEmbeddingOptions {
  /** provider 名字（'openai' | 'azure' | ...） */
  readonly provider: string;
  /** 不传 client 时用：配置里没写 base_url 就用它 */
  readonly defaultBaseURL?: string;
  /** 注入现成客户端：Azure 走这条（`AzureOpenAI extends OpenAI`） */
  readonly client?: OpenAI;
  /** 测试注入 stub fetch；生产不传 */
  readonly fetch?: FetchLike;
}

export class OpenAICompatibleEmbedding extends BaseEmbedding {
  readonly provider: string;
  readonly model: string;
  readonly dimensions?: number;

  private readonly apiKey: string;
  private readonly client: OpenAI;

  constructor(cfg: EmbeddingSettings, options: OpenAICompatibleEmbeddingOptions) {
    super();

    const apiKey = cfg.api_key ?? '';
    if (apiKey.trim() === '') {
      throw new ProviderConfigError(options.provider, ['api_key']);
    }

    this.provider = options.provider;
    this.model = cfg.model;
    // 配置里给了就带上（text-embedding-3 系列支持自定义维度）；没给就 undefined
    this.dimensions = cfg.dimensions;
    this.apiKey = apiKey;

    this.client =
      options.client ??
      new OpenAI({
        apiKey,
        baseURL: cfg.base_url ?? options.defaultBaseURL,
        maxRetries: 0, // 与 LLM 一致：重试/限流中间层本项目暂不实现
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      });
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    // 契约第 2 条：空输入不发请求
    if (texts.length === 0) {
      return [];
    }

    try {
      const response = await this.client.embeddings.create({
        model: this.model,
        input: [...texts],
        ...(this.dimensions === undefined ? {} : { dimensions: this.dimensions }),
      });

      // 按 index 排序：不依赖服务端返回顺序（契约第 1 条：顺序一一对应）
      const ordered = [...response.data].sort((a, b) => a.index - b.index);
      return ordered.map((item) => item.embedding);
    } catch (error) {
      throw new ProviderCallError(
        this.provider,
        describeProviderError(error, this.apiKey),
        statusOfError(error),
        { cause: error },
      );
    }
  }
}

export interface OpenAIEmbeddingOptions {
  readonly fetch?: FetchLike;
}

export function createOpenAIEmbedding(
  cfg: EmbeddingSettings,
  options: OpenAIEmbeddingOptions = {},
): OpenAICompatibleEmbedding {
  return new OpenAICompatibleEmbedding(cfg, {
    provider: 'openai',
    defaultBaseURL: OPENAI_EMBEDDING_DEFAULT_BASE_URL,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}
