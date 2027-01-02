/**
 * 课 8 · 评估装配（把 `scripts/evaluate.ts` 里那段装配合集抽出来共用）
 *
 * 为什么必须抽：CLI（`pnpm evaluate`）与 Dashboard「评估面板」要跑**同一套**评估 ——
 * 按 `settings.evaluation.backends` 造 evaluator（只有要 `llm_judge` 才造 LLM）、
 * 建 `TraceContext(trace_type='evaluation')`、跑 `EvalRunner`、做阈值判定、
 * 把指标写进 trace meta。两处各抄一遍 = 两份真相，早晚有一边忘了写 meta。
 * （同课 3 `createIngestionPipeline` / 课 4 `createQueryEngine` 的先例。）
 *
 * 语义与 `pnpm evaluate` 的退出码口径一致：**不吞异常**（失败由调用方决定怎么报），
 * 但 trace 一定落（失败时 trace 最值钱）。
 */
import { EvalRunner, type EvalRunResult } from '@/core/evaluation/eval_runner';
import type { GoldenTestSet } from '@/core/evaluation/golden_test_set';
import { evaluateThresholds, type ThresholdVerdict } from '@/core/evaluation/thresholds';
import { createQueryEngine, type QueryEngineLike } from '@/core/query_engine/query_engine';
import type { Settings } from '@/core/settings';
import { createTraceCollector, type TraceCollector } from '@/core/trace/trace_collector';
import { TraceContext, type StageSummary } from '@/core/trace/trace_context';
import type { BaseEvaluator } from '@/libs/evaluator/base_evaluator';
import { createEvaluators } from '@/libs/evaluator/evaluator_factory';
import { createLLM } from '@/libs/llm/llm_factory';

export interface EvaluateRunRequest {
  readonly testSet: GoldenTestSet;
  /** 只写进 trace meta（页面靠它显示「评的是哪份 golden set」） */
  readonly testSetPath?: string;
  readonly collection?: string;
  readonly topK?: number;
  readonly useRerank?: boolean;
  /** 是否做阈值判定（默认 true；false = 只看指标，与 CLI 的 `--no-gate` 对应） */
  readonly gate?: boolean;
}

export interface EvaluateRunDeps {
  /** 直接注入被测链路（e2e / Dashboard 单测） */
  readonly engine?: QueryEngineLike;
  /** 直接注入 evaluator（e2e 用；默认按 `settings.evaluation.backends` 造） */
  readonly evaluators?: readonly BaseEvaluator[];
  readonly collector?: TraceCollector;
  /** 懒造引擎（CLI 的 `deps.createEngine`；不传就用 `createQueryEngine`） */
  readonly createEngine?: (settings: Settings) => Promise<QueryEngineLike>;
}

export interface EvaluateRunOutcome {
  readonly run: EvalRunResult;
  readonly verdict: ThresholdVerdict | undefined;
  readonly traceId: string;
  readonly durationMs: number;
  /** 按阶段聚合的耗时小结（CLI 的 `--verbose` 用它打「哪一段最慢」） */
  readonly traceSummary: readonly StageSummary[];
}

/** 按 `settings.evaluation.backends` 造 evaluator；**只有要 `llm_judge` 才造 LLM**（按需造，别为没配的 key 报错） */
export async function buildEvaluators(settings: Settings): Promise<BaseEvaluator[]> {
  const needsLlm = settings.evaluation.backends.includes('llm_judge');
  const llm = needsLlm ? await createLLM(settings.llm) : undefined;
  return await createEvaluators(settings.evaluation, llm === undefined ? {} : { llm });
}

/** 指标摊平成「指标名 → 值」（写进 trace meta，Dashboard 历史趋势直接读；同名取第一份，值 4 位小数） */
export function metricSummary(run: EvalRunResult): Record<string, number> {
  const summary: Record<string, number> = {};
  for (const report of run.reports) {
    for (const metric of report.metrics) {
      summary[metric.metric] ??= Number(metric.value.toFixed(4));
    }
  }
  return summary;
}

/** 跑一次评估（CLI 与 Dashboard 共用） */
export async function runEvaluation(
  settings: Settings,
  request: EvaluateRunRequest,
  deps: EvaluateRunDeps = {},
): Promise<EvaluateRunOutcome> {
  const startedAt = Date.now();
  const trace = new TraceContext({
    traceType: 'evaluation',
    meta: {
      collection: request.collection ?? null,
      test_set: request.testSetPath ?? null,
      use_rerank: request.useRerank !== false,
      top_k: request.topK ?? null,
    },
  });
  const collector = deps.collector ?? createTraceCollector(settings.observability);

  try {
    const engine =
      deps.engine ??
      (deps.createEngine === undefined
        ? await createQueryEngine(settings)
        : await deps.createEngine(settings));
    const evaluators = deps.evaluators ?? (await buildEvaluators(settings));
    const runner = new EvalRunner({
      engine,
      evaluators,
      ...(request.collection === undefined ? {} : { collection: request.collection }),
      ...(request.topK === undefined ? {} : { topK: request.topK }),
      useRerank: request.useRerank !== false,
      trace,
    });

    const run = await runner.run(request.testSet);
    const verdict =
      request.gate === false
        ? undefined
        : evaluateThresholds(run.reports, settings.evaluation.thresholds);

    trace.setMeta({
      case_count: run.caseCount,
      backends: run.reports.map((report) => report.backend),
      metrics: metricSummary(run),
      verdict:
        verdict === undefined
          ? null
          : { passed: verdict.passed, failures: verdict.failures.map((check) => check.metric) },
    });
    trace.finish();
    await collector.collect(trace);

    return {
      run,
      verdict,
      traceId: trace.traceId,
      durationMs: Date.now() - startedAt,
      traceSummary: trace.summarize(),
    };
  } catch (error) {
    // 失败也留痕：课 6 的纪律（trace 在故障时最值钱）
    trace.finish();
    await collector.collect(trace);
    throw error;
  }
}
