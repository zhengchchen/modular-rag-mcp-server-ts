/**
 * B6 · CustomEvaluator 指标算法（hit_rate / MRR）
 *
 * 三条固定 case（同 fixtures/evaluator.ts）：
 *   q1 命中第 1 名 / q2 命中第 3 名 / q3 没命中
 *   → Hit Rate = 2/3，MRR = (1 + 1/3 + 0)/3
 */
import { describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import type { EvalReport } from '@/libs/evaluator/base_evaluator';
import { CustomEvaluator, SUPPORTED_METRICS } from '@/libs/evaluator/custom_evaluator';

const CASES = [
  { query: 'q1', expectedIds: ['a'], retrievedIds: ['a', 'b', 'c'] }, // 命中第 1 名
  { query: 'q2', expectedIds: ['x'], retrievedIds: ['b', 'c', 'x'] }, // 命中第 3 名
  { query: 'q3', expectedIds: ['z'], retrievedIds: ['b', 'c'] }, // 没命中
];

function metricOf(report: EvalReport, name: string) {
  return report.metrics.find((item) => item.metric === name);
}

describe('B6 · CustomEvaluator 指标算法', () => {
  it('Hit Rate = 命中条数 / 总条数（2/3）', async () => {
    const report = await new CustomEvaluator().evaluate(CASES);

    expect(metricOf(report, 'hit_rate')?.value).toBeCloseTo(2 / 3, 10);
  });

  it('MRR = 平均(1/rank) = (1 + 1/3 + 0) / 3', async () => {
    const report = await new CustomEvaluator().evaluate(CASES);

    expect(metricOf(report, 'mrr')?.value).toBeCloseTo((1 + 1 / 3) / 3, 10);
  });

  it('details 带 firstHitRank：q1=1、q2=3、q3 没有该字段', async () => {
    const details = metricOf(await new CustomEvaluator().evaluate(CASES), 'mrr')?.details ?? [];

    expect(details.map((detail) => detail.firstHitRank)).toEqual([1, 3, undefined]);
    expect(details[0]?.value).toBe(1);
    expect(details[1]?.value).toBeCloseTo(1 / 3, 10);
    expect(details[2]?.value).toBe(0);
    expect('firstHitRank' in (details[2] ?? {})).toBe(false);
  });

  it('topK 截断：Hit@2 只剩 1 条命中（q2 的命中在第 3 名）', async () => {
    const report = await new CustomEvaluator().evaluate(CASES, { topK: 2 });

    expect(metricOf(report, 'hit_rate')?.value).toBeCloseTo(1 / 3, 10);
    expect(metricOf(report, 'mrr')?.value).toBeCloseTo(1 / 3, 10);
  });

  it('重复的 retrieved id 以第一次出现的排名为准', async () => {
    const report = await new CustomEvaluator().evaluate([
      { query: 'q', expectedIds: ['a'], retrievedIds: ['b', 'a', 'a'] },
    ]);

    expect(metricOf(report, 'mrr')?.value).toBeCloseTo(1 / 2, 10);
  });

  it('expectedIds 有多个时：命中任意一个就算，排名取第一个命中', async () => {
    const report = await new CustomEvaluator().evaluate([
      { query: 'q', expectedIds: ['x', 'y'], retrievedIds: ['b', 'y', 'c'] },
    ]);

    expect(metricOf(report, 'mrr')?.details[0]?.firstHitRank).toBe(2);
  });

  it('全部命中第一名 → [1, 1, 1]；全部没命中 → [0, 0, 0]', async () => {
    const good = await new CustomEvaluator().evaluate([
      { query: 'q', expectedIds: ['a'], retrievedIds: ['a'] },
    ]);
    expect(good.metrics.map((item) => item.value)).toEqual([1, 1, 1]);

    const bad = await new CustomEvaluator().evaluate([
      { query: 'q', expectedIds: ['a'], retrievedIds: ['b'] },
    ]);
    expect(bad.metrics.map((item) => item.value)).toEqual([0, 0, 0]);
  });

  it('默认算全部支持指标（顺序 = hit_rate, mrr）', async () => {
    const report = await new CustomEvaluator().evaluate(CASES);

    expect(report.metrics.map((item) => item.metric)).toEqual([...SUPPORTED_METRICS]);
  });

  it('只请求 mrr → 只返回 mrr', async () => {
    const report = await new CustomEvaluator({ metrics: ['mrr'] }).evaluate(CASES);

    expect(report.metrics.map((item) => item.metric)).toEqual(['mrr']);
  });

  it('evaluate 的 options.metrics 可覆写构造时的指标', async () => {
    const report = await new CustomEvaluator({ metrics: ['mrr'] }).evaluate(CASES, {
      metrics: ['hit_rate'],
    });

    expect(report.metrics.map((item) => item.metric)).toEqual(['hit_rate']);
  });

  it('metrics 重复会被去重；空数组等价于「用默认」', async () => {
    const deduped = await new CustomEvaluator({ metrics: ['mrr', 'mrr'] }).evaluate(CASES);
    expect(deduped.metrics.map((item) => item.metric)).toEqual(['mrr']);

    const defaults = await new CustomEvaluator({ metrics: [] }).evaluate(CASES);
    expect(defaults.metrics.map((item) => item.metric)).toEqual([...SUPPORTED_METRICS]);
  });

  it('不支持的指标（faithfulness）→ 构造期抛 LibsError，提示属 ragas/课 6', () => {
    expect(() => new CustomEvaluator({ metrics: ['hit_rate', 'faithfulness'] })).toThrow(LibsError);
    expect(() => new CustomEvaluator({ metrics: ['faithfulness'] })).toThrow(/ragas/);
  });

  it('options.metrics 传不支持指标 → 也抛 LibsError（不静默跳过）', async () => {
    await expect(
      new CustomEvaluator().evaluate(CASES, { metrics: ['faithfulness'] }),
    ).rejects.toThrow(/不支持这些指标/);
  });

  it('NDCG@K（二值相关性）：命中排第 1 → 1；排第 3 → 1/log2(4) = 0.5；没命中 → 0', async () => {
    const atFirst = await new CustomEvaluator({ metrics: ['ndcg'] }).evaluate([
      { query: 'q1', expectedIds: ['a'], retrievedIds: ['a', 'b'] },
    ]);
    expect(metricOf(atFirst, 'ndcg')?.value).toBeCloseTo(1, 10);

    const atThird = await new CustomEvaluator({ metrics: ['ndcg'] }).evaluate([
      { query: 'q2', expectedIds: ['x'], retrievedIds: ['b', 'c', 'x'] },
    ]);
    expect(metricOf(atThird, 'ndcg')?.value).toBeCloseTo(1 / Math.log2(4), 10);

    const missed = await new CustomEvaluator({ metrics: ['ndcg'] }).evaluate([
      { query: 'q3', expectedIds: ['z'], retrievedIds: ['b', 'c'] },
    ]);
    expect(metricOf(missed, 'ndcg')?.value).toBe(0);
  });

  it('NDCG@K：多个相关 chunk 时按理想排序归一（1.5 / (1 + 1/log2(3))）', async () => {
    const report = await new CustomEvaluator({ metrics: ['ndcg'] }).evaluate([
      { query: 'q', expectedIds: ['a', 'b'], retrievedIds: ['b', 'x', 'a'] },
    ]);

    const expectedDcg = 1 + 1 / Math.log2(4); // b 在第 1、a 在第 3
    const idealDcg = 1 + 1 / Math.log2(3);
    expect(metricOf(report, 'ndcg')?.value).toBeCloseTo(expectedDcg / idealDcg, 10);
  });

  it('NDCG@K：topK 截断后命中被切掉 → 0；且 K 也约束理想排序的长度', async () => {
    const truncated = await new CustomEvaluator({ metrics: ['ndcg'] }).evaluate(
      [{ query: 'q', expectedIds: ['x'], retrievedIds: ['a', 'b', 'x'] }],
      { topK: 2 },
    );
    expect(metricOf(truncated, 'ndcg')?.value).toBe(0);

    // 2 个相关答案、但系统只返回 1 条且正好命中 → 理想排序也只有 1 条可放 → 1
    const shortList = await new CustomEvaluator({ metrics: ['ndcg'] }).evaluate([
      { query: 'q', expectedIds: ['a', 'b'], retrievedIds: ['a'] },
    ]);
    expect(metricOf(shortList, 'ndcg')?.value).toBeCloseTo(1, 10);
  });

  it('topK 非法（0 / 小数）→ LibsError', async () => {
    await expect(new CustomEvaluator().evaluate(CASES, { topK: 0 })).rejects.toThrow(/topK/);
    await expect(new CustomEvaluator().evaluate(CASES, { topK: 1.5 })).rejects.toThrow(/topK/);
  });

  it('指标值不四舍五入（保留原始浮点）', async () => {
    const report = await new CustomEvaluator().evaluate([
      { query: 'q1', expectedIds: ['a'], retrievedIds: ['a'] },
      { query: 'q2', expectedIds: ['x'], retrievedIds: ['b', 'c'] },
      { query: 'q3', expectedIds: ['y'], retrievedIds: ['y'] },
    ]);

    expect(metricOf(report, 'hit_rate')?.value).toBeCloseTo(2 / 3, 12);
    expect(metricOf(report, 'hit_rate')?.value).not.toBe(0.67);
  });

  it('backend 名与 settings.evaluation.backends 的枚举值一致', () => {
    expect(new CustomEvaluator().backend).toBe('custom_metrics');
  });
});
