/**
 * C5/C6 共享契约 · BaseTransform
 *
 * 为什么单独一个文件：spec 的「**单个 chunk 处理异常不影响其他 chunk，保留原文**」
 * 不是某一个 transform 的要求，而是所有 transform（refiner / enricher / captioner）
 * 的共同契约。所以它实现成基类的模板方法 `transformEach`，这里用一个最小的
 * 子类（FlakyTransform）把共享行为钉死 —— 三个实现都不用各写一遍 try/catch。
 */
import { describe, expect, it } from 'vitest';

import { TraceContext } from '@/core/trace/trace_context';
import { parseChunk, type Chunk } from '@/core/types';
import { BaseTransform } from '@/ingestion/transform/base_transform';

import { makeChunks } from '../fixtures/chunk';

/** 最小子类：把「处理逻辑」写成「前缀 + 遇到『爆炸』就抛错」 */
class FlakyTransform extends BaseTransform {
  readonly name = 'flaky';

  override async transform(chunks: readonly Chunk[], trace: TraceContext): Promise<Chunk[]> {
    if (this.isEmpty(chunks)) {
      return [];
    }
    return await this.transformEach(chunks, trace, (chunk) => {
      if (chunk.text.includes('爆炸')) {
        throw new Error('这一块处理炸了');
      }
      const next = this.copyChunk(chunk);
      next.text = `已处理:${next.text}`;
      return Promise.resolve(next);
    });
  }
}

describe('C5/C6 · BaseTransform 共享契约', () => {
  it('逐块处理：正常块被改写，数量与顺序不变', async () => {
    const chunks = makeChunks(['甲。', '乙。', '丙。']);

    const result = await new FlakyTransform().transform(chunks, new TraceContext());

    expect(result.map((chunk) => chunk.text)).toEqual(['已处理:甲。', '已处理:乙。', '已处理:丙。']);
    expect(result.map((chunk) => chunk.id)).toEqual(chunks.map((chunk) => chunk.id));
  });

  it('单块抛错 → 该块保留原文，其余块照常处理（不中断整批）', async () => {
    const chunks = makeChunks(['甲。', '这块会爆炸。', '丙。']);

    const result = await new FlakyTransform().transform(chunks, new TraceContext());

    expect(result.map((chunk) => chunk.text)).toEqual(['已处理:甲。', '这块会爆炸。', '已处理:丙。']);
    expect(result).toHaveLength(3);
  });

  it('有块失败时 trace 记一条 {name}.fallback（failed_chunks 数量）', async () => {
    const trace = new TraceContext();

    await new FlakyTransform().transform(makeChunks(['甲。', '会爆炸。', '也会爆炸。']), trace);

    const stage = trace.toDict().stages.find((record) => record.stage === 'flaky.fallback');
    expect(stage?.data).toEqual({ failed_chunks: 2 });
  });

  it('没有块失败 → 不记 fallback 阶段（trace 里不该有噪音）', async () => {
    const trace = new TraceContext();

    await new FlakyTransform().transform(makeChunks(['甲。']), trace);

    expect(trace.toDict().stages).toEqual([]);
  });

  it('copyChunk 是深拷贝：改返回值不影响入参（metadata 里的对象也不共享）', () => {
    const [chunk] = makeChunks(['甲。']);
    const transform = new FlakyTransform();

    const copy = transform.copyChunk(chunk!);
    copy.text = '被改了';
    copy.metadata['chunk_index'] = 999;

    expect(chunk?.text).toBe('甲。');
    expect(chunk?.metadata['chunk_index']).toBe(0);
  });

  it('copyChunk 的产物仍然过 zod 校验（形状不会在变换中被弄坏）', () => {
    const [chunk] = makeChunks(['甲。']);
    const transform = new FlakyTransform();

    const copy = transform.copyChunk(chunk!);

    expect(() => parseChunk(copy)).not.toThrow();
  });

  it('isEmpty 短路：空数组 → []', async () => {
    await expect(new FlakyTransform().transform([], new TraceContext())).resolves.toEqual([]);
  });
});
