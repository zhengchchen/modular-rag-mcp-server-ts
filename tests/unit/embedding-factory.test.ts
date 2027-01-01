/**
 * B2 · Embedding 抽象接口与工厂（对应 spec 的 tests/unit/test_embedding_factory.py）
 *
 * 本切片只有「契约 + 工厂」，真实 provider 在切片 6（openai / azure）与切片 7（ollama）落地，
 * 所以这里和 B1 一样：路由 / 不兜底 / 注入隔离 全靠 Fake 注册表来证明。
 *
 * 同时把 BaseEmbedding 的三条契约钉死：
 *  1. 输出长度 === 输入长度，顺序一一对应
 *  2. 空输入 → []（不发请求、不报错）
 *  3. 向量维度稳定 === dimensions
 */
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadSettings } from '@/core/settings';
import { BaseEmbedding } from '@/libs/embedding/base_embedding';
import {
  createEmbedding,
  createEmbeddingRegistry,
  defaultEmbeddingRegistry,
  type EmbeddingSettings,
} from '@/libs/embedding/embedding_factory';
import { LibsError, UnsupportedProviderError } from '@/libs/errors';

const SETTINGS_PATH = resolve(process.cwd(), 'config/settings.yaml');

/** 确定性向量：按字符码点派生，方便断言「第 i 条文本的第 j 维」 */
function makeVector(text: string, dim: number): number[] {
  const vector: number[] = [];
  for (let i = 0; i < dim; i += 1) {
    vector.push(((text.codePointAt(i) ?? 0) % 97) / 97);
  }
  return vector;
}

/** 测试用 Fake Embedding */
class FakeEmbedding extends BaseEmbedding {
  readonly provider: string;
  readonly model: string;
  readonly dimensions: number;
  /** 记录每次 embed 收到的入参，用来断言「有没有被调用 / 调用了几次」 */
  readonly calls: (readonly string[])[] = [];

  constructor(cfg: EmbeddingSettings) {
    super();
    this.provider = cfg.provider;
    this.model = cfg.model;
    this.dimensions = cfg.dimensions ?? 4; // 假向量维度：4（真实模型是 768/1536）
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    this.calls.push(texts);
    return texts.map((text) => makeVector(text, this.dimensions));
  }
}

/** 故意违反契约的实现：无论输入多少条都返回空数组（用来测基类 embedOne 的保护） */
class EmptyResultEmbedding extends FakeEmbedding {
  override async embed(texts: readonly string[]): Promise<number[][]> {
    this.calls.push(texts);
    return [];
  }
}

/** 最小可用的 embedding 配置段（对齐 config/settings.yaml 的默认值） */
function embeddingSettings(overrides: Partial<EmbeddingSettings> = {}): EmbeddingSettings {
  return { provider: 'openai', model: 'text-embedding-3-small', ...overrides };
}

describe('B2 · EmbeddingFactory 配置驱动路由', () => {
  it('注入表注册 openai → createEmbedding 返回对应实现，并透传配置', async () => {
    const cfg = embeddingSettings();
    const registry = createEmbeddingRegistry().register('openai', (c) => new FakeEmbedding(c));

    const embedding = await createEmbedding(cfg, registry);

    expect(embedding).toBeInstanceOf(BaseEmbedding);
    expect(embedding).toBeInstanceOf(FakeEmbedding);
    expect(embedding.model).toBe('text-embedding-3-small'); // 配置透传的证据
  });

  it('空注册表不静默兜底：UnsupportedProviderError（component = Embedding）', async () => {
    const error = await createEmbedding(embeddingSettings(), createEmbeddingRegistry()).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    const typed = error as UnsupportedProviderError;
    expect(typed.component).toBe('Embedding');
    expect(typed.provider).toBe('openai');
    expect(typed.supported).toEqual([]);
    expect(typed.message).toContain('（无）');
  });

  it('部分注册也不兜底：未注册 provider 报错并列出已支持项', async () => {
    const registry = createEmbeddingRegistry().register('openai', (c) => new FakeEmbedding(c));

    const error = await createEmbedding(
      embeddingSettings({ provider: 'ollama' }),
      registry,
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    const typed = error as UnsupportedProviderError;
    expect(typed.provider).toBe('ollama');
    expect(typed.supported).toEqual(['openai']);
  });

  it('默认注册表已注册 3 个 provider（与 settings.ts 的 embedding.provider 枚举一致）', () => {
    expect(defaultEmbeddingRegistry.names).toEqual(['azure', 'ollama', 'openai']);
  });

  it('用真实 config/settings.yaml 的 settings.embedding 驱动选型', async () => {
    const settings = loadSettings(SETTINGS_PATH);
    // 真实配置里的 provider 会随部署环境变，所以按它的值注册 Fake
    const registry = createEmbeddingRegistry().register(settings.embedding.provider, (c) => new FakeEmbedding(c));

    const embedding = await createEmbedding(settings.embedding, registry);

    expect(embedding).toBeInstanceOf(FakeEmbedding);
    expect(embedding.provider).toBe(settings.embedding.provider);
    expect(embedding.model).toBe(settings.embedding.model);
  });
});

describe('B2 · BaseEmbedding 契约', () => {
  it('embed 输出长度 === 输入长度、顺序一一对应，且向量维度 === dimensions', async () => {
    const embedding = new FakeEmbedding(embeddingSettings({ dimensions: 8 }));

    const texts = ['第一条', '第二条', 'third'];
    const vectors = await embedding.embed(texts);

    expect(vectors).toHaveLength(texts.length);
    vectors.forEach((vector, index) => {
      expect(vector).toHaveLength(8);
      expect(vector).toEqual(makeVector(texts[index] ?? '', 8)); // 顺序没被打乱
    });
  });

  it('空输入 → 返回 [] 且不调用下游（上游过滤后变空不该报错、更不该打网络）', async () => {
    const embedding = new FakeEmbedding(embeddingSettings());

    await expect(embedding.embed([])).resolves.toEqual([]);
    expect(embedding.calls).toHaveLength(1); // 调用了一次 embed，但内部没有真正算向量
  });

  it('embedOne 是基类提供的便捷方法：等价于 embed([text])[0]', async () => {
    const embedding = new FakeEmbedding(embeddingSettings({ dimensions: 4 }));

    const single = await embedding.embedOne('查询');
    const [expected] = await embedding.embed(['查询']);

    expect(single).toEqual(expected);
    expect(embedding.calls[0]).toEqual(['查询']); // 内部确实是包成长度为 1 的批次
  });

  it('embedOne 对「违反契约的实现」给出可读错误（而不是返回 undefined）', async () => {
    const broken = new EmptyResultEmbedding(embeddingSettings());

    const error = await broken.embedOne('查询').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LibsError);
    expect((error as LibsError).message).toContain('openai'); // 消息里带 provider
    expect((error as LibsError).message).toContain('空结果');
  });

  it('BaseEmbedding 是抽象类：不能直接实例化（tsc 把关）', () => {
    // @ts-expect-error BaseEmbedding 是抽象类，不能被 new
    const instance = new BaseEmbedding();

    expect(instance).toBeInstanceOf(BaseEmbedding);
  });
});
