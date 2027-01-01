/**
 * B4 · BaseVectorStore 契约与基类共享校验（对应 spec 的 tests/unit/test_vector_store_factory.py 前半）
 *
 * 分成两块：
 *  1. `runVectorStoreContract` —— 6 条契约，跑在**内存 Fake** 上（零 IO，秒过）；
 *     集成测试 `tests/integration/lancedb-store.test.ts` 会对真 LanceDB 再跑**同一份**函数。
 *  2. 基类 `validateRecords` 的三个错误分支 + 「抽象类不能 new」的编译期守卫。
 */
import { describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import { BaseVectorStore } from '@/libs/vector_store/base_vector_store';

import { InMemoryVectorStore, runVectorStoreContract } from '../fixtures/vector_store';

runVectorStoreContract('内存 Fake', async () => new InMemoryVectorStore('contract_test'));

describe('B4 · BaseVectorStore 基类共享校验（validateRecords）', () => {
  it('空 id → LibsError，消息指出是第几条', async () => {
    const store = new InMemoryVectorStore();
    await expect(store.upsert([{ id: '   ', vector: [1, 0], text: 'x' }])).rejects.toThrow(LibsError);
    await expect(store.upsert([{ id: '   ', vector: [1, 0], text: 'x' }])).rejects.toThrow(/第 0 条记录的 id 为空/);
  });

  it('空 vector → LibsError（消息带 id）', async () => {
    const store = new InMemoryVectorStore();
    await expect(store.upsert([{ id: 'a', vector: [], text: 'x' }])).rejects.toThrow(
      /记录 "a" 的 vector 为空/,
    );
  });

  it('同批向量维度不一致 → LibsError（消息带两条的维度）', async () => {
    const store = new InMemoryVectorStore();
    await expect(
      store.upsert([
        { id: 'a', vector: [1, 0, 0], text: 'a' },
        { id: 'b', vector: [1, 0], text: 'b' },
      ]),
    ).rejects.toThrow(/同批向量维度不一致：第 0 条 3 维，第 1 条（id=b）2 维/);
  });

  it('校验失败时不产生半截写入（先校验后写 → 原子）', async () => {
    const store = new InMemoryVectorStore();
    await expect(
      store.upsert([
        { id: 'ok', vector: [1, 0], text: '合法' },
        { id: '', vector: [1, 0], text: '非法' },
      ]),
    ).rejects.toThrow(LibsError);
    expect(await store.count()).toBe(0);
  });

  it('空 query 向量 → LibsError', async () => {
    const store = new InMemoryVectorStore();
    await expect(store.query([])).rejects.toThrow(/query 的向量不能为空/);
  });

  it('抽象类不能被 new（由 tsc 守，不是注释）', () => {
    const attempt = (): unknown => {
      // @ts-expect-error BaseVectorStore 是抽象类，不能直接实例化
      return new BaseVectorStore();
    };
    expect(typeof attempt).toBe('function');
  });
});
