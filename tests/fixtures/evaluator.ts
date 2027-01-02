/**
 * Evaluator 契约测试夹具
 *
 * 和 VectorStore / Reranker 一样的套路：**一份 `runEvaluatorContract()`**，
 * 现在的 CustomEvaluator 与课 6 的 RagasEvaluator 都要跑它。
 *
 * 三条固定样本（覆盖三种典型情况）：
 *   q1 相关 chunk 排第 1（命中且靠前）
 *   q2 相关 chunk 排第 3（命中但靠后）
 *   q3 完全没召回相关 chunk（没命中）
 * → Hit Rate = 2/3 ≈ 0.667，MRR = (1 + 1/3 + 0)/3 ≈ 0.444
 */
import { describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import { BaseEvaluator, type EvalCase, type EvalReport } from '@/libs/evaluator/base_evaluator';

export const CONTRACT_CASES: readonly EvalCase[] = [
  {
    query: 'q1 命中第一名',
    expectedIds: ['a'],
    retrievedIds: ['a', 'b', 'c'],
    // 课 7：LLM-as-judge（`llm_judge` 后端）要「chunk 正文」才能判相关性 → 契约夹具带上它；
    // 纯计算指标（hit_rate / mrr / ndcg）直接忽略这个字段。
    retrievedTexts: ['片段 a', '片段 b', '片段 c'],
  },
  {
    query: 'q2 命中第三名',
    expectedIds: ['x'],
    retrievedIds: ['b', 'c', 'x'],
    retrievedTexts: ['片段 b', '片段 c', '片段 x'],
  },
  { query: 'q3 没命中', expectedIds: ['z'], retrievedIds: ['b', 'c'], retrievedTexts: ['片段 b', '片段 c'] },
];

/** 记账用 Fake（工厂测试用）：不真算指标，只回一个结构合法的报告 */
export class FakeEvaluator extends BaseEvaluator {
  readonly backend: string;

  constructor(backend = 'fake') {
    super();
    this.backend = backend;
  }

  override async evaluate(cases: readonly EvalCase[]): Promise<EvalReport> {
    this.validateCases(cases);
    return { backend: this.backend, caseCount: cases.length, metrics: [] };
  }
}

export type EvaluatorFactory = () => Promise<BaseEvaluator>;

export interface EvaluatorContractOptions {
  /** 该后端应当返回的指标名（用于断言「请求的指标都在」）；空数组 = 不检查 */
  readonly metrics: readonly string[];
}

export function runEvaluatorContract(
  label: string,
  makeEvaluator: EvaluatorFactory,
  options: EvaluatorContractOptions,
): void {
  describe(`Evaluator 契约 · ${label}`, () => {
    it('契约 1：空 cases → LibsError（没样本算不了平均）', async () => {
      const evaluator = await makeEvaluator();

      await expect(evaluator.evaluate([])).rejects.toThrow(LibsError);
    });

    it('契约 2：retrievedIds 为空是合法输入 → 0 分，不报错', async () => {
      const evaluator = await makeEvaluator();

      const report = await evaluator.evaluate([
        { query: '系统什么都没召回', expectedIds: ['a'], retrievedIds: [] },
      ]);

      expect(report.caseCount).toBe(1);
      for (const metric of report.metrics) {
        expect(metric.value).toBe(0);
      }
    });

    it('契约 3：expectedIds 为空 / 全空白 → LibsError', async () => {
      const evaluator = await makeEvaluator();

      await expect(
        evaluator.evaluate([{ query: 'q', expectedIds: [], retrievedIds: ['a'] }]),
      ).rejects.toThrow(/expectedIds 为空/);
      await expect(
        evaluator.evaluate([{ query: 'q', expectedIds: ['  '], retrievedIds: ['a'] }]),
      ).rejects.toThrow(/expectedIds 为空/);
    });

    it('契约 4：query 为空 → LibsError（指出第几条）', async () => {
      const evaluator = await makeEvaluator();

      await expect(
        evaluator.evaluate([{ query: '   ', expectedIds: ['a'], retrievedIds: ['a'] }]),
      ).rejects.toThrow(/第 0 条样本的 query 为空/);
    });

    it('契约 5：报告结构合法（backend / caseCount / value∈[0,1] / details 一一对应）', async () => {
      const evaluator = await makeEvaluator();

      const report = await evaluator.evaluate(CONTRACT_CASES);

      expect(report.backend).toBe(evaluator.backend);
      expect(report.caseCount).toBe(CONTRACT_CASES.length);
      for (const name of options.metrics) {
        const metric = report.metrics.find((item) => item.metric === name);
        expect(metric).toBeDefined();
        expect(metric!.value).toBeGreaterThanOrEqual(0);
        expect(metric!.value).toBeLessThanOrEqual(1);
        expect(metric!.details).toHaveLength(CONTRACT_CASES.length);
        expect(metric!.details.map((detail) => detail.query)).toEqual(
          CONTRACT_CASES.map((item) => item.query),
        );
      }
    });

    it('契约 6：确定性（同样输入跑两次结果一致）', async () => {
      const evaluator = await makeEvaluator();

      const first = await evaluator.evaluate(CONTRACT_CASES);
      const second = await evaluator.evaluate(CONTRACT_CASES);

      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    });
  });
}
