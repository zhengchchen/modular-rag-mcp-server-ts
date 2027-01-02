/**
 * 课 7 切片 4 · 阈值门控（DEV_SPEC 4.3 L1216）
 *
 * spec 原文的达标线：检索指标 **Hit Rate@K ≥ 90%、MRR ≥ 0.8、NDCG@K ≥ 0.85**。
 * 这里把它做成一个**纯函数**（`evaluateThresholds`）：门控测试（H5 L3096）、
 * `pnpm evaluate` CLI、将来的 Dashboard 都要拿同一份判定 —— 写三份必然漂移。
 *
 * 三个语义（都有测试钉住，别改口头约定）：
 *  1. **`>=` 语义**：刚好等于阈值算达标（阈值是底线，不是「要超过」）；
 *  2. 阈值表里有、报告里没有的指标 → 进 `missing` 且**整体不通过**：
 *     配了 `ndcg` 阈值却没算 ndcg = 这道闸门根本没关上，不能默认放行；
 *  3. 报告里有、阈值表里没有的指标（如 `context_precision`）→ 不参与门控，也不算失败。
 *
 * 为什么默认值放这里而不是只写在 `settings.ts`：schema 的 `.default()` 要引用它，
 * 门控测试与 CLI 也要引用它 —— 只有一处定义才不会「配置默认 0.9、测试门控 0.85」。
 */
import { LibsError } from '@/libs/errors';
import type { EvalReport } from '@/libs/evaluator/base_evaluator';

/** 默认达标线（= spec 4.3 L1216） */
export const DEFAULT_EVAL_THRESHOLDS = {
  hit_rate: 0.9,
  mrr: 0.8,
  ndcg: 0.85,
} as const;

/** 阈值表：指标名 → 下限（`settings.evaluation.thresholds` 就是它） */
export type EvalThresholds = Readonly<Record<string, number>>;

export interface ThresholdCheck {
  readonly metric: string;
  readonly actual: number;
  readonly threshold: number;
  readonly passed: boolean;
}

export interface ThresholdVerdict {
  /** 全部可检查的项都达标，且没有「配了阈值却没算」的指标 */
  readonly passed: boolean;
  readonly checks: readonly ThresholdCheck[];
  /** 不达标的项（CLI 直接打这行） */
  readonly failures: readonly ThresholdCheck[];
  /** 阈值表里有、报告里没有的指标名 */
  readonly missing: readonly string[];
}

/**
 * 按阈值表判定一份/多份报告。
 * 多份报告（例如没走 CompositeEvaluator 时逐后端给）会被摊平成一个「指标名 → 值」的表，
 * 同名取**第一份**（正常路径不会重复 —— `CompositeEvaluator` 对同名指标是 fail-fast 的）。
 */
export function evaluateThresholds(
  reports: readonly EvalReport[],
  thresholds: EvalThresholds = DEFAULT_EVAL_THRESHOLDS,
): ThresholdVerdict {
  const entries = Object.entries(thresholds);
  for (const [metric, value] of entries) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      throw new LibsError(
        `阈值配置非法：metrics.${metric} = ${String(value)}；阈值必须是 [0,1] 之间的数（指标本身都在 [0,1]）`,
      );
    }
  }

  const actuals = new Map<string, number>();
  for (const report of reports) {
    for (const metric of report.metrics) {
      if (!actuals.has(metric.metric)) {
        actuals.set(metric.metric, metric.value);
      }
    }
  }

  const checks: ThresholdCheck[] = [];
  const missing: string[] = [];
  for (const [metric, threshold] of entries) {
    const actual = actuals.get(metric);
    if (actual === undefined) {
      missing.push(metric);
      continue;
    }
    checks.push({ metric, actual, threshold, passed: actual >= threshold });
  }

  const failures = checks.filter((check) => !check.passed);
  return { passed: failures.length === 0 && missing.length === 0, checks, failures, missing };
}
