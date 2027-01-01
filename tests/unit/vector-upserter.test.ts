/**
 * C12 · VectorUpserter（DEV_SPEC C12 / 行 2593-2607）
 *
 * Dense 路径的最后一环：把 `ChunkRecord`（带 dense_vector）写进 VectorStore。
 * 它自己**不算向量**（那是 C8），也**不实现向量库**（那是课 2 B4），
 * 只干三件「编排 + 契约」的事：
 *
 *  1. **幂等主键用 C4 的 `chunk.id`**（`{doc_id}_{index:04d}_{hash8}`）。
 *     spec 原稿写的是「再 hash(source_path + chunk_index + content_hash[:8])」，
 *     但 C4 的 id 就是按这三样拼的 —— 再 hash 一次只是把同一个信息换个马甲，
 *     还会让「检索命中后按 id 反查 chunk」变麻烦。所以直接复用它（决定见 AGENTS.md ADR）。
 *  2. **metadata 压平**：VectorStore 的 metadata 只吃标量（string / number / boolean / null），
 *     而 Chunk.metadata 是任意 JSON（`images` 是数组）。规则：
 *     标量同名保留、非标量转 `{key}_json`、`undefined` 直接跳过。
 *  3. **分批 + trace**：复用 C10 的 `splitBatches`（同一份纯函数，别写第二份），
 *     每批一次 `store.upsert()`，每批进 trace。
 *
 * 幂等靠的是 VectorStore 的 upsert 语义（课 2 契约 2：同 id 是覆盖），
 * 这里只负责「同一个 chunk 两次处理后 id 必须一样」。
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_IMAGE_CAPTIONING, DEFAULT_INGESTION_PATHS } from '@/core/settings';
import { TraceContext } from '@/core/trace/trace_context';
import { parseChunkRecord, type ChunkRecord } from '@/core/types';
import { VectorUpserter, createVectorUpserter } from '@/ingestion/storage/vector_upserter';
import type { VectorRecord } from '@/libs/vector_store/base_vector_store';
import { LibsError } from '@/libs/errors';

import { InMemoryVectorStore } from '../fixtures/vector_store';

/** 记账用的 Fake：记下每次 upsert 的条数，并能在指定批次抛错 */
class RecordingStore extends InMemoryVectorStore {
  readonly batches: number[] = [];
  failOnBatch: number | undefined;

  override async upsert(records: readonly VectorRecord[]): Promise<number> {
    this.batches.push(records.length);
    if (this.failOnBatch !== undefined && this.batches.length - 1 === this.failOnBatch) {
      throw new Error('503 lancedb unavailable');
    }
    return await super.upsert(records);
  }
}

/** 任何 upsert 都被视为 bug 的 Fake（用来断言「空输入不该碰后端」） */
class ForbiddenStore extends InMemoryVectorStore {
  override async upsert(): Promise<number> {
    throw new Error('空输入不应该调用 store.upsert');
  }
}

/** 造一条最小编码结果（dense 3 维，metadata 可覆盖） */
function record(
  id: string,
  text: string,
  options: { dense?: number[] | undefined; metadata?: Record<string, unknown> } = {},
): ChunkRecord {
  return parseChunkRecord({
    id,
    text,
    metadata: options.metadata ?? { source_path: 'docs/a.md', chunk_index: 0 },
    dense_vector: 'dense' in options ? options.dense : [1, 0, 0],
  });
}

function upserter(store = new InMemoryVectorStore(), batchSize = 10): VectorUpserter {
  return new VectorUpserter({ store, batchSize });
}

describe('C12 · 写入与幂等', () => {
  it('三条 record → 库里三条，text 与 id 都对得上', async () => {
    const store = new InMemoryVectorStore();

    const written = await upserter(store).upsert(
      [record('c1', '苹果'), record('c2', '香蕉'), record('c3', '苹果派')],
      new TraceContext(),
    );

    expect(written).toBe(3);
    expect(await store.count()).toBe(3);
    const rows = await store.getByIds(['c1', 'c2', 'c3']);
    expect(rows.map((row) => row.text)).toEqual(['苹果', '香蕉', '苹果派']);
  });

  it('幂等：同一批 upsert 两次 → count 不变（同 id 是覆盖不是新增）', async () => {
    const store = new InMemoryVectorStore();
    const worker = upserter(store);
    const records = [record('c1', '苹果'), record('c2', '香蕉')];

    await worker.upsert(records, new TraceContext());
    await worker.upsert(records, new TraceContext());

    expect(await store.count()).toBe(2);
  });

  it('覆盖语义：同 id 换了 text → 取回的是新 text，count 不变', async () => {
    const store = new InMemoryVectorStore();
    const worker = upserter(store);

    await worker.upsert([record('c1', '旧正文')], new TraceContext());
    await worker.upsert([record('c1', '新正文')], new TraceContext());

    expect(await store.count()).toBe(1);
    expect((await store.getByIds(['c1']))[0]?.text).toBe('新正文');
  });

  it('内容变了 → C4 的 id 也会变 → 库里是新的一条（幂等 ≠ 去重）', async () => {
    const store = new InMemoryVectorStore();
    const worker = upserter(store);

    await worker.upsert([record('docA_0000_11111111', '旧正文')], new TraceContext());
    await worker.upsert([record('docA_0000_22222222', '新正文')], new TraceContext());

    expect(await store.count()).toBe(2); // 旧 id 仍是孤儿，清理是 C14/slice 9 的事
    expect((await store.getByIds(['docA_0000_22222222']))[0]?.text).toBe('新正文');
  });

  it('缺 dense_vector / dense_vector 为空 → LibsError，且一条都没写进去', async () => {
    const store = new InMemoryVectorStore();
    const worker = upserter(store);

    await expect(
      worker.upsert([record('c1', '苹果', { dense: undefined })], new TraceContext()),
    ).rejects.toThrow(LibsError);
    await expect(
      worker.upsert([record('c2', '香蕉', { dense: [] })], new TraceContext()),
    ).rejects.toThrow(LibsError);

    expect(await store.count()).toBe(0);
  });

  it('空输入 → 0，且根本不调用 store.upsert', async () => {
    const written = await upserter(new ForbiddenStore()).upsert([], new TraceContext());

    expect(written).toBe(0);
  });
});

describe('C12 · metadata 压平（VectorStore 只吃标量）', () => {
  it('标量同名保留、非标量转 {key}_json、undefined 跳过、null 保留', async () => {
    const store = new InMemoryVectorStore();

    await upserter(store).upsert(
      [
        record('c1', '正文', {
          metadata: {
            title: 't',
            chunk_index: 2,
            flag: true,
            none: null,
            images: [{ id: 'a1' }],
            extra: undefined,
          },
        }),
      ],
      new TraceContext(),
    );

    const [row] = await store.getByIds(['c1']);
    expect(row?.metadata).toEqual({
      title: 't',
      chunk_index: 2,
      flag: true,
      none: null,
      images_json: '[{"id":"a1"}]',
    });
    expect(row?.metadata).not.toHaveProperty('extra');
  });

  it('只认扁平标量：嵌套对象也走 JSON 字符串（不塞进 metadata 深层）', async () => {
    const store = new InMemoryVectorStore();

    await upserter(store).upsert(
      [record('c1', '正文', { metadata: { position: { page: 0, seq: 1 } } })],
      new TraceContext(),
    );

    const [row] = await store.getByIds(['c1']);
    expect(row?.metadata?.['position_json']).toBe('{"page":0,"seq":1}');
    expect(row?.metadata?.['position']).toBeUndefined();
  });

  it('压平不改变原 record 的 metadata（别让下游改到上游对象）', async () => {
    const source = record('c1', '正文', { metadata: { images: [{ id: 'a1' }] } });
    const snapshot = JSON.stringify(source.metadata);

    await upserter().upsert([source], new TraceContext());

    expect(JSON.stringify(source.metadata)).toBe(snapshot);
  });
});

describe('C12 · 分批、顺序与 trace', () => {
  it('batch_size=2 对 5 条 → store 收到 3 批（2/2/1）', async () => {
    const store = new RecordingStore();
    const records = ['a', 'b', 'c', 'd', 'e'].map((id) => record(id, `正文 ${id}`));

    await upserter(store, 2).upsert(records, new TraceContext());

    expect(store.batches).toEqual([2, 2, 1]);
    expect(await store.count()).toBe(5);
  });

  it('批间顺序稳定：id 与 text 一一对应，没串位', async () => {
    const store = new InMemoryVectorStore();
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5'];
    const records = ids.map((id) => record(id, `正文-${id}`));

    await upserter(store, 2).upsert(records, new TraceContext());

    const rows = await store.getByIds(ids);
    expect(rows.map((row) => row.id)).toEqual(ids);
    expect(rows.map((row) => row.text)).toEqual(ids.map((id) => `正文-${id}`));
  });

  it('trace：每批一条 vector_upsert.batch（带 batch 序号与批大小）+ 一条汇总', async () => {
    const trace = new TraceContext();
    const records = ['a', 'b', 'c'].map((id) => record(id, `正文 ${id}`));

    await upserter(new InMemoryVectorStore(), 2).upsert(records, trace);

    const stages = trace.toDict().stages;
    const batches = stages.filter((stage) => stage.stage === 'vector_upsert.batch');
    expect(batches.map((stage) => stage.data)).toEqual([
      { batch: 0, size: 2 },
      { batch: 1, size: 1 },
    ]);
    const summary = stages.find((stage) => stage.stage === 'vector_upsert');
    expect(summary?.data).toEqual({ record_count: 3, batch_count: 2 });
    expect(stages.every((stage) => stage.duration_ms >= 0)).toBe(true);
  });

  it('某批写库抛错 → 整体抛错，trace 的汇总阶段留下 error', async () => {
    const store = new RecordingStore();
    store.failOnBatch = 0;
    const trace = new TraceContext();

    await expect(
      upserter(store, 1).upsert([record('c1', '苹果'), record('c2', '香蕉')], trace),
    ).rejects.toThrow(/503/);

    const stages = trace.toDict().stages;
    expect(stages.some((stage) => stage.error?.includes('503'))).toBe(true);
    expect(stages.find((stage) => stage.stage === 'vector_upsert')?.error).toBeDefined();
  });

  it('构造期校验 batch_size（配置错在启动就炸，不等到第一批数据）', () => {
    expect(() => new VectorUpserter({ store: new InMemoryVectorStore(), batchSize: 0 })).toThrow(
      LibsError,
    );
    expect(
      () => new VectorUpserter({ store: new InMemoryVectorStore(), batchSize: 1.5 }),
    ).toThrow(LibsError);
  });

  it('createVectorUpserter 按 settings.ingestion.batch_size 装配（store 注入）', async () => {
    const store = new RecordingStore();
    const worker = createVectorUpserter(
      {
        chunk_size: 100,
        chunk_overlap: 10,
        splitter: 'recursive',
        batch_size: 2,
        chunk_refiner: { use_llm: false },
        metadata_enricher: { use_llm: false },
        image_captioning: DEFAULT_IMAGE_CAPTIONING,
        paths: DEFAULT_INGESTION_PATHS,
      },
      { store },
    );

    await worker.upsert(['c1', 'c2', 'c3'].map((id) => record(id, `正文 ${id}`)), new TraceContext());

    expect(store.batches).toEqual([2, 1]);
  });
});
