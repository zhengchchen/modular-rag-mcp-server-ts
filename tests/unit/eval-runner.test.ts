/**
 * 课 7 切片 2 · EvalRunner（DEV_SPEC H3 L3058~3082）
 *
 * 它只干一件事：**把「一次检索」翻译成「一条 EvalCase」**，然后交给课 2 的 Evaluator 算分。
 * 为什么要把这一步单独抽出来（而不是在 CLI 里现拼）：
 *  - 跑检索的活儿（`QueryEngineLike`）与算指标的活儿（`BaseEvaluator`）是两拨人写的，
 *    粘合层只有一处才不会两个调用方各粘一份（同 `createQueryEngine` / `createIngestionPipeline` 的理由）；
 *  - 评估必须能被**注入替身**跑通：默认 `pnpm test` 不联网、不花钱（课 5/6 的纪律）。
 *
 * 这里用 Fake 引擎 + 记账 Evaluator 把契约钉死：
 *  1. `retrievedIds` 顺序 = 引擎最终输出顺序；
 *  2. ground truth 双轨（chunk id ∪ source 文件名）→ 两条轨任一条命中就算命中；
 *  3. **一条都没命中是合法结果**（评 0 分、不抛错）—— 注意 source 轨命中失败时不能把
 *     `expectedIds` 传空（Evaluator 契约 3 会抛错），要兜一个永不匹配的占位；
 *  4. `useRerank: false` → **一次 rerank 都不调**（A/B 对比「融合 vs 精排」靠这个开关）；
 *  5. `collection` / `topK` 一路透传（search → rerank → evaluator 的 K）；
 *  6. 埋点：`eval.retrieve`（父）+ 每 case 一条子 span + `eval.score`；
 *  7. 多个 evaluator → reports 按传入顺序各一份；空 evaluators → 构造期 fail-fast。
 */
import { describe, expect, it } from 'vitest';

import { EvalRunner } from '@/core/evaluation/eval_runner';
import type { GoldenTestSet } from '@/core/evaluation/golden_test_set';
import type { QueryEngineLike } from '@/core/query_engine/query_engine';
import { TraceContext } from '@/core/trace/trace_context';
import type { RetrievalResult } from '@/core/types';
import { LibsError } from '@/libs/errors';
import {
  BaseEvaluator,
  type EvalCase,
  type EvalOptions,
  type EvalReport,
} from '@/libs/evaluator/base_evaluator';
import { CustomEvaluator } from '@/libs/evaluator/custom_evaluator';

/** 造一条检索结果（metadata 里带 source_path，与真实 chunk 一致） */
function hit(chunkId: string, source: string): RetrievalResult {
  return {
    chunk_id: chunkId,
    score: 1,
    text: `text of ${chunkId}`,
    metadata: { source_path: `/data/golden/${source}` },
  };
}

interface SearchCall {
  readonly query: string;
  readonly topK: number | undefined;
  readonly filters: Record<string, unknown> | null | undefined;
}

interface RerankCall {
  readonly query: string;
  readonly candidateIds: readonly string[];
  readonly topK: number | undefined;
}

/** Fake 引擎：search 返回预设结果，rerank 可以把顺序倒过来（验证「确实用了精排」） */
function makeEngine(options: {
  readonly results: (query: string) => RetrievalResult[];
  readonly reverseOnRerank?: boolean;
}) {
  const searchCalls: SearchCall[] = [];
  const rerankCalls: RerankCall[] = [];

  const engine: QueryEngineLike = {
    hybridSearch: {
      search: async (query, topK, filters) => {
        searchCalls.push({ query, topK, filters });
        return options.results(query);
      },
    },
    coreReranker: {
      rerank: async (query, candidates, rerankOptions) => {
        rerankCalls.push({
          query,
          candidateIds: candidates.map((item) => item.chunk_id),
          topK: rerankOptions?.topK,
        });
        const results =
          options.reverseOnRerank === true ? [...candidates].reverse() : [...candidates];
        return { results, fallback: false, backend: 'fake' };
      },
    },
  };

  return { engine, searchCalls, rerankCalls };
}

/** 记账 Evaluator：不真算分，只记下 EvalRunner 喂进来的 cases / options */
class RecordingEvaluator extends BaseEvaluator {
  readonly backend: string;
  readonly seen: { cases: readonly EvalCase[]; options: EvalOptions | undefined }[] = [];

  constructor(backend = 'recording') {
    super();
    this.backend = backend;
  }

  override async evaluate(
    cases: readonly EvalCase[],
    options?: EvalOptions,
  ): Promise<EvalReport> {
    this.validateCases(cases);
    this.seen.push({ cases, options });
    return {
      backend: this.backend,
      caseCount: cases.length,
      metrics: [
        {
          metric: 'dummy',
          value: 1,
          details: cases.map((item) => ({ query: item.query, value: 1 })),
        },
      ],
    };
  }
}

const testSet = (cases: GoldenTestSet['test_cases']): GoldenTestSet => ({ test_cases: cases });

const ONE_CASE = testSet([
  { query: 'q1', expected_chunk_ids: [], expected_sources: ['a.md'], expected_keywords: [] },
]);

describe('课 7 切片 2 · EvalRunner', () => {
  it('把检索结果按顺序翻成 EvalCase，并用 CustomEvaluator 算出 hit_rate / mrr', async () => {
    const { engine } = makeEngine({ results: () => [hit('c1', 'a.md'), hit('c2', 'b.md')] });
    const runner = new EvalRunner({
      engine,
      evaluators: [new CustomEvaluator()],
      useRerank: false,
    });

    const run = await runner.run(ONE_CASE);

    expect(run.caseCount).toBe(1);
    expect(run.perQuery[0]).toMatchObject({
      query: 'q1',
      retrievedIds: ['c1', 'c2'],
      retrievedSources: ['a.md', 'b.md'],
      matchedRank: 1,
    });
    const report = run.reports[0]!;
    expect(report.metrics.map((metric) => metric.metric)).toEqual(['hit_rate', 'mrr', 'ndcg']);
    expect(report.metrics.find((metric) => metric.metric === 'hit_rate')?.value).toBe(1);
    expect(report.metrics.find((metric) => metric.metric === 'mrr')?.value).toBe(1);
  });

  it('source 轨生效：chunk id 给的是别的 id，只要召回到期望文件就算命中（第 2 名 → MRR 0.5）', async () => {
    const { engine } = makeEngine({ results: () => [hit('c1', 'x.md'), hit('c2', 'a.md')] });
    const runner = new EvalRunner({
      engine,
      evaluators: [new CustomEvaluator()],
      useRerank: false,
    });

    const run = await runner.run(
      testSet([
        {
          query: 'q1',
          expected_chunk_ids: ['some_other_chunk'],
          expected_sources: ['a.md'],
          expected_keywords: [],
        },
      ]),
    );

    expect(run.perQuery[0]?.matchedRank).toBe(2);
    expect(run.reports[0]?.metrics.find((metric) => metric.metric === 'mrr')?.value).toBe(0.5);
  });

  it('一条都没命中 → 评 0 分且不抛错（source 轨不能把 expectedIds 传空）', async () => {
    const { engine } = makeEngine({ results: () => [hit('c1', 'b.md')] });
    const runner = new EvalRunner({
      engine,
      evaluators: [new CustomEvaluator()],
      useRerank: false,
    });

    const run = await runner.run(ONE_CASE);

    expect(run.perQuery[0]?.matchedRank).toBeNull();
    expect(run.reports[0]?.metrics.find((metric) => metric.metric === 'hit_rate')?.value).toBe(0);
  });

  it('useRerank: false → 一次 rerank 都不调；默认（true）会用精排后的顺序', async () => {
    const withoutRerank = makeEngine({ results: () => [hit('c1', 'a.md'), hit('c2', 'b.md')] });
    const plain = await new EvalRunner({
      engine: withoutRerank.engine,
      evaluators: [new CustomEvaluator()],
      useRerank: false,
    }).run(ONE_CASE);

    expect(withoutRerank.rerankCalls).toHaveLength(0);
    expect(withoutRerank.searchCalls).toHaveLength(1);
    expect(plain.perQuery[0]?.retrievedIds).toEqual(['c1', 'c2']);

    const withRerank = makeEngine({
      results: () => [hit('c1', 'a.md'), hit('c2', 'b.md')],
      reverseOnRerank: true,
    });
    const ranked = await new EvalRunner({
      engine: withRerank.engine,
      evaluators: [new CustomEvaluator()],
    }).run(ONE_CASE);

    expect(withRerank.rerankCalls).toHaveLength(1);
    expect(ranked.perQuery[0]?.retrievedIds).toEqual(['c2', 'c1']);
    expect(ranked.perQuery[0]?.matchedRank).toBe(2);
  });

  it('collection 与 topK 一路透传（search → rerank → evaluator 的 K）', async () => {
    const { engine, searchCalls, rerankCalls } = makeEngine({
      results: () => [hit('c1', 'a.md')],
    });
    const evaluator = new RecordingEvaluator();

    await new EvalRunner({
      engine,
      evaluators: [evaluator],
      collection: 'golden',
      topK: 3,
    }).run(ONE_CASE);

    expect(searchCalls[0]).toMatchObject({
      query: 'q1',
      topK: 3,
      filters: { collection: 'golden' },
    });
    expect(rerankCalls[0]?.topK).toBe(3);
    expect(evaluator.seen[0]?.options).toEqual({ topK: 3 });
  });

  it('不传 collection / topK → 原样透传 undefined（不伪造默认集合、不替引擎做决定）', async () => {
    const { engine, searchCalls } = makeEngine({ results: () => [hit('c1', 'a.md')] });

    await new EvalRunner({
      engine,
      evaluators: [new CustomEvaluator()],
      useRerank: false,
    }).run(ONE_CASE);

    expect(searchCalls[0]?.filters).toBeUndefined();
    expect(searchCalls[0]?.topK).toBeUndefined();
  });

  it('埋点：eval.retrieve 是父 span，每 case 一条子 span，eval.score 收尾', async () => {
    const { engine } = makeEngine({ results: () => [hit('c1', 'a.md')] });
    const trace = new TraceContext({ traceType: 'evaluation' });

    await new EvalRunner({ engine, evaluators: [new CustomEvaluator()], trace }).run(
      testSet([
        { query: 'q1', expected_chunk_ids: [], expected_sources: ['a.md'], expected_keywords: [] },
        { query: 'q2', expected_chunk_ids: [], expected_sources: ['a.md'], expected_keywords: [] },
      ]),
    );

    const stages = trace.toDict().stages;
    const retrieve = stages.find((stage) => stage.stage === 'eval.retrieve');
    const perCase = stages.filter((stage) => stage.stage === 'eval.retrieve.query');
    const score = stages.find((stage) => stage.stage === 'eval.score');

    expect(retrieve).toBeDefined();
    expect(score).toBeDefined();
    expect(perCase).toHaveLength(2);
    expect(perCase.every((stage) => stage.parent_span_id === retrieve?.span_id)).toBe(true);
    expect(retrieve?.data).toMatchObject({ case_count: 2 });
  });

  it('多个 evaluator → reports 按传入顺序各一份；空数组 → 构造期 fail-fast', async () => {
    const { engine } = makeEngine({ results: () => [hit('c1', 'a.md')] });

    const run = await new EvalRunner({
      engine,
      evaluators: [new CustomEvaluator(), new RecordingEvaluator()],
    }).run(ONE_CASE);

    expect(run.reports.map((report) => report.backend)).toEqual(['custom_metrics', 'recording']);
    expect(() => new EvalRunner({ engine, evaluators: [] })).toThrow(LibsError);
  });
});
