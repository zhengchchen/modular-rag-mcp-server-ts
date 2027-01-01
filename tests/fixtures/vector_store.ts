/**
 * VectorStore 契约测试夹具
 *
 * 两件东西：
 *  1. `InMemoryVectorStore` —— 纯内存 Fake（Map + 余弦相似度），零 IO，单元测试用；
 *  2. `runVectorStoreContract()` —— **一份**契约测试函数，
 *     单元测试（内存 Fake）与集成测试（真 LanceDB）都调它。
 *     「两套实现跑同一份契约」就是 B4 抽象真的抽象住了的证据（面试可讲）。
 *
 * 集成测试的 makeStore 必须**每次给一个全新的临时目录**，否则用例之间会互相看到数据。
 */
import { describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import {
  BaseVectorStore,
  DEFAULT_TOP_K,
  type VectorHit,
  type VectorQueryOptions,
  type VectorRecord,
} from '@/libs/vector_store/base_vector_store';

/** 余弦相似度（纯函数，Fake 与实验都用它对齐口径） */
function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export class InMemoryVectorStore extends BaseVectorStore {
  readonly backend = 'memory';
  readonly collectionName: string;

  private readonly rows = new Map<string, VectorRecord>();

  constructor(collectionName = 'test_collection') {
    super();
    this.collectionName = collectionName;
  }

  override async upsert(records: readonly VectorRecord[]): Promise<number> {
    this.validateRecords(records); // 基类共享校验：先校验后写 → 原子
    for (const record of records) {
      this.rows.set(record.id, {
        id: record.id,
        vector: [...record.vector],
        text: record.text,
        metadata: { ...(record.metadata ?? {}) },
      });
    }
    return records.length;
  }

  override async query(
    vector: readonly number[],
    options: VectorQueryOptions = {},
  ): Promise<VectorHit[]> {
    if (vector.length === 0) {
      throw new LibsError('query 的向量不能为空');
    }
    const topK = options.topK ?? DEFAULT_TOP_K;
    const hits = [...this.rows.values()].map((record) => {
      const distance = 1 - cosineSimilarity(record.vector, vector);
      return { record, distance, score: this.scoreOf(distance) };
    });
    hits.sort((a, b) => a.distance - b.distance);
    return hits.slice(0, topK);
  }

  override async getByIds(ids: readonly string[]): Promise<VectorRecord[]> {
    return ids
      .map((id) => this.rows.get(id))
      .filter((record): record is VectorRecord => record !== undefined);
  }

  override async deleteByIds(ids: readonly string[]): Promise<number> {
    let deleted = 0;
    for (const id of ids) {
      if (this.rows.delete(id)) {
        deleted += 1;
      }
    }
    return deleted;
  }

  override async count(): Promise<number> {
    return this.rows.size;
  }
}

/** 契约测试里的固定数据：a 与 c 语义相近（cosine 0.99），b 正交 */
const SAMPLE: readonly VectorRecord[] = [
  { id: 'a', vector: [1, 0, 0], text: '苹果', metadata: { source: 'a.md', page: 1 } },
  { id: 'b', vector: [0, 1, 0], text: '香蕉', metadata: { source: 'b.md', page: 2 } },
  { id: 'c', vector: [0.9, 0.1, 0], text: '苹果派', metadata: { source: 'c.md', page: 3 } },
];

export type VectorStoreFactory = () => Promise<BaseVectorStore>;

/**
 * 跑 6 条 VectorStore 契约。
 * @param label 显示在 describe 标题里（'内存 Fake' / 'LanceDB'）
 * @param makeStore 每次调用都必须返回一个**空**的 store
 */
export function runVectorStoreContract(label: string, makeStore: VectorStoreFactory): void {
  describe(`VectorStore 契约 · ${label}`, () => {
    it('契约 1：空输入短路（空数组不报错；空库 query 返回 []）', async () => {
      const store = await makeStore();

      expect(await store.upsert([])).toBe(0);
      expect(await store.getByIds([])).toEqual([]);
      expect(await store.deleteByIds([])).toBe(0);
      expect(await store.query([1, 0, 0])).toEqual([]);
      expect(await store.count()).toBe(0);
    });

    it('契约 2：同一 id 重复 upsert 是覆盖（count 不增长，内容被更新）', async () => {
      const store = await makeStore();
      await store.upsert(SAMPLE);
      expect(await store.count()).toBe(3);

      await store.upsert([
        { id: 'a', vector: [1, 0, 0], text: '苹果（修订版）', metadata: { source: 'a.md', page: 1 } },
      ]);

      expect(await store.count()).toBe(3);
      const [a] = await store.getByIds(['a']);
      expect(a?.text).toBe('苹果（修订版）');
    });

    it('契约 3：query 按 distance 升序 / score 降序，topK 生效且超量不报错', async () => {
      const store = await makeStore();
      await store.upsert(SAMPLE);

      const top2 = await store.query([1, 0, 0], { topK: 2 });
      expect(top2).toHaveLength(2);
      expect(top2[0]?.record.id).toBe('a');
      expect(top2[0]!.score).toBeGreaterThan(top2[1]!.score);
      expect(top2[0]!.score).toBeCloseTo(1, 5); // 与查询向量完全相同 → cosine distance 0
      expect(top2[1]?.record.id).toBe('c');

      const all = await store.query([1, 0, 0], { topK: 99 });
      expect(all).toHaveLength(3);
      expect(all.map((hit) => hit.record.id)).toEqual(['a', 'c', 'b']);
    });

    it('契约 4：metadata 往返一致（string / number / boolean / null 不变形）', async () => {
      const store = await makeStore();
      const metadata = { source: 'guide.md', page: 7, ok: true, note: null };

      await store.upsert([{ id: 'm', vector: [0, 0, 1], text: '带元数据', metadata }]);

      const [record] = await store.getByIds(['m']);
      expect(record?.metadata).toEqual(metadata);
    });

    it('契约 5：getByIds 只返回存在的记录（缺的跳过，不报错）', async () => {
      const store = await makeStore();
      await store.upsert(SAMPLE);

      const found = await store.getByIds(['a', 'missing']);

      expect(found).toHaveLength(1);
      expect(found[0]?.id).toBe('a');
    });

    it('契约 6：deleteByIds 返回实际删除条数，删完再取为空', async () => {
      const store = await makeStore();
      await store.upsert(SAMPLE);

      expect(await store.deleteByIds(['a', 'missing'])).toBe(1);
      expect(await store.count()).toBe(2);
      expect(await store.getByIds(['a'])).toEqual([]);
    });
  });
}
