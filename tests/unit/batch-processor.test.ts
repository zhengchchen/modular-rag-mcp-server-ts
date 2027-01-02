/**
 * C10 · BatchProcessor（DEV_SPEC C10 / 行 2558-2564）
 *
 * 为什么要有「分批」这一层：embedding API 对 batch 有上限（条数 / token 数），
 * 而一个 PDF 切出来可能是几百块。分批是**工程约束**，不是算法：
 *  - 每批独立调用 → 失败只坏一批（至少能定位是哪批）；
 *  - **顺序必须稳定**：批内保序 + 批间按原顺序拼接，否则向量与 chunk 错位；
 *  - 每批耗时进 trace（课 5 的耗时瀑布图 / Dashboard 的 Ingestion 追踪靠它）。
 *
 * 这一层同时是「两路编码的汇合点」：dense（远端、贵、慢）+ sparse（本地、快）
 * 在同一批上分别跑，最后合成 `ChunkRecord`。
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_IMAGE_CAPTIONING, DEFAULT_INGESTION_PATHS } from '@/core/settings';
import { TraceContext } from '@/core/trace/trace_context';
import {
  BatchProcessor,
  createBatchProcessor,
  splitBatches,
} from '@/ingestion/embedding/batch_processor';
import { DenseEncoder } from '@/ingestion/embedding/dense_encoder';
import { SparseEncoder } from '@/ingestion/embedding/sparse_encoder';
import { LibsError } from '@/libs/errors';

import { makeChunks } from '../fixtures/chunk';
import { FakeEmbedding } from '../fixtures/embedding';

const whitespace = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token !== '');

function processor(embedding: FakeEmbedding, batchSize: number): BatchProcessor {
  return new BatchProcessor({
    batchSize,
    dense: new DenseEncoder({ embedding }),
    sparse: new SparseEncoder({ tokenize: whitespace }),
  });
}

describe('C10 · splitBatches（纯函数）', () => {
  it('batch_size=2 对 5 条 → 3 批（2/2/1），顺序与内容都不变', () => {
    expect(splitBatches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('能整除时不产生空批', () => {
    expect(splitBatches(['a', 'b', 'c', 'd'], 2)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('batch_size 大于总数 → 1 批；空输入 → 0 批', () => {
    expect(splitBatches([1, 2], 100)).toEqual([[1, 2]]);
    expect(splitBatches([], 2)).toEqual([]);
  });

  it('batch_size 非法（0 / 负数 / 小数）→ LibsError（配置错了要早说）', () => {
    expect(() => splitBatches([1], 0)).toThrow(LibsError);
    expect(() => splitBatches([1], -3)).toThrow(LibsError);
    expect(() => splitBatches([1], 1.5)).toThrow(LibsError);
  });
});

describe('C10 · BatchProcessor', () => {
  it('batch_size=2 对 5 chunks → embedding 被调 3 次，每次 2/2/1 条', async () => {
    const embedding = new FakeEmbedding({ dimensions: 4 });
    const chunks = makeChunks(['一 aa', '二 bb', '三 cc', '四 dd', '五 ee']);

    await processor(embedding, 2).process(chunks, new TraceContext());

    expect(embedding.calls.map((call) => call.length)).toEqual([2, 2, 1]);
  });

  it('输出顺序稳定：与输入 chunk 一一对应（批间拼接不改变顺序）', async () => {
    const embedding = new FakeEmbedding({ dimensions: 4 });
    const chunks = makeChunks(['一 aa', '二 bb', '三 cc', '四 dd', '五 ee']);

    const records = await processor(embedding, 2).process(chunks, new TraceContext());

    expect(records.map((record) => record.id)).toEqual(chunks.map((chunk) => chunk.id));
    expect(records.map((record) => record.text)).toEqual(chunks.map((chunk) => chunk.text));
  });

  it('每条 ChunkRecord 同时带 dense_vector 与 sparse_vector', async () => {
    const embedding = new FakeEmbedding({ dimensions: 4 });

    const [record] = await processor(embedding, 2).process(
      makeChunks(['aa aa bb']),
      new TraceContext(),
    );

    expect(record?.dense_vector).toHaveLength(4);
    expect(record?.sparse_vector).toEqual({ terms: { aa: 2, bb: 1 }, doc_length: 3 });
  });

  it('metadata 是深拷贝：改输出不影响输入 chunk', async () => {
    const embedding = new FakeEmbedding({ dimensions: 4 });
    const chunks = makeChunks(['一 aa']);
    const snapshot = JSON.stringify(chunks);

    const [record] = await processor(embedding, 2).process(chunks, new TraceContext());
    (record?.metadata as Record<string, unknown>)['title'] = '被改了';

    expect(JSON.stringify(chunks)).toBe(snapshot);
  });

  it('trace：每批各记一次 dense_encoder / sparse_encoder（带 batch 序号与批大小）', async () => {
    const embedding = new FakeEmbedding({ dimensions: 4 });
    const trace = new TraceContext();

    await processor(embedding, 2).process(makeChunks(['a1 b1', 'a2 b2', 'a3 b3']), trace);

    const stages = trace.toDict().stages;
    const dense = stages.filter((stage) => stage.stage === 'dense_encoder');
    const sparse = stages.filter((stage) => stage.stage === 'sparse_encoder');

    expect(dense).toHaveLength(2);
    expect(dense.map((stage) => stage.data)).toEqual([
      { batch: 0, size: 2 },
      { batch: 1, size: 1 },
    ]);
    expect(sparse).toHaveLength(2);
    expect(dense.every((stage) => stage.duration_ms >= 0)).toBe(true);
  });

  it('trace：batch_processor 汇总阶段记 chunk 数与批数', async () => {
    const trace = new TraceContext();

    await processor(new FakeEmbedding({ dimensions: 4 }), 2).process(
      makeChunks(['a1', 'a2', 'a3', 'a4', 'a5']),
      trace,
    );

    const summary = trace.toDict().stages.find((stage) => stage.stage === 'batch_processor');
    expect(summary?.data).toEqual({ chunk_count: 5, batch_count: 3 });
  });

  it('空输入 → []，不调 embedding，也没有 dense/sparse 阶段', async () => {
    const embedding = new FakeEmbedding();
    const trace = new TraceContext();

    const records = await processor(embedding, 2).process([], trace);

    expect(records).toEqual([]);
    expect(embedding.calls).toHaveLength(0);
    expect(trace.toDict().stages.map((stage) => stage.stage)).toEqual(['batch_processor']);
  });

  it('某批 embedding 抛错 → 整批流程抛错，且 trace 留下 error 痕迹', async () => {
    const embedding = new FakeEmbedding({
      onEmbed: () => {
        throw new Error('503 service unavailable');
      },
    });
    const trace = new TraceContext();

    await expect(processor(embedding, 2).process(makeChunks(['a1', 'a2']), trace)).rejects.toThrow(
      /503/,
    );

    const stages = trace.toDict().stages;
    expect(stages.some((stage) => stage.error?.includes('503'))).toBe(true);
    expect(stages.find((stage) => stage.stage === 'batch_processor')?.error).toBeDefined();
  });

  it('构造期校验 batch_size（配置错在启动就炸，不等到第一批数据）', () => {
    expect(
      () =>
        new BatchProcessor({
          batchSize: 0,
          dense: new DenseEncoder({ embedding: new FakeEmbedding() }),
          sparse: new SparseEncoder(),
        }),
    ).toThrow(LibsError);
  });

  it('createBatchProcessor 按 settings.ingestion.batch_size 装配（embedding 注入）', async () => {
    const embedding = new FakeEmbedding({ dimensions: 2 });
    const worker = createBatchProcessor(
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
      { embedding },
    );

    await worker.process(makeChunks(['a1', 'a2', 'a3']), new TraceContext());

    expect(embedding.calls.map((call) => call.length)).toEqual([2, 1]);
  });
});

describe('C10 + F5 · BatchProcessor 的批进度回调（Dashboard 进度条要用）', () => {
  it('onBatch 每批完成后调一次，参数是「第几批（1-based）/ 共几批」', async () => {
    const embedding = new FakeEmbedding({ dimensions: 4 });
    const seen: Array<[number, number]> = [];

    const records = await processor(embedding, 2).process(
      makeChunks(['a1', 'a2', 'a3', 'a4', 'a5']),
      new TraceContext(),
      { onBatch: (batch, total) => seen.push([batch, total]) },
    );

    expect(records).toHaveLength(5);
    expect(seen).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it('空输入 → 一批都没跑，onBatch 一次都不调', async () => {
    const seen: Array<[number, number]> = [];

    await processor(new FakeEmbedding(), 2).process([], new TraceContext(), {
      onBatch: (batch, total) => seen.push([batch, total]),
    });

    expect(seen).toEqual([]);
  });

  it('不传第三个参数 → 行为不变（结果照旧）', async () => {
    const records = await processor(new FakeEmbedding({ dimensions: 2 }), 2).process(
      makeChunks(['a1', 'a2', 'a3']),
      new TraceContext(),
    );

    expect(records.map((record) => record.id)).toEqual(makeChunks(['a1', 'a2', 'a3']).map((c) => c.id));
  });
});
