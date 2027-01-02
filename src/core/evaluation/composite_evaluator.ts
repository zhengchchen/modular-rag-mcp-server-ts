/**
 * 课 7 切片 3 · CompositeEvaluator（DEV_SPEC H2 L3046~3056）
 *
 * 组合模式：把多个 `BaseEvaluator` 的结果**并行算完再汇总成一份报告**。
 * 配置侧对应 `evaluation.backends: [custom_metrics, llm_judge]`（spec 3.3.4 L591）——
 * 课 2 的 `createEvaluators()` 只负责「按数组造出一排后端」，**汇总**是这里的事。
 *
 * 为什么放在 `core/evaluation/` 而不是 `libs/evaluator/`（D1 决定）：
 *  - `libs/evaluator/` 是「可插拔后端」的地盘：一个后端 = 一套外部框架或算法
 *    （`custom_metrics` / `llm_judge` / 将来的 ragas）；
 *  - Composite **不实现任何指标**，它只组合已经存在的 evaluator（编排，不是新后端）。
 *    和 `core/query_engine/` 之于 `libs/` 的分工同源。
 *  - 但它**继承 `BaseEvaluator`**：于是它能再被组合（嵌套），也必须跑同一份契约夹具。
 *
 * 三条刻意的严格：
 *  1. 子 evaluator 抛错 → **整体抛**。半份报告会被读成「都评过了」，比报错难查十倍；
 *  2. 同名指标冲突 → 抛 `LibsError`（合并后 `hit_rate` 到底是哪个后端的？分不清就别合）；
 *  3. 空数组 → 构造期 fail-fast（同 `EvalRunner` 的「至少一个 evaluator」）。
 */
import { LibsError } from '@/libs/errors';
import {
  BaseEvaluator,
  type EvalCase,
  type EvalOptions,
  type EvalReport,
  type MetricScore,
} from '@/libs/evaluator/base_evaluator';

export class CompositeEvaluator extends BaseEvaluator {
  readonly backend = 'composite';

  private readonly evaluators: readonly BaseEvaluator[];

  constructor(evaluators: readonly BaseEvaluator[]) {
    super();
    if (evaluators.length === 0) {
      throw new LibsError('CompositeEvaluator 需要至少一个 evaluator（组合空集 = 什么也没评）');
    }
    this.evaluators = [...evaluators];
  }

  override async evaluate(
    cases: readonly EvalCase[],
    options: EvalOptions = {},
  ): Promise<EvalReport> {
    this.validateCases(cases);

    // 并行：各后端互不依赖（`custom_metrics` 纯计算、`llm_judge` 等 IO），串行只是白等
    const reports = await Promise.all(
      this.evaluators.map(async (evaluator) => await evaluator.evaluate(cases, options)),
    );

    const owners = new Map<string, string>();
    const metrics: MetricScore[] = [];
    for (const report of reports) {
      for (const metric of report.metrics) {
        const owner = owners.get(metric.metric);
        if (owner !== undefined) {
          throw new LibsError(
            `多个 evaluator 都产出了同名指标 "${metric.metric}"（${owner} 与 ${report.backend}）：` +
              '合并后无法区分来源，请给指标改名或在配置里只留一个后端',
          );
        }
        owners.set(metric.metric, report.backend);
        metrics.push(metric);
      }
    }

    return { backend: this.backend, caseCount: cases.length, metrics };
  }
}
