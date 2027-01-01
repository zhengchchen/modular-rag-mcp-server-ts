/**
 * B7.6 · LanceDB VectorStore 集成测试（本仓库第一个 tests/integration）
 *
 * 三块：
 *  1. 对**真 LanceDB** 跑与单元测试**同一份** `runVectorStoreContract`
 *     ——「两套实现同一契约」= B4 抽象真的抽象住了；
 *  2. 落盘：新建 store 实例重连同一目录仍读得到（内存 Fake 没有的性质）；
 *  3. 维度守卫：跨批维度不同必须报错（实测 LanceDB 自己会静默 pad `null`）。
 *
 * 所有库都建在 `os.tmpdir()` 的临时目录里，`afterAll` 删掉 —— 不写仓库的 `data/`。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import { LanceDbStore } from '@/libs/vector_store/lancedb_store';
import type { VectorStoreSettings } from '@/libs/vector_store/vector_store_factory';

import { runVectorStoreContract } from '../fixtures/vector_store';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-lancedb-test-'));
  dirs.push(dir);
  return dir;
}

function storeSettings(dir: string, collectionName = 'test_collection'): VectorStoreSettings {
  return { backend: 'lancedb', persist_directory: dir, collection_name: collectionName };
}

/** 每次给一个全新临时目录 —— 契约用例之间不能互相看见数据 */
async function freshStore(): Promise<LanceDbStore> {
  return await LanceDbStore.open(storeSettings(tempDir()));
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

runVectorStoreContract('LanceDB（真库）', freshStore);

describe('B7.6 · LanceDB 落盘与维度守卫', () => {
  it('落盘：新建实例重连同一目录，数据还在（内存实现没有的性质）', async () => {
    const dir = tempDir();
    const first = await LanceDbStore.open(storeSettings(dir));
    await first.upsert([
      { id: 'p1', vector: [1, 0, 0], text: '落盘的块', metadata: { source: 'x.md' } },
    ]);

    const second = await LanceDbStore.open(storeSettings(dir));

    expect(await second.count()).toBe(1);
    const [record] = await second.getByIds(['p1']);
    expect(record?.text).toBe('落盘的块');
    expect(record?.metadata).toEqual({ source: 'x.md' });
  });

  it('跨批维度不一致 → LibsError，且脏数据没写进去', async () => {
    const store = await freshStore();
    await store.upsert([{ id: 'a', vector: [1, 0, 0], text: '三维' }]);

    await expect(store.upsert([{ id: 'b', vector: [1, 0], text: '二维' }])).rejects.toThrow(LibsError);
    await expect(store.upsert([{ id: 'c', vector: [1, 0], text: '二维' }])).rejects.toThrow(
      /写入的向量维度（2）与集合 "test_collection" 已有的（3）不一致/,
    );

    expect(await store.count()).toBe(1);
  });

  it('查询维度不一致 → LibsError（带「维度」提示，而不是裸的 Lance 报错）', async () => {
    const store = await freshStore();
    await store.upsert([{ id: 'a', vector: [1, 0, 0], text: '三维' }]);

    await expect(store.query([1, 0])).rejects.toThrow(/查询的向量维度（2）/);
  });

  it('表被删空后 query 返回 []（不是报错）', async () => {
    const store = await freshStore();
    await store.upsert([{ id: 'a', vector: [1, 0, 0], text: 'x' }]);
    await store.deleteByIds(['a']);

    expect(await store.count()).toBe(0);
    expect(await store.query([1, 0, 0])).toEqual([]);
  });

  it('id 含单引号也不会拼坏 SQL（转义成两个单引号）', async () => {
    const store = await freshStore();
    const weirdId = "chunk'1";
    await store.upsert([{ id: weirdId, vector: [1, 0, 0], text: '带引号的 id' }]);

    const [record] = await store.getByIds([weirdId]);
    expect(record?.text).toBe('带引号的 id');
    expect(await store.deleteByIds([weirdId])).toBe(1);
  });
});
