/**
 * 课 8 · TraceService（DEV_SPEC 3.4.5「页面 4/5 读 logs/traces.jsonl」/ G5）
 *
 * 写侧是课 6 的 `appendJsonl`（append-only）；读侧在这里 —— 两个 Dashboard 追踪页都靠它。
 *
 * 四条必须钉住的容错约定（jsonl 是「半结构化日志」，不能假设它干净）：
 *  1. **文件不存在** → 空列表，不抛（第一次跑、或 trace_enabled=false 时就是没有文件）；
 *  2. **坏行跳过 + 计数**（半截写入 / 手改坏的一行不能把整页打挂）；
 *  3. **新的在前**（append-only 文件天生是时间正序，列表页要倒序）；
 *  4. `limit` 取**最新** N 条（不是最旧 N 条 —— 那会永远看到上周的 trace）。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { TraceService } from '@/dashboard/services/trace_service';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-trace-service-test-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 造一条最小 trace 的 JSONL 行 */
function traceLine(options: {
  id: string;
  type?: 'ingestion' | 'query' | 'evaluation';
  createdAt?: string;
  meta?: Record<string, unknown>;
  stages?: unknown[];
}): string {
  return JSON.stringify({
    trace_id: options.id,
    trace_type: options.type ?? 'query',
    created_at: options.createdAt ?? '2027-01-02T00:00:00.000Z',
    finished_at: '2027-01-02T00:00:01.000Z',
    total_elapsed_ms: 100,
    ...(options.meta === undefined ? {} : { meta: options.meta }),
    stages: options.stages ?? [
      { stage: 'fusion', duration_ms: 5, span_id: 'sp-1', parent_span_id: null, depth: 0 },
    ],
  });
}

function writeTraceFile(lines: readonly string[]): string {
  const dir = join(tempDir(), 'logs');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'traces.jsonl');
  writeFileSync(file, lines.join('\n'), 'utf8');
  return file;
}

describe('课 8 · TraceService · 文件与容错', () => {
  it('文件不存在 → 空列表、不抛（第一次跑 / trace_enabled=false 的正常状态）', async () => {
    const service = new TraceService({ traceFile: join(tempDir(), 'logs', 'nope.jsonl') });

    const result = await service.list();

    expect(result.traces).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.skipped_lines).toBe(0);
  });

  it('空文件 → 空列表', async () => {
    const service = new TraceService({ traceFile: writeTraceFile(['']) });

    expect((await service.list()).traces).toEqual([]);
  });

  it('坏行跳过 + 计数：3 条正常 + 1 行半截 JSON → 只返回 3 条', async () => {
    const service = new TraceService({
      traceFile: writeTraceFile([
        traceLine({ id: 't1' }),
        '{"trace_id":"half","trace_type":"query",', // 半截行（写盘中途被杀）
        traceLine({ id: 't2' }),
        traceLine({ id: 't3' }),
      ]),
    });

    const result = await service.list();

    expect(result.traces.map((trace) => trace.trace_id)).toEqual(['t3', 't2', 't1']);
    expect(result.skipped_lines).toBe(1);
    expect(result.total).toBe(3);
  });

  it('形状不对的行也算坏行（缺 trace_id / stages 不是数组）', async () => {
    const service = new TraceService({
      traceFile: writeTraceFile([
        JSON.stringify({ trace_type: 'query', stages: [] }),
        JSON.stringify({ trace_id: 'x', trace_type: 'query', stages: 'not-an-array' }),
        traceLine({ id: 'ok' }),
      ]),
    });

    const result = await service.list();

    expect(result.traces.map((trace) => trace.trace_id)).toEqual(['ok']);
    expect(result.skipped_lines).toBe(2);
  });
});

describe('课 8 · TraceService · 过滤与排序', () => {
  it('新的在前（append-only 文件是正序，列表页要倒序）', async () => {
    const service = new TraceService({
      traceFile: writeTraceFile([traceLine({ id: 'old' }), traceLine({ id: 'new' })]),
    });

    expect((await service.list()).traces.map((trace) => trace.trace_id)).toEqual(['new', 'old']);
  });

  it('按 type 过滤（ingestion / query / evaluation）', async () => {
    const service = new TraceService({
      traceFile: writeTraceFile([
        traceLine({ id: 'i1', type: 'ingestion' }),
        traceLine({ id: 'q1', type: 'query' }),
        traceLine({ id: 'e1', type: 'evaluation' }),
        traceLine({ id: 'q2', type: 'query' }),
      ]),
    });

    const queries = await service.list({ type: 'query' });

    expect(queries.traces.map((trace) => trace.trace_id)).toEqual(['q2', 'q1']);
    expect(queries.total).toBe(2);
  });

  it('limit 取最新的 N 条（不是最旧的 N 条）', async () => {
    const service = new TraceService({
      traceFile: writeTraceFile([
        traceLine({ id: 't1' }),
        traceLine({ id: 't2' }),
        traceLine({ id: 't3' }),
      ]),
    });

    const result = await service.list({ limit: 2 });

    expect(result.traces.map((trace) => trace.trace_id)).toEqual(['t3', 't2']);
    expect(result.total).toBe(3); // total 仍是「符合过滤条件的总条数」
  });

  it('关键词过滤：命中 meta.query / meta.file_path / trace_id', async () => {
    const service = new TraceService({
      traceFile: writeTraceFile([
        traceLine({ id: 'q1', meta: { query: '混合检索怎么做' } }),
        traceLine({ id: 'q2', meta: { query: 'BM25 的 k1 是干什么的' } }),
        traceLine({ id: 'ing1', type: 'ingestion', meta: { file_path: 'docs/a.md' } }),
      ]),
    });

    const byQuery = await service.list({ query: 'k1' });
    const byPath = await service.list({ query: 'docs/a.md' });
    const byId = await service.list({ query: 'q1' });

    expect(byQuery.traces.map((trace) => trace.trace_id)).toEqual(['q2']);
    expect(byPath.traces.map((trace) => trace.trace_id)).toEqual(['ing1']);
    expect(byId.traces.map((trace) => trace.trace_id)).toEqual(['q1']);
  });
});

describe('课 8 · TraceService · 单条查询与统计', () => {
  it('get(traceId) 命中 → 返回那条 trace；找不到 → null', async () => {
    const service = new TraceService({
      traceFile: writeTraceFile([traceLine({ id: 't1' }), traceLine({ id: 't2' })]),
    });

    expect((await service.get('t2'))?.trace_id).toBe('t2');
    expect(await service.get('nope')).toBeNull();
  });

  it('stats()：按 trace_type 计数 + 最近一条的时间（总览页的「系统健康」用）', async () => {
    const service = new TraceService({
      traceFile: writeTraceFile([
        traceLine({ id: 'i1', type: 'ingestion', createdAt: '2027-01-01T00:00:00.000Z' }),
        traceLine({ id: 'q1', type: 'query', createdAt: '2027-01-02T00:00:00.000Z' }),
        traceLine({ id: 'q2', type: 'query', createdAt: '2027-01-03T00:00:00.000Z' }),
      ]),
    });

    const stats = await service.stats();

    expect(stats.counts).toEqual({ ingestion: 1, query: 2, evaluation: 0 });
    expect(stats.total).toBe(3);
    expect(stats.last_created_at).toBe('2027-01-03T00:00:00.000Z');
    expect(stats.skipped_lines).toBe(0);
  });

  it('stats() 在文件不存在时也安全（全 0，时间 null）', async () => {
    const service = new TraceService({ traceFile: join(tempDir(), 'logs', 'nope.jsonl') });

    expect(await service.stats()).toEqual({
      counts: { ingestion: 0, query: 0, evaluation: 0 },
      total: 0,
      last_created_at: null,
      skipped_lines: 0,
    });
  });
});
