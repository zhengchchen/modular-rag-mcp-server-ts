/**
 * C8 · DenseEncoder（DEV_SPEC C8 / 行 2542-2548）
 *
 * 它只做一件小事：**把 chunk 的文本喂给 BaseEmbedding，并把结果贴上 chunk_id**。
 * 看着像多余的一层，但它挡三类事故（都是 RAG 里最贵的 bug）：
 *  1. **错位**：向量条数 ≠ chunk 数 → 第 3 个向量其实属于第 4 个 chunk，检索结果全是别人的；
 *  2. **维度漂移**：库里已有 1024 维，这次来 768 维 → 向量库要么炸要么静默补 null（课 2 踩过）；
 *  3. **噪声进向量**：`[IMAGE: 3f2a1b_a1_0]` 这种占位符会被当语义内容，稀释真正的文本。
 *
 * 全是 FakeEmbedding 打桩：不联网、不花钱、结果确定。
 */
import { describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import { DenseEncoder, embeddingTextOf } from '@/ingestion/embedding/dense_encoder';

import { makeChunks } from '../fixtures/chunk';
import { FakeEmbedding } from '../fixtures/embedding';

describe('C8 · DenseEncoder', () => {
  it('输出条数 === chunk 数，且 chunk_id 与顺序一一对应', async () => {
    const encoder = new DenseEncoder({ embedding: new FakeEmbedding({ dimensions: 4 }) });
    const chunks = makeChunks(['第一块', '第二块', '第三块']);

    const encodings = await encoder.encode(chunks);

    expect(encodings).toHaveLength(3);
    expect(encodings.map((item) => item.chunk_id)).toEqual(chunks.map((chunk) => chunk.id));
  });

  it('每条向量维度一致（并等于 embedding 声称的 dimensions）', async () => {
    const encoder = new DenseEncoder({ embedding: new FakeEmbedding({ dimensions: 8 }) });

    const encodings = await encoder.encode(makeChunks(['a 文本', 'b 文本', 'c 文本']));

    for (const encoding of encodings) {
      expect(encoding.vector).toHaveLength(8);
    }
  });

  it('空输入 → []，且**不调用** embedding（不打无意义请求）', async () => {
    const embedding = new FakeEmbedding();
    const encoder = new DenseEncoder({ embedding });

    await expect(encoder.encode([])).resolves.toEqual([]);
    expect(embedding.calls).toHaveLength(0);
  });

  it('送去向量化的是 chunk.text（一次批量调用，顺序不变）', async () => {
    const embedding = new FakeEmbedding();
    const encoder = new DenseEncoder({ embedding });

    await encoder.encode(makeChunks(['第一段', '第二段']));

    expect(embedding.calls).toHaveLength(1); // 批量，不是逐条
    expect(embedding.calls[0]).toEqual(['第一段', '第二段']);
  });

  it('`[IMAGE: id]` 占位符与多余空白在送进 embedding 前被清掉', async () => {
    const embedding = new FakeEmbedding();
    const encoder = new DenseEncoder({ embedding });
    const chunks = makeChunks(['销售分析[IMAGE: 3f2a1b_a1_0]\n\n  同比上升']);

    await encoder.encode(chunks);

    const sent = embedding.calls[0]?.[0] ?? '';
    expect(sent).not.toContain('IMAGE');
    expect(sent).not.toContain('3f2a1b');
    expect(sent).toBe('销售分析 同比上升'); // 折叠空白后再送进去
  });

  it('文本被占位符/空白吃光时用 chunk.id 兜底（绝不给 embedding 送空串）', () => {
    const [chunk] = makeChunks(['[IMAGE: 3f2a1b_a1_0]']);
    const [onlyImage] = makeChunks(['   \n  ']);

    expect(embeddingTextOf(chunk!)).toBe(chunk!.id);
    expect(embeddingTextOf(onlyImage!)).toBe(onlyImage!.id);
  });

  it('embedding 返回条数不对 → LibsError（宁可停，也不让向量与 chunk 错位）', async () => {
    const embedding = new FakeEmbedding({ onEmbed: () => [[1, 2, 3]] });
    const encoder = new DenseEncoder({ embedding });

    await expect(encoder.encode(makeChunks(['一', '二']))).rejects.toBeInstanceOf(LibsError);
    await expect(encoder.encode(makeChunks(['一', '二']))).rejects.toThrow(/条数/);
  });

  it('实际维度与声明的 dimensions 不符 → LibsError（维度漂移必须早发现）', async () => {
    const embedding = new FakeEmbedding({ dimensions: 4, actualDimensions: 6 });
    const encoder = new DenseEncoder({ embedding });

    await expect(encoder.encode(makeChunks(['一']))).rejects.toThrow(/维度/);
  });

  it('embedding 侧抛错 → 原样冒泡（不吞异常，让 pipeline 记 failed）', async () => {
    const embedding = new FakeEmbedding({
      onEmbed: () => {
        throw new Error('429 too many requests');
      },
    });
    const encoder = new DenseEncoder({ embedding });

    await expect(encoder.encode(makeChunks(['一']))).rejects.toThrow(/429/);
  });

  it('不改动入参 chunk（编码是只读消费）', async () => {
    const chunks = makeChunks(['第一段']);
    const snapshot = JSON.stringify(chunks);

    await new DenseEncoder({ embedding: new FakeEmbedding() }).encode(chunks);

    expect(JSON.stringify(chunks)).toBe(snapshot);
  });
});
