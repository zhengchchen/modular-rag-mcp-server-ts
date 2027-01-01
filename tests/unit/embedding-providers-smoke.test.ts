/**
 * B7.3 · OpenAI & Azure Embedding 冒烟测试（mock fetch，不打网络）
 *
 * 对应 spec B7.3 的验收标准：
 *  - provider=openai / azure 时 EmbeddingFactory 都能创建
 *  - 批量 embed(texts) 可用；空输入、超长输入有明确行为
 *  - Azure 复用 OpenAI 的核心逻辑（同一份实现，行为一致）
 *
 * 复用 tests/fixtures/stub_fetch.ts（与 LLM 冒烟测试共用的 fetch 桩）。
 */
import { describe, expect, it } from 'vitest';

import { createAzureEmbedding } from '@/libs/embedding/azure_embedding';
import { BaseEmbedding } from '@/libs/embedding/base_embedding';
import {
  createEmbedding,
  defaultEmbeddingRegistry,
  type EmbeddingSettings,
} from '@/libs/embedding/embedding_factory';
import {
  createOpenAIEmbedding,
  OPENAI_EMBEDDING_DEFAULT_BASE_URL,
} from '@/libs/embedding/openai_embedding';
import { ProviderCallError, ProviderConfigError } from '@/libs/errors';

import { stubFetch } from '../fixtures/stub_fetch';

const API_KEY = 'sk-embedding-test-key';

/** 一份 OpenAI /embeddings 响应（两条向量） */
const EMBEDDINGS_RESPONSE = {
  object: 'list',
  model: 'text-embedding-3-small',
  data: [
    { object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] },
    { object: 'embedding', index: 1, embedding: [0.4, 0.5, 0.6] },
  ],
  usage: { prompt_tokens: 6, total_tokens: 6 },
};

/** 故意乱序：index 1 排在前（验证我们按 index 排序，而不是靠运气） */
const EMBEDDINGS_RESPONSE_UNORDERED = {
  ...EMBEDDINGS_RESPONSE,
  data: [...EMBEDDINGS_RESPONSE.data].reverse(),
};

function openaiSettings(overrides: Partial<EmbeddingSettings> = {}): EmbeddingSettings {
  return {
    provider: 'openai',
    model: 'text-embedding-3-small',
    api_key: API_KEY,
    ...overrides,
  };
}

function azureSettings(overrides: Partial<EmbeddingSettings> = {}): EmbeddingSettings {
  return {
    provider: 'azure',
    // Azure 下 model 即「部署名」
    model: 'text-embedding-3-small-deploy',
    api_key: API_KEY,
    endpoint: 'https://my-resource.openai.azure.com',
    api_version: '2024-10-21',
    ...overrides,
  };
}

describe('B7.3 · OpenAI Embedding', () => {
  it('缺 api_key → 构造期 fail-fast：ProviderConfigError（provider=openai）', () => {
    let caught: unknown;
    try {
      createOpenAIEmbedding(openaiSettings({ api_key: undefined }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProviderConfigError);
    const typed = caught as ProviderConfigError;
    expect(typed.provider).toBe('openai');
    expect(typed.missing).toEqual(['api_key']);
  });

  it('请求形状：POST {base}/embeddings，Bearer 头，input 是数组；未配 dimensions 就不发该字段', async () => {
    const { fetch, requests } = stubFetch(200, EMBEDDINGS_RESPONSE);
    const embedding = createOpenAIEmbedding(openaiSettings(), { fetch });

    await embedding.embed(['第一条', '第二条']);

    const request = requests[0];
    expect(request?.url).toBe(`${OPENAI_EMBEDDING_DEFAULT_BASE_URL}/embeddings`);
    expect(request?.method).toBe('POST');
    expect(request?.headers.get('authorization')).toBe(`Bearer ${API_KEY}`);
    expect(request?.body.model).toBe('text-embedding-3-small');
    expect(request?.body.input).toEqual(['第一条', '第二条']); // 批量：一次请求多条
    expect(request?.body.dimensions).toBeUndefined(); // 没配就不带
  });

  it('配置了 dimensions：既进请求体，也暴露成实例的 dimensions 属性', async () => {
    const { fetch, requests } = stubFetch(200, EMBEDDINGS_RESPONSE);
    const embedding = createOpenAIEmbedding(openaiSettings({ dimensions: 8 }), { fetch });

    await embedding.embed(['hi']);

    expect(requests[0]?.body.dimensions).toBe(8);
    expect(embedding.dimensions).toBe(8);
  });

  it('响应映射：按 index 排序后再取 embedding（不依赖服务端返回顺序）', async () => {
    const { fetch } = stubFetch(200, EMBEDDINGS_RESPONSE_UNORDERED);
    const embedding = createOpenAIEmbedding(openaiSettings(), { fetch });

    const vectors = await embedding.embed(['第一条', '第二条']);

    expect(vectors).toEqual([
      [0.1, 0.2, 0.3], // index 0
      [0.4, 0.5, 0.6], // index 1
    ]);
  });

  it('空输入 → 返回 []，且**完全不发请求**（契约第 2 条）', async () => {
    const { fetch, requests } = stubFetch(200, EMBEDDINGS_RESPONSE);
    const embedding = createOpenAIEmbedding(openaiSettings(), { fetch });

    await expect(embedding.embed([])).resolves.toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it('HTTP 401 → ProviderCallError（status 401），消息含 provider 且不泄露 api_key', async () => {
    const { fetch } = stubFetch(401, {
      error: { message: `Incorrect API key provided: ${API_KEY}`, type: 'invalid_request_error' },
    });
    const embedding = createOpenAIEmbedding(openaiSettings(), { fetch });

    const error = await embedding.embed(['hi']).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    const typed = error as ProviderCallError;
    expect(typed.provider).toBe('openai');
    expect(typed.status).toBe(401);
    expect(typed.message).toContain('openai');
    expect(typed.message).not.toContain(API_KEY); // 脱敏
  });

  it('默认注册表能路由 openai：provider / model / dimensions 正确', async () => {
    const embedding = await createEmbedding(openaiSettings({ dimensions: 4 }));

    expect(embedding).toBeInstanceOf(BaseEmbedding);
    expect(embedding.provider).toBe('openai');
    expect(embedding.model).toBe('text-embedding-3-small');
    expect(embedding.dimensions).toBe(4);
  });
});

describe('B7.3 · Azure Embedding', () => {
  it('缺 endpoint / api_version / api_key → 一次列出全部缺失字段', () => {
    let caught: unknown;
    try {
      createAzureEmbedding(
        azureSettings({ api_key: undefined, endpoint: undefined, api_version: undefined }),
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProviderConfigError);
    const typed = caught as ProviderConfigError;
    expect(typed.provider).toBe('azure');
    expect(typed.missing).toEqual(['api_key', 'endpoint', 'api_version']);
  });

  it('URL 带部署名 + api-version，认证用 api-key 头（没有 Bearer）', async () => {
    const { fetch, requests } = stubFetch(200, EMBEDDINGS_RESPONSE);
    const embedding = createAzureEmbedding(azureSettings(), { fetch });

    await embedding.embed(['第一条', '第二条']);

    expect(requests[0]?.url).toBe(
      'https://my-resource.openai.azure.com/openai/deployments/text-embedding-3-small-deploy/embeddings?api-version=2024-10-21',
    );
    expect(requests[0]?.headers.get('api-key')).toBe(API_KEY);
    expect(requests[0]?.headers.get('authorization')).toBeNull();
    expect(requests[0]?.body.input).toEqual(['第一条', '第二条']);
  });

  it('与 OpenAI 行为一致（同一份实现）：响应映射结果相同', async () => {
    const { fetch } = stubFetch(200, EMBEDDINGS_RESPONSE);
    const embedding = createAzureEmbedding(azureSettings(), { fetch });

    const vectors = await embedding.embed(['第一条', '第二条']);

    expect(vectors).toEqual([
      [0.1, 0.2, 0.3],
      [0.4, 0.5, 0.6],
    ]);
  });

  it('默认注册表能路由 azure（model 即部署名）', async () => {
    const embedding = await createEmbedding(azureSettings());

    expect(embedding.provider).toBe('azure');
    expect(embedding.model).toBe('text-embedding-3-small-deploy');
  });

  it('默认注册表已注册 3 个 provider（openai / azure / ollama）', () => {
    expect(defaultEmbeddingRegistry.names).toEqual(['azure', 'ollama', 'openai']);
  });
});
