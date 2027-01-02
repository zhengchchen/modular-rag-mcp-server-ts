/**
 * C5 前置 · TraceContext 最小兼容层（DEV_SPEC C5 / 行 2454、2477）
 *
 * 为什么课 3 就做它：C5 的 `transform(chunks, trace)` 签名需要它，而完整 Trace
 * 系统（落盘 / 采集器 / 检索链路埋点）在阶段 F（课 5）才做。
 * 所以这里只钉「最小可用」：id 唯一、阶段可记录、能落成 JSON、失败也要留痕。
 */
import { describe, expect, it } from 'vitest';

import { TraceContext, type TraceType } from '@/core/trace/trace_context';

const sleep = async (ms: number): Promise<void> =>
  await new Promise((resolve) => setTimeout(resolve, ms));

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

// ---------------------------------------------------------------------------
// 课 6 · F1：TraceContext 增强（elapsedMs / total_elapsed_ms / summarize / 父子 span）
// ---------------------------------------------------------------------------

describe('课 6 F1 · elapsedMs 与 total_elapsed_ms', () => {
  it('elapsedMs() 无参 = 从创建到现在的总耗时', async () => {
    const trace = new TraceContext();

    await sleep(12);

    expect(trace.elapsedMs()).toBeGreaterThanOrEqual(10);
  });

  it('finish 之后 elapsedMs() 定格（再等也不会继续涨）', async () => {
    const trace = new TraceContext();

    trace.finish();
    const frozen = trace.elapsedMs();
    await sleep(12);

    expect(trace.elapsedMs()).toBe(frozen);
  });

  it('elapsedMs(阶段名) = 同名阶段的耗时求和（分批 / 多次调用会重复出现）', () => {
    const trace = new TraceContext();
    trace.recordStage('encode', { durationMs: 30 });
    trace.recordStage('encode', { durationMs: 12 });
    trace.recordStage('load', { durationMs: 5 });

    expect(trace.elapsedMs('encode')).toBe(42);
    expect(trace.elapsedMs('load')).toBe(5);
  });

  it('找不着的阶段名返回 undefined（不返回 0 —— 0 会被误读成「有这段，耗时 0」）', () => {
    const trace = new TraceContext();
    trace.recordStage('load', { durationMs: 5 });

    expect(trace.elapsedMs('nope')).toBeUndefined();
  });

  it('toDict().total_elapsed_ms：finish 前是 null（不编造），finish 后是数字', async () => {
    const trace = new TraceContext();
    await sleep(10);

    expect(trace.toDict().total_elapsed_ms).toBeNull();

    trace.finish();

    const total = trace.toDict().total_elapsed_ms;
    expect(typeof total).toBe('number');
    expect(total).toBeGreaterThanOrEqual(10);
  });
});

describe('课 6 F1 · summarize 阶段耗时汇总', () => {
  it('按 stage 名聚合：次数 / 合计 / 最大，按合计耗时降序（最快的排最后）', () => {
    const trace = new TraceContext();
    trace.recordStage('encode', { durationMs: 30 });
    trace.recordStage('encode', { durationMs: 10 });
    trace.recordStage('rerank.rank', { durationMs: 200 });
    trace.recordStage('load', { durationMs: 5 });

    expect(trace.summarize()).toEqual([
      { stage: 'rerank.rank', count: 1, total_ms: 200, max_ms: 200 },
      { stage: 'encode', count: 2, total_ms: 40, max_ms: 30 },
      { stage: 'load', count: 1, total_ms: 5, max_ms: 5 },
    ]);
  });

  it('空 trace 的 summarize 是空数组', () => {
    expect(new TraceContext().summarize()).toEqual([]);
  });

  it('合计相同时按 stage 名定序（确定性输出，方便测试与 diff）', () => {
    const trace = new TraceContext();
    trace.recordStage('bb', { durationMs: 10 });
    trace.recordStage('aa', { durationMs: 10 });

    expect(trace.summarize().map((s) => s.stage)).toEqual(['aa', 'bb']);
  });
});

describe('课 6 F1 · 父子 span（AsyncLocalStorage，并行也安全）', () => {
  it('顶层 measure：parent_span_id 是 null、depth 是 0、span_id 非空', async () => {
    const trace = new TraceContext();

    await trace.measure('load', () => 1);

    const span = trace.toDict().stages[0];
    expect(span?.parent_span_id).toBeNull();
    expect(span?.depth).toBe(0);
    expect(span?.span_id).toBeTruthy();
  });

  it('measure 嵌套：子 span 的 parent_span_id 指向外层 span_id，depth 递增', async () => {
    const trace = new TraceContext();

    await trace.measure('encode', async () => {
      await trace.measure('dense_encoder', () => 1);
    });

    const stages = trace.toDict().stages;
    const parent = stages.find((s) => s.stage === 'encode');
    const child = stages.find((s) => s.stage === 'dense_encoder');

    expect(child?.parent_span_id).toBe(parent?.span_id);
    expect(parent?.depth).toBe(0);
    expect(child?.depth).toBe(1);
    expect(child?.span_id).not.toBe(parent?.span_id);
  });

  it('measure 记 started_ms：相对 trace 起点的偏移，和 duration_ms 是两回事', async () => {
    const trace = new TraceContext();

    await sleep(10);
    await trace.measure('load', () => 1);

    const span = trace.toDict().stages[0];
    expect(span?.started_ms).toBeGreaterThanOrEqual(8);
    expect(span?.duration_ms).toBeLessThan(8);
  });

  it('并发两条流各自嵌套 → 父不串（实例级栈在这里会挂）', async () => {
    const trace = new TraceContext();

    await Promise.all([
      trace.measure('outer_a', async () => {
        await sleep(12);
        await trace.measure('inner_a', () => 1);
      }),
      trace.measure('outer_b', async () => {
        await sleep(2);
        await trace.measure('inner_b', () => 1);
      }),
    ]);

    const byName = new Map(trace.toDict().stages.map((s) => [s.stage, s]));
    expect(byName.get('inner_a')?.parent_span_id).toBe(byName.get('outer_a')?.span_id);
    expect(byName.get('inner_b')?.parent_span_id).toBe(byName.get('outer_b')?.span_id);
    expect(byName.get('outer_a')?.parent_span_id).toBeNull();
    expect(byName.get('outer_b')?.parent_span_id).toBeNull();
  });

  it('嵌套里抛错后上下文不漂移：后面的顶层段 parent_span_id 仍是 null', async () => {
    const trace = new TraceContext();

    await expect(
      trace.measure('outer', async () => {
        await trace.measure('boom', async () => {
          throw new Error('炸了');
        });
      }),
    ).rejects.toThrow('炸了');

    await trace.measure('after', () => 1);

    const after = trace.toDict().stages.find((s) => s.stage === 'after');
    expect(after?.parent_span_id).toBeNull();
    expect(after?.depth).toBe(0);
  });

  it('measure 里直接 recordStage：挂到当前活跃 span 下（手工埋点也能成层级）', async () => {
    const trace = new TraceContext();

    await trace.measure('hybrid.recall', async () => {
      trace.recordStage('note', { durationMs: 3 });
    });

    const stages = trace.toDict().stages;
    const recall = stages.find((s) => s.stage === 'hybrid.recall');
    const note = stages.find((s) => s.stage === 'note');

    expect(note?.parent_span_id).toBe(recall?.span_id);
    expect(note?.depth).toBe(1);
  });

  it('同一 trace 内每次 measure 的 span_id 唯一', async () => {
    const trace = new TraceContext();

    await trace.measure('a', () => 1);
    await trace.measure('b', () => 1);
    await trace.measure('c', () => 1);

    const ids = trace.toDict().stages.map((s) => s.span_id);
    expect(new Set(ids).size).toBe(3);
  });
});

describe('课 6 F1 · measure 的 data 可以「算完再填」', () => {
  it('第三参给函数：拿结果算 data（候选数 / 过滤后条数这类只能事后才知道）', async () => {
    const trace = new TraceContext();

    const count = await trace.measure('fusion', () => [1, 2, 3].slice(0, 2), (sliced) => ({
      method: 'rrf',
      returned: sliced.length,
    }));

    expect(count).toEqual([1, 2]);
    expect(trace.toDict().stages[0]?.data).toEqual({ method: 'rrf', returned: 2 });
  });

  it('函数式 data 遇到抛错：不调 builder、不留 data，但 error 照记', async () => {
    const trace = new TraceContext();
    let called = 0;

    await expect(
      trace.measure(
        'fusion',
        () => {
          throw new Error('融合炸了');
        },
        () => {
          called += 1;
          return { method: 'rrf' };
        },
      ),
    ).rejects.toThrow('融合炸了');

    expect(called).toBe(0);
    expect(trace.toDict().stages[0]?.data).toBeUndefined();
    expect(trace.toDict().stages[0]?.error).toContain('融合炸了');
  });
});

describe('课 8 · TraceContext 的 meta（TraceService 列表页要的标识信息）', () => {
  it('构造时传 meta → toDict().meta 原样带出', () => {
    const trace = new TraceContext({
      traceType: 'query',
      meta: { query: '混合检索怎么融合两路', collection: 'docs' },
    });

    expect(trace.toDict().meta).toEqual({ query: '混合检索怎么融合两路', collection: 'docs' });
  });

  it('setMeta 是浅合并（多次调用不互相覆盖），且可以在跑完后补', async () => {
    const trace = new TraceContext({ traceType: 'evaluation', meta: { collection: 'golden' } });
    await trace.measure('eval.retrieve', () => 1);
    trace.setMeta({ case_count: 13 });
    trace.setMeta({ metrics: { hit_rate: 1 } });

    expect(trace.toDict().meta).toEqual({
      collection: 'golden',
      case_count: 13,
      metrics: { hit_rate: 1 },
    });
  });

  it('**没传 meta 就没有这个键**（老 trace 的 JSON 形状不变，课 6 的断言全部安全）', () => {
    const dict = new TraceContext().toDict();

    expect('meta' in dict).toBe(false);
  });

  it('toDict 里的 meta 是副本：改返回值不影响 trace 自身', () => {
    const trace = new TraceContext({ meta: { collection: 'docs' } });

    const dict = trace.toDict();
    (dict.meta as Record<string, unknown>)['collection'] = '被改了';

    expect(trace.toDict().meta).toEqual({ collection: 'docs' });
  });
});

