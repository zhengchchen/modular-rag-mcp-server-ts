/**
 * 课 6 · F2：TraceCollector（spec F1 的 `TraceCollector.collect` + F2 的 `write_trace`）
 *
 * 分工：`TraceContext` 只管「记在内存里」，Collector 管「要不要落盘 / 落到哪 / 失败了怎么办」。
 * 三条硬规则先写死成测试：
 *  1. **旁路**：写不进去只 warn，绝不抛（可观测性不能把用户的检索搞挂）；
 *  2. **自己补 finish**：调用方漏了 finish 也落盘（否则 total_elapsed_ms 永远是 null）；
 *  3. **trace_enabled=false → 一条都不写**，但 trace 对象照常存在（MCP 响应还要给 trace_id）。
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  createFileTraceSink,
  createTraceCollector,
  type TraceSink,
} from '@/core/trace/trace_collector';
import { TraceContext, type TraceDict } from '@/core/trace/trace_context';
import type { Logger } from '@/observability/logger';

/** 内存 sink：记录收到的 trace，方便断言 */
const memorySink = (): { records: TraceDict[]; sink: TraceSink } => {
  const records: TraceDict[] = [];
  return { records, sink: { write: (record) => void records.push(record) } };
};

/** 假 logger：只关心 warn 有没有被打出来 */
const capturingLogger = (): {
  warns: Array<{ message: string; meta?: Record<string, unknown> }>;
  logger: Logger;
} => {
  const warns: Array<{ message: string; meta?: Record<string, unknown> }> = [];
  const logger: Logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: (message, meta) => void warns.push(meta === undefined ? { message } : { message, meta }),
    error: () => undefined,
  };
  return { warns, logger };
};

const OBSERVABILITY = { trace_enabled: true, trace_file: './logs/traces.jsonl' } as const;

describe('课 6 F2 · TraceCollector', () => {
  it('collect 把 trace 交给 sink：trace_type / total_elapsed_ms / stages 都在', async () => {
    const { records, sink } = memorySink();
    const collector = createTraceCollector(OBSERVABILITY, { sink });
    const trace = new TraceContext({ traceType: 'query' });
    await trace.measure('fusion', () => 1);

    const wrote = await collector.collect(trace);

    expect(wrote).toBe(true);
    expect(records).toHaveLength(1);
    expect(records[0]?.trace_type).toBe('query');
    expect(records[0]?.trace_id).toBe(trace.traceId);
    expect(records[0]?.stages.map((stage) => stage.stage)).toEqual(['fusion']);
    expect(typeof records[0]?.total_elapsed_ms).toBe('number');
  });

  it('调用方忘了 finish 也落盘：collect 自己补 finish，total_elapsed_ms 不是 null', async () => {
    const { records, sink } = memorySink();
    const collector = createTraceCollector(OBSERVABILITY, { sink });
    const trace = new TraceContext({ traceType: 'ingestion' });

    await collector.collect(trace);

    expect(records[0]?.finished_at).not.toBeNull();
    expect(records[0]?.total_elapsed_ms).not.toBeNull();
  });

  it('trace_enabled=false：一条都不写、返回 false（但 trace 对象照常可用）', async () => {
    const { records, sink } = memorySink();
    const collector = createTraceCollector(
      { ...OBSERVABILITY, trace_enabled: false },
      { sink },
    );
    const trace = new TraceContext({ traceType: 'query' });

    const wrote = await collector.collect(trace);

    expect(wrote).toBe(false);
    expect(records).toHaveLength(0);
    expect(collector.enabled).toBe(false);
    expect(trace.traceId).toBeTruthy();
  });

  it('同一条 trace 收集两次只写一次（幂等 —— 三个出口都调 collect 也不会重复写）', async () => {
    const { records, sink } = memorySink();
    const collector = createTraceCollector(OBSERVABILITY, { sink });
    const trace = new TraceContext({ traceType: 'ingestion' });

    expect(await collector.collect(trace)).toBe(true);
    expect(await collector.collect(trace)).toBe(false);
    expect(records).toHaveLength(1);
  });

  it('sink 抛错 → collect 不抛（返回 false）+ 打 warn 日志', async () => {
    const { warns, logger } = capturingLogger();
    const collector = createTraceCollector(OBSERVABILITY, {
      sink: { write: () => Promise.reject(new Error('磁盘满了')) },
      logger,
    });

    await expect(collector.collect(new TraceContext())).resolves.toBe(false);
    expect(warns).toHaveLength(1);
    expect(warns[0]?.message).toContain('trace 落盘失败');
    expect(warns[0]?.meta?.['error']).toContain('磁盘满了');
  });
});

describe('课 6 F2 · createFileTraceSink', () => {
  it('写两条 → 文件里两行，逐行 JSON.parse 成功（= traces.jsonl 的形状）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rag-trace-collector-test-'));
    const file = join(dir, 'logs/traces.jsonl');
    const collector = createTraceCollector(
      { trace_enabled: true, trace_file: file },
      { sink: createFileTraceSink(file) },
    );

    await collector.collect(new TraceContext({ traceType: 'query', traceId: 'q1' }));
    await collector.collect(new TraceContext({ traceType: 'ingestion', traceId: 'i1' }));

    const lines = (await readFile(file, 'utf8')).trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => (JSON.parse(line) as TraceDict).trace_id)).toEqual(['q1', 'i1']);
  });
});
