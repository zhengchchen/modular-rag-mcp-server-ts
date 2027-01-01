/**
 * B6 · BaseEvaluator 契约（CustomEvaluator 跑共享契约函数）
 *
 * 6 条契约在 `tests/fixtures/evaluator.ts` 的 `runEvaluatorContract` 里；
 * 课 6 的 RagasEvaluator 会跑同一份（「两套实现同一契约」）。
 */
import { describe, expect, it } from 'vitest';

import { BaseEvaluator } from '@/libs/evaluator/base_evaluator';
import { CustomEvaluator } from '@/libs/evaluator/custom_evaluator';

import { runEvaluatorContract } from '../fixtures/evaluator';

runEvaluatorContract('CustomEvaluator', async () => new CustomEvaluator(), {
  metrics: ['hit_rate', 'mrr'],
});

describe('B6 · BaseEvaluator 基类约定', () => {
  it('抽象类不能被 new（由 tsc 守，不是注释）', () => {
    const attempt = (): unknown => {
      // @ts-expect-error BaseEvaluator 是抽象类，不能直接实例化
      return new BaseEvaluator();
    };
    expect(typeof attempt).toBe('function');
  });
});
