#!/usr/bin/env node
/**
 * 课 7 切片 6 · 评估脚本（DEV_SPEC H3 L3061~3082 `scripts/evaluate.py` 的 TS 版）
 *
 * 用法：
 *   pnpm evaluate --collection golden
 *   pnpm evaluate --test-set tests/fixtures/golden_test_set.json --top-k 3 --no-rerank --verbose
 *   pnpm evaluate --help
 *
 * 链路（全部走课 7 的真代码，一行不省）：
 *   loadGoldenTestSet → EvalRunner（QueryEngineLike → EvalCase → evaluators）
 *     → evaluateThresholds（spec 4.3 L1216 的达标线）
 *
 * 四个设计点（与 C15 ingest / D7 query 同一套思路）：
 *  1. **逻辑全在 `runEvaluateCli(argv, deps)`**，底部才判断「是不是被直接执行」——
 *     e2e 注入 Fake 引擎 + 内存 evaluator 就能跑，不联网、不花钱；
 *  2. **退出码有语义**：0 通过 / 1 阈值未达标或评估失败 / 2 参数、配置或 golden set 读不了；
 *     「阈值未达标」给 1 是为了让 CI/脚本能 `if pnpm evaluate …; then` 判断；
 *  3. **报告走 stdout（一行 JSON），诊断走 stderr** —— 与 ingest/query 一致，方便 `| jq`；
 *  4. **评估也留 trace**（`trace_type: 'evaluation'`，课 6 的 collector 落盘）——
 *     「这次评估跑了多久、哪条样本慢」和检索一样需要答案。
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { EvalRunner, type EvalRunResult } from '@/core/evaluation/eval_runner';
import { loadGoldenTestSet } from '@/core/evaluation/golden_test_set';
import { evaluateThresholds, type ThresholdVerdict } from '@/core/evaluation/thresholds';
import { createQueryEngine, type QueryEngineLike } from '@/core/query_engine/query_engine';
import { loadSettings, type Settings } from '@/core/settings';
import { createTraceCollector, type TraceCollector } from '@/core/trace/trace_collector';
import { TraceContext } from '@/core/trace/trace_context';
import { createLLM } from '@/libs/llm/llm_factory';
import { createEvaluators } from '@/libs/evaluator/evaluator_factory';
import type { BaseEvaluator } from '@/libs/evaluator/base_evaluator';

export const USAGE = `用法：pnpm evaluate [选项]

选项：
  --test-set <path>      golden test set 文件（默认 tests/fixtures/golden_test_set.json）
  --collection <name>    只在这个集合里评（透传成 filters.collection）
  --top-k <n>            每条样本取前 n 条（默认：引擎自己的默认）
  --no-rerank            跳过精排（只看 RRF 融合顺序 → Rerank 前后对比）
  --no-gate              只看指标、不做阈值门控（默认按 settings.evaluation.thresholds 判定）
  --verbose              把 trace（各阶段耗时）打到 stderr
  --settings <path>      配置文件（默认 config/settings.yaml，会自动合并同目录 *.local.yaml）
  --help                 显示本帮助`;

export const DEFAULT_TEST_SET_PATH = 'tests/fixtures/golden_test_set.json';

/** 参数写错（退出码 2） */
export class EvaluateUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvaluateUsageError';
  }
}

export interface ParsedEvaluateArgs {
  readonly testSetPath: string;
  readonly collection?: string;
  readonly topK?: number;
  readonly rerank: boolean;
  readonly gate: boolean;
  readonly verbose: boolean;
  readonly settingsPath: string;
  readonly help: boolean;
}

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new EvaluateUsageError(`${flag} 后面要跟一个值`);
  }
  return value;
}

function parsePositiveInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new EvaluateUsageError(`${flag} 必须是正整数，收到 ${raw}`);
  }
  return value;
}

export function parseEvaluateArgs(argv: readonly string[]): ParsedEvaluateArgs {
  let testSetPath = DEFAULT_TEST_SET_PATH;
  let collection: string | undefined;
  let topK: number | undefined;
  let rerank = true;
  let gate = true;
  let verbose = false;
  let settingsPath = 'config/settings.yaml';
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case '--help':
      case '-h':
        help = true;
        break;
      case '--test-set':
        testSetPath = requireValue(argv, index, '--test-set');
        index += 1;
        break;
      case '--collection':
        collection = requireValue(argv, index, '--collection');
        index += 1;
        break;
      case '--top-k':
        topK = parsePositiveInt(requireValue(argv, index, '--top-k'), '--top-k');
        index += 1;
        break;
      case '--no-rerank':
        rerank = false;
        break;
      case '--no-gate':
        gate = false;
        break;
      case '--verbose':
        verbose = true;
        break;
      case '--settings':
        settingsPath = requireValue(argv, index, '--settings');
        index += 1;
        break;
      default:
        throw new EvaluateUsageError(`未知参数：${String(arg)}`);
    }
  }

  return {
    testSetPath,
    ...(collection === undefined ? {} : { collection }),
    ...(topK === undefined ? {} : { topK }),
    rerank,
    gate,
    verbose,
    settingsPath,
    help,
  };
}

export interface EvaluateCliDeps {
  /** 造被测链路（e2e 注入 Fake；默认按 settings 造真的） */
  readonly createEngine?: (settings: Settings) => Promise<QueryEngineLike>;
  /** 直接注入 evaluator（e2e 用；默认按 settings.evaluation.backends 造） */
  readonly evaluators?: readonly BaseEvaluator[];
  /** trace 落盘器（e2e 注入内存 sink；默认按 settings.observability 造文件 sink） */
  readonly collector?: TraceCollector;
  readonly write?: (line: string) => void;
  readonly writeError?: (line: string) => void;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 默认 evaluator：按 `settings.evaluation.backends` 造；只有要 `llm_judge` 时才造 LLM（按需造，别为没配的 key 报错） */
async function buildEvaluators(settings: Settings): Promise<BaseEvaluator[]> {
  const needsLlm = settings.evaluation.backends.includes('llm_judge');
  const llm = needsLlm ? await createLLM(settings.llm) : undefined;
  return await createEvaluators(settings.evaluation, llm === undefined ? {} : { llm });
}

/**
 * 课 8 · 指标摊平成「指标名 → 值」（写进 trace 的 meta，Dashboard 历史趋势直接读）。
 * 多个后端有同名指标时**取第一份**（与 `evaluateThresholds` 的口径一致）；值取 4 位小数（同 stdout 报告）。
 */
export function metricSummary(run: EvalRunResult): Record<string, number> {
  const summary: Record<string, number> = {};
  for (const report of run.reports) {
    for (const metric of report.metrics) {
      summary[metric.metric] ??= Number(metric.value.toFixed(4));
    }
  }
  return summary;
}

/** stdout 那一行 JSON：指标 + 阈值判定 + 逐样本明细 */
export function reportLine(
  run: EvalRunResult,
  verdict: ThresholdVerdict | undefined,
  traceId: string,
): string {
  return JSON.stringify({
    trace_id: traceId,
    case_count: run.caseCount,
    reports: run.reports.map((report) => ({
      backend: report.backend,
      metrics: report.metrics.map((metric) => ({
        metric: metric.metric,
        value: Number(metric.value.toFixed(4)),
      })),
    })),
    thresholds:
      verdict === undefined
        ? null
        : {
            passed: verdict.passed,
            checks: verdict.checks,
            failures: verdict.failures,
            missing: verdict.missing,
          },
    per_query: run.perQuery.map((item) => ({
      query: item.query,
      matched_rank: item.matchedRank,
      retrieved_ids: item.retrievedIds,
      retrieved_sources: item.retrievedSources,
    })),
  });
}

/** stderr 的人读小结 */
function renderSummary(
  run: EvalRunResult,
  verdict: ThresholdVerdict | undefined,
  traceSummary?: ReturnType<TraceContext['summarize']>,
): string {
  const lines: string[] = [`评估完成：${run.caseCount} 条样本`];
  for (const report of run.reports) {
    const metrics = report.metrics
      .map((metric) => `${metric.metric}=${metric.value.toFixed(4)}`)
      .join('  ');
    lines.push(`  [${report.backend}] ${metrics}`);
  }

  if (verdict === undefined) {
    lines.push('阈值门控：已跳过（--no-gate）');
  } else if (verdict.passed) {
    lines.push('阈值门控：通过');
  } else {
    lines.push('阈值门控：未通过');
    for (const failure of verdict.failures) {
      lines.push(`  - ${failure.metric} ${failure.actual.toFixed(4)} < 阈值 ${failure.threshold}`);
    }
    for (const metric of verdict.missing) {
      lines.push(`  - ${metric} 配了阈值但报告里没有这个指标（没算 = 这道闸门没关上）`);
    }
  }

  if (traceSummary !== undefined) {
    lines.push(`trace_summary=${JSON.stringify(traceSummary)}`);
  }
  return lines.join('\n');
}

/**
 * CLI 主函数（返回退出码，不自己调 process.exit —— 好测）。
 * 退出码：0 通过 / 1 阈值未达标或评估失败 / 2 参数、配置或 golden set 读不了。
 */
export async function runEvaluateCli(
  argv: readonly string[],
  deps: EvaluateCliDeps = {},
): Promise<number> {
  const write = deps.write ?? ((line: string) => console.log(line));
  const writeError = deps.writeError ?? ((line: string) => console.error(line));

  let args: ParsedEvaluateArgs;
  try {
    args = parseEvaluateArgs(argv);
  } catch (error) {
    writeError(reasonOf(error));
    writeError(USAGE);
    return 2;
  }
  if (args.help) {
    write(USAGE);
    return 0;
  }

  let settings: Settings;
  try {
    settings = loadSettings(args.settingsPath);
  } catch (error) {
    writeError(`配置读不了：${reasonOf(error)}`);
    return 2;
  }

  let testSet: ReturnType<typeof loadGoldenTestSet>;
  try {
    testSet = loadGoldenTestSet(args.testSetPath);
  } catch (error) {
    // golden set 读不了 = 评估数据的问题（不是检索失败）→ 与配置错同一档退出码
    writeError(reasonOf(error));
    return 2;
  }

  const trace = new TraceContext({
    traceType: 'evaluation',
    meta: {
      collection: args.collection ?? null,
      test_set: args.testSetPath,
      use_rerank: args.rerank,
      top_k: args.topK ?? null,
    },
  });
  const collector = deps.collector ?? createTraceCollector(settings.observability);

  try {
    const engine =
      deps.createEngine === undefined ? await createQueryEngine(settings) : await deps.createEngine(settings);
    const evaluators = deps.evaluators ?? (await buildEvaluators(settings));
    const runner = new EvalRunner({
      engine,
      evaluators,
      ...(args.collection === undefined ? {} : { collection: args.collection }),
      ...(args.topK === undefined ? {} : { topK: args.topK }),
      useRerank: args.rerank,
      trace,
    });

    const run = await runner.run(testSet);
    const verdict = args.gate
      ? evaluateThresholds(run.reports, settings.evaluation.thresholds)
      : undefined;

    // 课 8：指标与判定也写进 trace —— 「评估面板」的历史趋势就是按 trace_type=evaluation 画的
    // （光有耗时没有分数，那条 trend 就画不出来）。
    trace.setMeta({
      case_count: run.caseCount,
      backends: run.reports.map((report) => report.backend),
      metrics: metricSummary(run),
      verdict: verdict === undefined ? null : { passed: verdict.passed, failures: verdict.failures.map((check) => check.metric) },
    });

    trace.finish();
    await collector.collect(trace);

    write(reportLine(run, verdict, trace.traceId));
    writeError(renderSummary(run, verdict, args.verbose ? trace.summarize() : undefined));
    return verdict === undefined || verdict.passed ? 0 : 1;
  } catch (error) {
    // 失败也留痕：课 6 的纪律（trace 在故障时最值钱）
    trace.finish();
    await collector.collect(trace);
    writeError(`评估失败：${reasonOf(error)}`);
    return 1;
  }
}

// 只有被直接执行时才跑 CLI（被 import 时不执行 —— e2e 要 import 上面的函数）
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  runEvaluateCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}
