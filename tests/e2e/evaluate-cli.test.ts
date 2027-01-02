/**
 * 课 7 切片 6 · 评估 CLI 端到端（DEV_SPEC H3 L3081「`python scripts/evaluate.py` 可运行，输出 metrics」）
 *
 * 走的是**真链路**（loadGoldenTestSet → EvalRunner → evaluateThresholds → collector 落盘），
 * 只把「要联网 / 要钱」的两件换成注入的替身：Fake 引擎 + 真 CustomEvaluator（纯计算，不花钱）。
 *
 * 退出码口径（与 C15 ingest / D7 query 一致）：
 *   0 通过 / 1 阈值未达标或评估失败 / 2 参数、配置或 golden set 读不了
 * 「阈值未达标」给 1 是刻意的：CI 里 `if pnpm evaluate; then` 就能当闸门用。
 *
 * 入口本身能不能被 tsx 拉起 → 最后一个 `--help` 子进程用例（不联网）覆盖。
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import type { QueryEngineLike } from '@/core/query_engine/query_engine';
import { createTraceCollector, type TraceCollector } from '@/core/trace/trace_collector';
import type { TraceDict } from '@/core/trace/trace_context';
import type { RetrievalResult } from '@/core/types';
import { CustomEvaluator } from '@/libs/evaluator/custom_evaluator';

import { runEvaluateCli } from '../../scripts/evaluate';

const REPO_ROOT = process.cwd();
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-evaluate-cli-test-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 评估配置：**阈值写死成 spec 4.3 L1216 的那套**，这样断言不依赖仓库 local 配置 */
const SETTINGS_YAML = `
llm:
  provider: openai
  model: gpt-4o
embedding:
  provider: openai
  model: text-embedding-3-small
vector_store:
  backend: lancedb
  persist_directory: ./data/db/lancedb
retrieval: {}
rerank: {}
evaluation:
  backends: [custom_metrics]
  metrics: [hit_rate, mrr, ndcg]
  thresholds:
    hit_rate: 0.9
    mrr: 0.8
    ndcg: 0.85
observability:
  trace_enabled: true
  trace_file: ./logs/traces.jsonl
ingestion: {}
`;

const GOLDEN = {
  test_cases: [
    { query: '混合检索是怎么做的？', expected_sources: ['a.md'] },
    { query: 'BM25 的 k1 控制什么？', expected_sources: ['b.md'] },
  ],
};

function hit(chunkId: string, source: string): RetrievalResult {
  return {
    chunk_id: chunkId,
    score: 1,
    text: `text of ${chunkId}`,
    metadata: { source_path: `/data/golden/${source}` },
  };
}

interface Harness {
  readonly settingsPath: string;
  readonly goldenPath: string;
  readonly traces: TraceDict[];
  readonly collector: TraceCollector;
  readonly rerankCalls: string[];
  readonly searchCalls: { query: string; topK: number | undefined; filters: unknown }[];
  readonly createEngine: () => Promise<QueryEngineLike>;
}

/** 造 tmp 配置 + tmp golden set + 内存 trace sink + Fake 引擎 */
function harness(resultsFor: (query: string) => RetrievalResult[]): Harness {
  const dir = tempDir();
  const settingsPath = join(dir, 'settings.yaml');
  writeFileSync(settingsPath, SETTINGS_YAML, 'utf8');
  const goldenPath = join(dir, 'golden_test_set.json');
  writeFileSync(goldenPath, JSON.stringify(GOLDEN), 'utf8');

  const traces: TraceDict[] = [];
  const collector = createTraceCollector(
    { trace_enabled: true, trace_file: join(dir, 'logs/traces.jsonl') },
    {
      sink: {
        write: (record) => {
          traces.push(record);
        },
      },
    },
  );

  const rerankCalls: string[] = [];
  const searchCalls: { query: string; topK: number | undefined; filters: unknown }[] = [];

  const engine: QueryEngineLike = {
    hybridSearch: {
      search: async (query, topK, filters) => {
        searchCalls.push({ query, topK, filters });
        return resultsFor(query);
      },
    },
    coreReranker: {
      rerank: async (query, candidates) => {
        rerankCalls.push(query);
        return { results: [...candidates], fallback: false, backend: 'fake' };
      },
    },
  };

  return {
    settingsPath,
    goldenPath,
    traces,
    collector,
    rerankCalls,
    searchCalls,
    createEngine: async () => engine,
  };
}

/** 跑 CLI 并收集 stdout / stderr */
async function run(
  args: readonly string[],
  h: Harness,
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runEvaluateCli(['--test-set', h.goldenPath, '--settings', h.settingsPath, ...args], {
    createEngine: h.createEngine,
    evaluators: [new CustomEvaluator()],
    collector: h.collector,
    write: (line) => out.push(line),
    writeError: (line) => err.push(line),
  });
  return { code, out, err };
}

describe('课 7 切片 6 · 评估 CLI', () => {
  it('两条样本都命中第一名 → 退出码 0，stdout 一行 JSON 带指标与阈值判定', async () => {
    // 每条样本都让相关文件排第一（否则第 2 条排第 2 → MRR 0.75 < 0.8，本来就该不达标）
    const h = harness((query) =>
      query.includes('混合') ? [hit('c1', 'a.md')] : [hit('c2', 'b.md')],
    );

    const { code, out, err } = await run([], h);

    expect(code).toBe(0);
    const line = JSON.parse(out.join('\n')) as {
      trace_id: string;
      case_count: number;
      reports: { backend: string; metrics: { metric: string; value: number }[] }[];
      thresholds: { passed: boolean; failures: unknown[] };
      per_query: { matched_rank: number | null }[];
    };
    expect(line.case_count).toBe(2);
    expect(line.reports[0]?.backend).toBe('custom_metrics');
    expect(line.reports[0]?.metrics.map((metric) => metric.metric)).toEqual([
      'hit_rate',
      'mrr',
      'ndcg',
    ]);
    expect(line.reports[0]?.metrics.every((metric) => metric.value === 1)).toBe(true);
    expect(line.thresholds).toMatchObject({ passed: true, failures: [] });
    expect(line.per_query.map((item) => item.matched_rank)).toEqual([1, 1]);

    expect(err.join('\n')).toContain('阈值门控：通过');
  });

  it('一条都没命中 → 退出码 1（阈值未达标），stderr 指出哪个指标没过', async () => {
    const h = harness(() => [hit('c9', 'zzz.md')]);

    const { code, out, err } = await run([], h);

    expect(code).toBe(1);
    const line = JSON.parse(out.join('\n')) as {
      thresholds: { passed: boolean; failures: { metric: string }[] };
    };
    expect(line.thresholds.passed).toBe(false);
    expect(line.thresholds.failures.map((failure) => failure.metric)).toEqual([
      'hit_rate',
      'mrr',
      'ndcg',
    ]);
    expect(err.join('\n')).toContain('阈值门控：未通过');
  });

  it('--no-gate → 指标为 0 也退出 0，stdout thresholds 为 null', async () => {
    const h = harness(() => [hit('c9', 'zzz.md')]);

    const { code, out, err } = await run(['--no-gate'], h);

    expect(code).toBe(0);
    expect((JSON.parse(out.join('\n')) as { thresholds: unknown }).thresholds).toBeNull();
    expect(err.join('\n')).toContain('阈值门控：已跳过');
  });

  it('--no-rerank 不调精排；--top-k / --collection 一路透传给检索', async () => {
    const h = harness(() => [hit('c1', 'a.md')]);

    await run(['--no-rerank', '--top-k', '3', '--collection', 'golden'], h);

    expect(h.rerankCalls).toEqual([]);
    expect(h.searchCalls[0]).toMatchObject({
      topK: 3,
      filters: { collection: 'golden' },
    });
  });

  it('参数写错 → 退出码 2 + usage；--help → 退出码 0 + usage 走 stdout', async () => {
    const h = harness(() => []);

    const bad = await run(['--nope'], h);
    expect(bad.code).toBe(2);
    expect(bad.err.join('\n')).toContain('未知参数');

    const helpOut: string[] = [];
    const helpCode = await runEvaluateCli(['--help'], {
      write: (line) => helpOut.push(line),
      writeError: () => {},
    });
    expect(helpCode).toBe(0);
    expect(helpOut.join('\n')).toContain('用法：pnpm evaluate');
  });

  it('golden set 读不了 → 退出码 2（评估数据问题，不算检索失败）', async () => {
    const h = harness(() => [hit('c1', 'a.md')]);
    const err: string[] = [];

    const code = await runEvaluateCli(
      ['--test-set', join(tempDir(), 'nope.json'), '--settings', h.settingsPath],
      {
        createEngine: h.createEngine,
        evaluators: [new CustomEvaluator()],
        collector: h.collector,
        write: () => {},
        writeError: (line) => err.push(line),
      },
    );

    expect(code).toBe(2);
    expect(err.join('\n')).toContain('nope.json');
  });

  it('评估留 trace（trace_type=evaluation，含 eval.retrieve / eval.score），stdout 带同一个 trace_id', async () => {
    const h = harness(() => [hit('c1', 'a.md'), hit('c2', 'b.md')]);

    const { out } = await run([], h);

    expect(h.traces).toHaveLength(1);
    const record = h.traces[0]!;
    expect(record.trace_type).toBe('evaluation');
    expect(record.total_elapsed_ms).not.toBeNull();
    const stages = record.stages.map((stage) => stage.stage);
    expect(stages).toContain('eval.retrieve');
    expect(stages).toContain('eval.score');
    expect((JSON.parse(out.join('\n')) as { trace_id: string }).trace_id).toBe(record.trace_id);
  });

  it('检索抛错 → 退出码 1、stderr 说「评估失败」，但 trace 仍落一条（失败留痕）', async () => {
    const h = harness(() => {
      throw new Error('向量库打不开');
    });

    const { code, err } = await run([], h);

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('评估失败');
    expect(h.traces).toHaveLength(1);
  });

  it('入口能被 tsx 拉起：scripts/evaluate.ts --help → 退出码 0、stdout 有用法（不联网）', () => {
    const result = spawnSync('pnpm', ['--silent', 'exec', 'tsx', 'scripts/evaluate.ts', '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('用法：pnpm evaluate');
  });
});

/** 两条样本各命中自己的那份文件（rank 1）→ 三个指标都满分 */
const perfectResults = (query: string): RetrievalResult[] =>
  query.includes('BM25') ? [hit('b1', 'b.md')] : [hit('a1', 'a.md')];

describe('课 8 · Evaluation trace 的 meta（评估面板的历史趋势靠它画）', () => {
  it('meta 里有指标与判定：metrics 是「指标名 → 值」，verdict 带 passed', async () => {
    const h = harness(perfectResults);

    await run(['--collection', 'docs'], h);

    const [trace] = h.traces;
    expect(trace?.trace_type).toBe('evaluation');
    const metrics = trace?.meta?.['metrics'] as Record<string, number>;
    expect(Object.keys(metrics).sort()).toEqual(['hit_rate', 'mrr', 'ndcg']);
    expect(metrics['hit_rate']).toBe(1);
    expect(trace?.meta?.['collection']).toBe('docs');
    expect(trace?.meta?.['case_count']).toBe(2);
    expect((trace?.meta?.['verdict'] as { passed: boolean }).passed).toBe(true);
  });

  it('--no-gate 时 verdict 为 null（不编一个「通过」出来）', async () => {
    const h = harness(perfectResults);

    await run(['--collection', 'docs', '--no-gate'], h);

    expect(h.traces[0]?.meta?.['verdict']).toBeNull();
  });
});
