/**
 * 课 7 切片 3 · CompositeEvaluator（DEV_SPEC H2 L3046~3056）
 *
 * 为什么要有它：`settings.evaluation.backends: [custom_metrics, llm_judge]` 是**数组**
 * （spec 3.3.4 L591 原文），课 2 的 `createEvaluators()` 只能造出一个数组 ——
 * 「并行跑完再汇总成一份报告」是这里的事。
 *
 * 它在分层里的位置很讲究：
 *  - **不进 `libs/evaluator/`**：那是「可插拔后端」的地盘（每个后端对应一个外部框架 / 一套算法）；
 *    Composite 不实现任何指标，它只**组合**已经存在的 evaluator（组合模式）。
 *  - 它自己也是个 `BaseEvaluator` → 所以**能再被组合**（嵌套），也**必须跑过同一份契约**
 *    （`runEvaluatorContract`，本文件最后一段就是）。
 *
 * 四条决定：
 *  1. **并行**执行（`Promise.all`）：多个后端互不依赖，串行只是白等；
 *  2. 子 evaluator 抛错 → **整体抛**（不吞、不返回半份报告）：
 *     半份报告会被读成「评过了」，比报错更难查；
 *  3. 同名指标冲突 → 抛 `LibsError`（合并后无法区分来源，`hit_rate` 到底是哪个后端的？）；
 *  4. 空数组 → 构造期 fail-fast。
 */
import { describe, expect, it } from 'vitest';

import { CompositeEvaluator } from '@/core/evaluation/composite_evaluator';
import { LibsError } from '@/libs/errors';
import {
  BaseEvaluator,
  type EvalCase,
  type EvalReport,
} from '@/libs/evaluator/base_evaluator';
import { CustomEvaluator } from '@/libs/evaluator/custom_evaluator';

import { CONTRACT_CASES, FakeEvaluator, runEvaluatorContract } from '../fixtures/evaluator';

/** 会产出自己那一项指标的后端（用来验证合并 + 冲突） */
class NamedMetricEvaluator extends BaseEvaluator {
  readonly backend: string;
  private readonly metricName: string;

  constructor(backend: string, metricName: string) {
    super();
    this.backend = backend;
    this.metricName = metricName;
  }

  override async evaluate(cases: readonly EvalCase[]): Promise<EvalReport> {
    this.validateCases(cases);
    return {
      backend: this.backend,
      caseCount: cases.length,
      metrics: [
        {
          metric: this.metricName,
          value: 1,
          details: cases.map((item) => ({ query: item.query, value: 1 })),
        },
      ],
    };
  }
}

/** 卡在闸门上的后端：用来证明「两个后端是同时开跑的」 */
class GatedEvaluator extends BaseEvaluator {
  readonly backend: string;
  started = false;
  private readonly gate: Promise<void>;

  constructor(backend: string, gate: Promise<void>) {
    super();
    this.backend = backend;
    this.gate = gate;
  }

  override async evaluate(cases: readonly EvalCase[]): Promise<EvalReport> {
    this.validateCases(cases);
    this.started = true;
    await this.gate;
    return { backend: this.backend, caseCount: cases.length, metrics: [] };
  }
}

/** 一调用就炸的后端 */
class ThrowingEvaluator extends BaseEvaluator {
  readonly backend = 'throwing';

  override async evaluate(): Promise<EvalReport> {
    throw new LibsError('后端炸了：LLM 超时');
  }
}

describe('课 7 切片 3 · CompositeEvaluator', () => {
  it('把多个后端的指标合并进一份报告（backend = composite，caseCount 是样本数）', async () => {
    const composite = new CompositeEvaluator([
      new CustomEvaluator(),
      new NamedMetricEvaluator('judge', 'context_precision'),
    ]);

    const report = await composite.evaluate(CONTRACT_CASES);

    expect(report.backend).toBe('composite');
    expect(report.caseCount).toBe(CONTRACT_CASES.length);
    expect(report.metrics.map((metric) => metric.metric)).toEqual([
      'hit_rate',
      'mrr',
      'ndcg',
      'context_precision',
    ]);
    // 指标值原样透传（不在这一层重算 / 取平均）
    expect(report.metrics.find((metric) => metric.metric === 'hit_rate')?.value).toBeCloseTo(
      2 / 3,
    );
  });

  it('并行执行：两个后端同时开跑（串行的话第二个 started 永远等不到）', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = new GatedEvaluator('first', gate);
    const second = new GatedEvaluator('second', gate);

    const pending = new CompositeEvaluator([first, second]).evaluate(CONTRACT_CASES);
    // 让出事件循环：如果是串行，second 会一直卡在等 first 上
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(first.started).toBe(true);
    expect(second.started).toBe(true);

    release();
    const report = await pending;
    expect(report.caseCount).toBe(CONTRACT_CASES.length);
  });

  it('同名指标冲突 → LibsError（合并后分不清是谁的 hit_rate）', async () => {
    const composite = new CompositeEvaluator([
      new NamedMetricEvaluator('a', 'hit_rate'),
      new NamedMetricEvaluator('b', 'hit_rate'),
    ]);

    await expect(composite.evaluate(CONTRACT_CASES)).rejects.toThrow(LibsError);
    await expect(composite.evaluate(CONTRACT_CASES)).rejects.toThrow(/hit_rate/);
  });

  it('任一后端抛错 → 整体抛（不返回半份报告）', async () => {
    const composite = new CompositeEvaluator([new CustomEvaluator(), new ThrowingEvaluator()]);

    await expect(composite.evaluate(CONTRACT_CASES)).rejects.toThrow(/后端炸了/);
  });

  it('空数组 → 构造期 fail-fast', () => {
    expect(() => new CompositeEvaluator([])).toThrow(LibsError);
  });
});

// 它自己也是 Evaluator：同一份契约 6 条全跑一遍（可组合 / 可嵌套）。
// 注意 `runEvaluatorContract` 内部会 `describe(...)` → 只能在顶层调（放进 it 里 vitest 会报错）。
runEvaluatorContract(
  'CompositeEvaluator',
  async () => new CompositeEvaluator([new CustomEvaluator(), new FakeEvaluator('extra')]),
  { metrics: ['hit_rate', 'mrr'] },
);
