/**
 * B6 · CustomEvaluator —— 自研轻量指标（DEV_SPEC 3.3.4 L587「自定义指标」一栏）
 *
 * 实现三个**纯计算**指标（不需要 LLM、不花钱、结果确定，适合做回归基线）：
 *
 *  1. **Hit Rate@K**（L1216 要求 ≥ 90%）
 *     每条 case：截断到 Top-K 的 `retrievedIds` 里**只要有一个** ∈ `expectedIds` 就算命中（1），否则 0；
 *     所有 case 求平均。→ 回答「**能不能找到**」，不关心排第几。
 *
 *  2. **MRR**（Mean Reciprocal Rank，L1216 要求 ≥ 0.8）
 *     每条 case：第一个命中的排名 r（1-based）→ 1/r；没命中 → 0；所有 case 求平均。
 *     → 回答「**相关的是不是排在前面**」，对排名敏感。
 *
 *  3. **NDCG@K**（课 7 补上；L1216 要求 ≥ 0.85）—— 见下面 `ndcgOf` 的注释。
 *     前两个指标都「只认第一个命中」，对**其余相关结果的位置**完全不敏感；NDCG 才看整个排序。
 *
 * 举例（3 条 case，相关 chunk 分别排第 1 / 第 3 / 没召回）：
 *   Hit Rate@5 = (1 + 1 + 0) / 3 ≈ 0.667
 *   MRR        = (1 + 1/3 + 0) / 3 ≈ 0.444
 *
 * 不做（都写清楚，避免「以为评了」）：
 *  - `faithfulness` / `answer_relevancy` 这类 **LLM-as-judge** 指标 → 课 7 的 `llm_judge` 后端；
 *  - `Latency P99`（L587 同栏）→ 性能指标，数据来自 trace 的 elapsed_ms（L670），不归 Evaluator。
 */
import { LibsError } from '@/libs/errors';
import {
  BaseEvaluator,
  type EvalCase,
  type EvalOptions,
  type EvalReport,
  type MetricDetail,
  type MetricScore,
} from '@/libs/evaluator/base_evaluator';

/** CustomEvaluator 支持的指标（顺序即默认输出顺序） */
export const SUPPORTED_METRICS = ['hit_rate', 'mrr', 'ndcg'] as const;
export type CustomMetric = (typeof SUPPORTED_METRICS)[number];

export interface CustomEvaluatorOptions {
  /** 要算的指标；不传 / 空数组 = 全部支持的指标 */
  readonly metrics?: readonly string[];
}

/** 校验 + 去重 + 排序保护：不支持的指标一律抛错（**不静默跳过**） */
function normalizeMetrics(requested: readonly string[] | undefined): readonly CustomMetric[] {
  if (requested === undefined || requested.length === 0) {
    return [...SUPPORTED_METRICS];
  }
  const unique = [...new Set(requested)];
  const unsupported = unique.filter((name) => !SUPPORTED_METRICS.includes(name as CustomMetric));
  if (unsupported.length > 0) {
    throw new LibsError(
      `CustomEvaluator 不支持这些指标：${unsupported.join(', ')}；支持：${SUPPORTED_METRICS.join(', ')}` +
        '（faithfulness / answer_relevancy 这类需要 LLM-as-judge 的指标属 ragas 后端，见 DEV_SPEC H1 / 课 6）',
    );
  }
  return unique as readonly CustomMetric[];
}

/** 第一个命中的排名（1-based）；没命中 → undefined。重复的 retrieved id 以第一次出现为准 */
function firstHitRank(item: EvalCase, topK?: number): number | undefined {
  const expected = new Set(item.expectedIds);
  const retrieved = topK === undefined ? item.retrievedIds : item.retrievedIds.slice(0, topK);
  for (const [index, id] of retrieved.entries()) {
    if (expected.has(id)) {
      return index + 1;
    }
  }
  return undefined;
}

/**
 * NDCG@K（**二值相关性**：命中 = 1、未命中 = 0）。
 *
 * 公式：`DCG = Σ rel_i / log2(i+1)`（i 是 1-based 排名），`IDCG` = 把**所有相关结果**
 * 按最理想顺序排出来的 DCG，`NDCG = DCG / IDCG`。
 *
 * 两个容易写错的点：
 *  1. **K 是什么**：显式给了 `topK` 就用它；没给就是「系统实际返回的条数」
 *     （返回 1 条时理想列表也只能放 1 条，否则系统越短分越低 —— 那不是「排序差」，是「召回少」，
 *      召回少已经由 hit_rate 负责表达了）；
 *  2. **IDCG 要按 `min(|相关|, K)` 截断**：相关结果有 3 个但只允许排 2 个时，分母不能按 3 算。
 *
 * 为什么值得加它：hit_rate 只看「有没有找到」、MRR 只看「第一个命中排第几」，
 * 都**完全不关心其余相关结果排在什么位置**；NDCG 是唯一对「整个排序质量」敏感的指标，
 * 也是 DEV_SPEC 4.3 L1216 里唯一有达标线（≥ 0.85）的无 LLM 指标。
 */
function ndcgOf(item: EvalCase, topK?: number): number {
  const expected = new Set(item.expectedIds);
  const retrieved = topK === undefined ? item.retrievedIds : item.retrievedIds.slice(0, topK);

  let dcg = 0;
  for (const [index, id] of retrieved.entries()) {
    if (expected.has(id)) {
      dcg += 1 / Math.log2(index + 2); // index 0 → 排名 1 → log2(2)
    }
  }

  const k = topK ?? item.retrievedIds.length;
  const idealCount = Math.min(expected.size, k);
  let idcg = 0;
  for (let rank = 1; rank <= idealCount; rank += 1) {
    idcg += 1 / Math.log2(rank + 1);
  }
  return idcg === 0 ? 0 : dcg / idcg;
}

function scoreMetric(
  metric: CustomMetric,
  cases: readonly EvalCase[],
  ranks: readonly (number | undefined)[],
  ndcgValues: readonly number[],
): MetricScore {
  const details: MetricDetail[] = cases.map((item, index) => {
    const rank = ranks[index];
    const value =
      metric === 'ndcg'
        ? (ndcgValues[index] ?? 0)
        : rank === undefined
          ? 0
          : metric === 'hit_rate'
            ? 1
            : 1 / rank;
    return rank === undefined
      ? { query: item.query, value }
      : { query: item.query, value, firstHitRank: rank };
  });

  const total = details.reduce((sum, detail) => sum + detail.value, 0);
  return { metric, value: total / details.length, details };
}

export class CustomEvaluator extends BaseEvaluator {
  readonly backend = 'custom_metrics';

  private readonly metrics: readonly CustomMetric[];

  constructor(options: CustomEvaluatorOptions = {}) {
    super();
    this.metrics = normalizeMetrics(options.metrics); // 构造期 fail-fast
  }

  override async evaluate(
    cases: readonly EvalCase[],
    options: EvalOptions = {},
  ): Promise<EvalReport> {
    this.validateCases(cases);

    const metrics = normalizeMetrics(options.metrics ?? this.metrics);
    const topK = options.topK;
    if (topK !== undefined && (!Number.isInteger(topK) || topK <= 0)) {
      throw new LibsError(`topK 必须是正整数，收到：${topK}`);
    }

    const ranks = cases.map((item) => firstHitRank(item, topK));
    const ndcgValues = metrics.includes('ndcg')
      ? cases.map((item) => ndcgOf(item, topK))
      : [];

    return {
      backend: this.backend,
      caseCount: cases.length,
      metrics: metrics.map((metric) => scoreMetric(metric, cases, ranks, ndcgValues)),
    };
  }
}
