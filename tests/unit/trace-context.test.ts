/**
 * C5 前置 · TraceContext 最小兼容层（DEV_SPEC C5 / 行 2454、2477）
 *
 * 为什么课 3 就做它：C5 的 `transform(chunks, trace)` 签名需要它，而完整 Trace
 * 系统（落盘 / 采集器 / 检索链路埋点）在阶段 F（课 5）才做。
 * 所以这里只钉「最小可用」：id 唯一、阶段可记录、能落成 JSON、失败也要留痕。
 */
import { describe, expect, it } from 'vitest';

import { TraceContext, type TraceType } from '@/core/trace/trace_context';

describe('TraceContext · 身份与默认值', () => {
  it('默认 traceType 是 ingestion，traceId 非空', () => {
    const trace = new TraceContext();

    expect(trace.traceType).toBe('ingestion');
    expect(trace.traceId.length).toBeGreaterThan(8);
  });

  it('两次创建得到不同 traceId（uuid，不是计数器）', () => {
    expect(new TraceContext().traceId).not.toBe(new TraceContext().traceId);
  });

  it('可以指定 traceType（ingestion / query / evaluation）并透传', () => {
    const types: TraceType[] = ['ingestion', 'query', 'evaluation'];

    for (const traceType of types) {
      expect(new TraceContext({ traceType }).traceType).toBe(traceType);
    }
  });
});

describe('TraceContext · 记录阶段', () => {
  it('recordStage 记录阶段名、附加数据和顺序', () => {
    const trace = new TraceContext();

    trace.recordStage('load', { data: { pageCount: 3 } });
    trace.recordStage('split', { data: { chunkCount: 12 } });

    const dict = trace.toDict();
    expect(dict.stages.map((s) => s.stage)).toEqual(['load', 'split']);
    expect(dict.stages[0]?.data).toEqual({ pageCount: 3 });
  });

  it('不传 durationMs 时记 0（不编造耗时）', () => {
    const trace = new TraceContext();

    trace.recordStage('load');

    expect(trace.toDict().stages[0]?.duration_ms).toBe(0);
  });

  it('measure 记录真实耗时并原样返回结果', async () => {
    const trace = new TraceContext();

    const value = await trace.measure('embed', async () => {
      await new Promise((resolve) => setTimeout(resolve, 12));
      return 42;
    });

    expect(value).toBe(42);
    const stage = trace.toDict().stages[0];
    expect(stage?.stage).toBe('embed');
    expect(stage?.duration_ms).toBeGreaterThanOrEqual(10);
  });

  it('measure 里抛错：仍然留痕（带 error 消息）并把错误原样抛出', async () => {
    const trace = new TraceContext();

    await expect(
      trace.measure('store', async () => {
        throw new Error('lancedb 挂了');
      }),
    ).rejects.toThrow('lancedb 挂了');

    const stage = trace.toDict().stages[0];
    expect(stage?.stage).toBe('store');
    expect(stage?.error).toContain('lancedb 挂了');
  });
});

describe('TraceContext · 输出与收尾', () => {
  it('toDict 字段用 snake_case，可直接 JSON.stringify（F 阶段写 traces.jsonl 复用）', () => {
    const trace = new TraceContext();
    trace.recordStage('load');

    const dict = trace.toDict();

    expect(dict.trace_id).toBe(trace.traceId);
    expect(dict.trace_type).toBe('ingestion');
    expect(typeof dict.created_at).toBe('string');
    expect(dict.finished_at).toBeNull();
    expect(() => JSON.stringify(dict)).not.toThrow();
  });

  it('finish 填上 finished_at，且幂等（第二次不覆盖第一次）', () => {
    const trace = new TraceContext();

    trace.finish();
    const first = trace.toDict().finished_at;
    trace.finish();

    expect(first).not.toBeNull();
    expect(trace.toDict().finished_at).toBe(first);
  });
});
