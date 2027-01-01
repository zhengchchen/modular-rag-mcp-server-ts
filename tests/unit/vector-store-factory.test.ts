/**
 * B4 · VectorStore 工厂（对应 spec 的 tests/unit/test_vector_store_factory.py 后半）
 *
 * 与其他工厂的差别：
 *  选型键是 **`cfg.backend`**（不是 `provider`，也不是 `splitter`）——与
 *  `config/settings.yaml` 的 `vector_store.backend` 同名。
 *
 * 注意：这里**不调用默认表去造真 store**（那会真的 connect 出 `./data/db/lancedb` 目录）。
 * 默认表只断言「注册了谁」，创建路由一律走注入的 Fake 表。
 */
import { describe, expect, it } from 'vitest';

import { LibsError, UnsupportedProviderError } from '@/libs/errors';
import {
  BaseVectorStore,
  type VectorHit,
  type VectorQueryOptions,
  type VectorRecord,
} from '@/libs/vector_store/base_vector_store';
import {
  createVectorStore,
  createVectorStoreRegistry,
  defaultVectorStoreRegistry,
  type VectorStoreSettings,
} from '@/libs/vector_store/vector_store_factory';

/** 测试用 Fake：只关心「工厂有没有按配置建对、配置有没有透传」 */
class FakeVectorStore extends BaseVectorStore {
  readonly backend: string;
  readonly collectionName: string;
  readonly seen: VectorStoreSettings;

  constructor(cfg: VectorStoreSettings) {
    super();
    this.backend = cfg.backend;
    this.collectionName = cfg.collection_name;
    this.seen = cfg;
  }

  override async upsert(_records: readonly VectorRecord[]): Promise<number> {
    return 0;
  }

  override async query(
    _vector: readonly number[],
    _options?: VectorQueryOptions,
  ): Promise<VectorHit[]> {
    return [];
  }

  override async getByIds(_ids: readonly string[]): Promise<VectorRecord[]> {
    return [];
  }

  override async deleteByIds(_ids: readonly string[]): Promise<number> {
    return 0;
  }

  override async count(): Promise<number> {
    return 0;
  }
}

function vectorStoreSettings(overrides: Partial<VectorStoreSettings> = {}): VectorStoreSettings {
  return {
    backend: 'lancedb',
    persist_directory: './data/db/lancedb',
    collection_name: 'knowledge_hub',
    ...overrides,
  };
}

describe('B4 · VectorStoreFactory 配置驱动路由', () => {
  it('注入表注册 lancedb → 返回对应实现，配置透传（persist_directory / collection_name）', async () => {
    const cfg = vectorStoreSettings({
      persist_directory: '/tmp/other-dir',
      collection_name: 'my_hub',
    });
    const registry = createVectorStoreRegistry().register('lancedb', (c) => new FakeVectorStore(c));

    const store = await createVectorStore(cfg, registry);

    expect(store).toBeInstanceOf(BaseVectorStore);
    expect(store).toBeInstanceOf(FakeVectorStore);
    expect(store.backend).toBe('lancedb');
    expect(store.collectionName).toBe('my_hub');
    expect((store as FakeVectorStore).seen.persist_directory).toBe('/tmp/other-dir');
  });

  it('空注册表不静默兜底：UnsupportedProviderError（component = VectorStore）', async () => {
    const registry = createVectorStoreRegistry(); // 一个都没注册

    await expect(createVectorStore(vectorStoreSettings(), registry)).rejects.toThrow(
      UnsupportedProviderError,
    );

    const error = await createVectorStore(vectorStoreSettings(), registry).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LibsError);
    expect((error as UnsupportedProviderError).component).toBe('VectorStore');
    expect((error as UnsupportedProviderError).provider).toBe('lancedb');
    expect((error as UnsupportedProviderError).supported).toEqual([]);
  });

  it('默认表注册了 lancedb，且 chroma / qdrant / pinecone 尚未注册（不静默兜底）', () => {
    expect(defaultVectorStoreRegistry.has('lancedb')).toBe(true);
    expect(defaultVectorStoreRegistry.names).toEqual(['lancedb']);

    expect(defaultVectorStoreRegistry.has('chroma')).toBe(false);
    expect(defaultVectorStoreRegistry.has('qdrant')).toBe(false);
    expect(defaultVectorStoreRegistry.has('pinecone')).toBe(false);
  });

  it('配置写 chroma（zod 枚举合法但未实现）→ 报错消息列出已支持 lancedb', async () => {
    const registry = createVectorStoreRegistry().register('lancedb', (c) => new FakeVectorStore(c));

    const error = await createVectorStore(vectorStoreSettings({ backend: 'chroma' }), registry).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    expect((error as Error).message).toContain('chroma');
    expect((error as Error).message).toContain('lancedb');
  });

  it('注入 Fake 注册表不污染默认表（注入 chroma 后默认表仍只有 lancedb）', async () => {
    const registry = createVectorStoreRegistry().register('chroma', (c) => new FakeVectorStore(c));

    const store = await createVectorStore(vectorStoreSettings({ backend: 'chroma' }), registry);

    expect(store.backend).toBe('chroma');
    expect(registry.has('chroma')).toBe(true);
    expect(defaultVectorStoreRegistry.has('chroma')).toBe(false);
    expect(defaultVectorStoreRegistry.names).toEqual(['lancedb']);
  });

  it('createVectorStore 是 async（真实后端 connect 是 Promise）', async () => {
    const registry = createVectorStoreRegistry().register('lancedb', (c) => new FakeVectorStore(c));

    const pending = createVectorStore(vectorStoreSettings(), registry);

    expect(pending).toBeInstanceOf(Promise);
    await pending;
  });
});
