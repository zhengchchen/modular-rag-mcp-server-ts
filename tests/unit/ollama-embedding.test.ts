/**
 * B7.4 · Ollama Embedding 冒烟测试（mock fetch，不打网络）
 *
 * 对应 spec B7.4 的验收标准：
 *  - provider=ollama 时 EmbeddingFactory 可创建
 *  - 支持配置 Ollama 服务地址（默认 http://localhost:11434）与模型名
 *  - 支持批量 embed(texts)；空输入有明确行为
 *  - mock 覆盖正常响应、连接失败、超时
 *
 * 另外把 BaseEmbedding 的契约在真实实现上再验一遍：
 * 条数不一致 / 维度不一致 / 响应缺字段 → 都要抛可读错误（而不是让脏数据进向量库）。
 */
import { describe, expect, it } from 'vitest';

import { BaseEmbedding } from '@/libs/embedding/base_embedding';
import { createEmbedding, type EmbeddingSettings } from '@/libs/embedding/embedding_factory';
import { createOllamaEmbedding } from '@/libs/embedding/ollama_embedding';
import { ProviderCallError } from '@/libs/errors';
import { OLLAMA_DEFAULT_BASE_URL } from '@/libs/ollama_http';

import { stubFetch } from '../fixtures/stub_fetch';

/** 一份 Ollama /api/embed 响应（两条向量，维度 3） */
const EMBED_RESPONSE = {
  model: 'nomic-embed-text',
  embeddings: [
    [0.1, 0.2, 0.3],
    [0.4, 0.5, 0.6],
  ],
};

function ollamaSettings(overrides: Partial<EmbeddingSettings> = {}): EmbeddingSettings {
  return {
    provider: 'ollama',
    model: 'nomic-embed-text',
    // 注意：Ollama 是本地服务，不需要 api_key
    ...overrides,
  };
}

describe('B7.4 · Ollama Embedding', () => {
  it('请求形状：POST {base}/api/embed，body 为 { model, input: [...] }', async () => {
    const { fetch, requests } = stubFetch(200, EMBED_RESPONSE);
    const embedding = createOllamaEmbedding(ollamaSettings(), { fetch });

    await embedding.embed(['第一条', '第二条']);

    const request = requests[0];
    expect(request?.url).toBe(`${OLLAMA_DEFAULT_BASE_URL}/api/embed`);
    expect(request?.method).toBe('POST');
    expect(request?.body.model).toBe('nomic-embed-text');
    expect(request?.body.input).toEqual(['第一条', '第二条']); // 批量：一次请求多条
    // 本地服务没有认证头
    expect(request?.headers.get('authorization')).toBeNull();
  });

  it('配置里的 base_url 优先，且会去掉末尾斜杠', async () => {
    const { fetch, requests } = stubFetch(200, EMBED_RESPONSE);
    const embedding = createOllamaEmbedding(
      ollamaSettings({ base_url: 'http://127.0.0.1:11434/' }),
      { fetch },
    );

    // 注意：桩返回 2 条向量，所以这边也要传 2 条（否则会被契约校验挡住）
    await embedding.embed(['第一条', '第二条']);

    expect(requests[0]?.url).toBe('http://127.0.0.1:11434/api/embed');
  });

  it('响应映射：embeddings 原样返回，条数与顺序与输入一致', async () => {
    const { fetch } = stubFetch(200, EMBED_RESPONSE);
    const embedding = createOllamaEmbedding(ollamaSettings(), { fetch });

    const vectors = await embedding.embed(['第一条', '第二条']);

    expect(vectors).toEqual([
      [0.1, 0.2, 0.3],
      [0.4, 0.5, 0.6],
    ]);
  });

  it('空输入 → 返回 []，且完全不发请求（契约第 2 条）', async () => {
    const { fetch, requests } = stubFetch(200, EMBED_RESPONSE);
    const embedding = createOllamaEmbedding(ollamaSettings(), { fetch });

    await expect(embedding.embed([])).resolves.toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it('返回条数与输入不一致 → ProviderCallError（契约第 1 条，不让错位数据流下去）', async () => {
    // 输入 2 条，只回来 1 条
    const { fetch } = stubFetch(200, { model: 'nomic-embed-text', embeddings: [[0.1, 0.2, 0.3]] });
    const embedding = createOllamaEmbedding(ollamaSettings(), { fetch });

    const error = await embedding.embed(['第一条', '第二条']).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    const message = (error as ProviderCallError).message;
    expect(message).toContain('ollama');
    expect(message).toContain('1'); // 返回 1 条
    expect(message).toContain('2'); // 输入 2 条
  });

  it('返回向量维度不一致 → ProviderCallError（契约第 3 条）', async () => {
    const { fetch } = stubFetch(200, {
      model: 'nomic-embed-text',
      embeddings: [
        [0.1, 0.2, 0.3],
        [0.4, 0.5], // 维度不同
      ],
    });
    const embedding = createOllamaEmbedding(ollamaSettings(), { fetch });

    const error = await embedding.embed(['第一条', '第二条']).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    expect((error as ProviderCallError).message).toContain('维度不一致');
  });

  it('响应缺少 embeddings 字段 → 可读错误而不是崩在 undefined', async () => {
    const { fetch } = stubFetch(200, { unexpected: true });
    const embedding = createOllamaEmbedding(ollamaSettings(), { fetch });

    const error = await embedding.embed(['hi']).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    expect((error as ProviderCallError).message).toContain('响应格式');
  });
});

describe('B7.4 · Ollama Embedding 失败路径与工厂路由', () => {
  it('HTTP 500 → ProviderCallError（status 500），消息含 provider 与服务端摘要', async () => {
    const { fetch } = stubFetch(500, { error: 'model "nomic-embed-text" not found' });
    const embedding = createOllamaEmbedding(ollamaSettings(), { fetch });

    const error = await embedding.embed(['hi']).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    const typed = error as ProviderCallError;
    expect(typed.provider).toBe('ollama');
    expect(typed.status).toBe(500);
    expect(typed.message).toContain('500');
  });

  it('连接失败（fetch 抛异常）→ ProviderCallError，status 为 undefined', async () => {
    const fetchStub = (async (): Promise<Response> => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
    }) as typeof fetch;
    const embedding = createOllamaEmbedding(ollamaSettings(), { fetch: fetchStub });

    const error = await embedding.embed(['hi']).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    const typed = error as ProviderCallError;
    expect(typed.status).toBeUndefined();
    expect(typed.message).toContain('连接失败');
  });

  it('超时（AbortSignal.timeout）→ ProviderCallError，消息含超时毫秒数', async () => {
    const hangingFetch = ((
      _input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('aborted'));
        });
      })) as typeof fetch;

    const embedding = createOllamaEmbedding(ollamaSettings(), {
      fetch: hangingFetch,
      timeout_ms: 10,
    });

    const error = await embedding.embed(['hi']).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderCallError);
    const typed = error as ProviderCallError;
    expect(typed.message).toContain('超时');
    expect(typed.message).toContain('10ms');
  });

  it('不需要 api_key：默认注册表能直接路由 ollama（provider / model 正确）', async () => {
    const embedding = await createEmbedding(ollamaSettings());

    expect(embedding).toBeInstanceOf(BaseEmbedding);
    expect(embedding.provider).toBe('ollama');
    expect(embedding.model).toBe('nomic-embed-text');
  });
});
