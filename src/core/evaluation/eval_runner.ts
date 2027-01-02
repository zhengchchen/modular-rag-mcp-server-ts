/**
 * 课 7 切片 2 · EvalRunner（DEV_SPEC H3 L3058~3082）
 *
 * 职责就一句：**跑一遍检索 → 把结果翻成 `EvalCase` → 交给 Evaluator 算分**。
 *
 * 为什么这层必须存在（而不是在 `scripts/evaluate.ts` 里现拼）：
 *  1. 「检索」和「算指标」是两拨组件（`QueryEngineLike` / `BaseEvaluator`），
 *     粘合只有一处，别让 CLI、门控测试、将来的 Dashboard 各粘一份；
 *  2. 它只吃**结构化接口**（`QueryEngineLike`）→ 单测/CLI e2e 能注入 Fake，不联网不花钱。
 *
 * ── 两个「必须想清楚」的点 ────────────────────────────────────────────────
 * **1. ground truth 双轨（chunk id ∪ source 文件名）怎么塞进只有 ids 的 EvalCase 契约？**
 *   课 2 定的 `EvalCase` 只有 `expectedIds` / `retrievedIds`（都是 id），而我们现在还需要
 *   「按文件名判命中」。**不去改 libs 契约**（会动契约夹具 + CustomEvaluator + 将来 ragas），
 *   而是在这一层做投影：
 *    - 召回结果里来自 `expected_sources` 的那些 chunk，其 `chunk_id` **就地并入** `expectedIds`；
 *    - 这样 Evaluator 算出的命中排名与我们双轨判定完全一致，位数（MRR 的 1/r）也不会被
 *      多加的假 id 挤歪。
 *   代价：`expectedIds` 是**投影后**的集合（包含「事后才知道」的 id）；报告里给不出
 *   「这条样本是靠 chunk id 命中还是靠文件名命中」的区别 —— 所以 `perQuery` 里单独留了
 *   `matchedRank`（我们自己的双轨口径）。
 *
 * **2. 一条都没召回时，`expectedIds` 不能为空。**
 *   Evaluator 契约 3 规定「`expectedIds` 为空 → 抛错」（没有 ground truth 没法判命中）。
 *   但在 source 轨里，「没召回到那个文件」= **合法的 0 命中**，不是「样本没有标准答案」。
 *   两者必须分开：这里用 `source:<文件名>` 这种**永不匹配**的占位当 expectedIds，
 *   于是 Evaluator 老老实实评 0 分（契约 2），而不是把整次评估炸掉。
 *
 * 埋点（课 6 的 TraceContext，trace_type: 'evaluation'）：
 *  - `eval.retrieve`（父 span）→ 每个 case 一条 `eval.retrieve.query` 子 span；
 *  - `eval.score`：把整批 case 交给 evaluator 的那一段。
 */
import { basename } from 'node:path';

import type { GoldenTestSet } from '@/core/evaluation/golden_test_set';
import type { QueryEngineLike } from '@/core/query_engine/query_engine';
import type { TraceContext } from '@/core/trace/trace_context';
import type { RetrievalResult } from '@/core/types';
import { LibsError } from '@/libs/errors';
import type {
  BaseEvaluator,
  EvalCase,
  EvalOptions,
  EvalReport,
} from '@/libs/evaluator/base_evaluator';

export interface EvalRunnerDeps {
  /** 被测链路（真引擎或 Fake；只要 `search` + `rerank` 两个方法） */
  readonly engine: QueryEngineLike;
  /** 要算的评估后端（空数组 = 评什么都没说 → 构造期 fail-fast） */
  readonly evaluators: readonly BaseEvaluator[];
  /** 只在哪个集合里评（透传成 `filters.collection`）；不传 = 不限制 */
  readonly collection?: string;
  /** 最终取前 K 条（search → rerank → evaluator 的 K 一致）；不传 = 用引擎自己的默认 */
  readonly topK?: number;
  /** 是否走精排（默认 true）。false = 只看 RRF 融合顺序 → 「Rerank 前后对比」 */
  readonly useRerank?: boolean;
  /** 给了就埋 `eval.*` 三组 span */
  readonly trace?: TraceContext;
}

/** 单条样本的评估明细（给 CLI 报告 / 将来 Dashboard 定位坏 case 用） */
export interface EvalQueryResult {
  readonly query: string;
  /** 命中顺序的 chunk id（= 链路最终输出顺序） */
  readonly retrievedIds: readonly string[];
  /** 与 retrievedIds 同序的文件名（source 轨用） */
  readonly retrievedSources: readonly string[];
  /** 与 retrievedIds 同序的 chunk 正文（`llm_judge` 判相关性必须看正文） */
  readonly retrievedTexts: readonly string[];
  readonly expectedChunkIds: readonly string[];
  readonly expectedSources: readonly string[];
  /** 双轨口径下第一个命中的排名（1-based）；没命中 → null */
  readonly matchedRank: number | null;
  /** 只在走精排时给：true = rerank 后端失败/超时，用的是融合顺序（指标要打折扣看） */
  readonly rerankFallback?: boolean;
}

export interface EvalRunResult {
  readonly caseCount: number;
  /** 每个 evaluator 一份报告（顺序 = 构造时传入的顺序） */
  readonly reports: readonly EvalReport[];
  readonly perQuery: readonly EvalQueryResult[];
}

/** 取一条结果的「文件名」：优先 `metadata.source_path`，其次 `metadata.source` */
function sourceOf(result: RetrievalResult): string | undefined {
  for (const key of ['source_path', 'source'] as const) {
    const value = result.metadata[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return basename(value);
    }
  }
  return undefined;
}

/** 文件名匹配：全等、或文件名的 basename 全等（`data/corpus/a.md` ↔ `a.md`） */
function sourceMatches(retrieved: string | undefined, expected: string): boolean {
  if (retrieved === undefined) {
    return false;
  }
  return retrieved === expected || basename(retrieved) === basename(expected);
}

export class EvalRunner {
  private readonly engine: QueryEngineLike;
  private readonly evaluators: readonly BaseEvaluator[];
  private readonly collection?: string;
  private readonly topK?: number;
  private readonly useRerank: boolean;
  private readonly trace?: TraceContext;

  constructor(deps: EvalRunnerDeps) {
    if (deps.evaluators.length === 0) {
      throw new LibsError('EvalRunner 需要至少一个 evaluator（不然这一趟跑完没有分数）');
    }
    if (deps.topK !== undefined && (!Number.isInteger(deps.topK) || deps.topK <= 0)) {
      throw new LibsError(`EvalRunner 的 topK 必须是正整数，收到 ${String(deps.topK)}`);
    }
    this.engine = deps.engine;
    this.evaluators = [...deps.evaluators];
    this.useRerank = deps.useRerank ?? true;
    if (deps.collection !== undefined) {
      this.collection = deps.collection;
    }
    if (deps.topK !== undefined) {
      this.topK = deps.topK;
    }
    if (deps.trace !== undefined) {
      this.trace = deps.trace;
    }
  }

  /** 跑一遍 golden set：每个 evaluator 一份报告 + 逐样本明细 */
  async run(testSet: GoldenTestSet): Promise<EvalRunResult> {
    const perQuery = await this.retrieveAll(testSet);
    const reports = await this.scoreAll(perQuery);
    return { caseCount: testSet.test_cases.length, reports, perQuery };
  }

  /** 阶段 1：逐条样本跑检索（外面套 `eval.retrieve` 父 span） */
  private async retrieveAll(testSet: GoldenTestSet): Promise<EvalQueryResult[]> {
    const work = async (): Promise<EvalQueryResult[]> => {
      const results: EvalQueryResult[] = [];
      for (const testCase of testSet.test_cases) {
        results.push(await this.retrieveOne(testCase));
      }
      return results;
    };

    if (this.trace === undefined) {
      return await work();
    }
    return await this.trace.measure('eval.retrieve', work, (results) => ({
      case_count: results.length,
      retrieved_total: results.reduce((sum, item) => sum + item.retrievedIds.length, 0),
      rerank_fallback_count: results.filter((item) => item.rerankFallback === true).length,
    }));
  }

  /** 单条样本：search（→ rerank）→ 双轨匹配 */
  private async retrieveOne(testCase: GoldenTestSet['test_cases'][number]): Promise<EvalQueryResult> {
    const work = async (): Promise<EvalQueryResult> => {
      const filters =
        this.collection === undefined
          ? undefined
          : ({ collection: this.collection } as Record<string, unknown>);
      const candidates = await this.engine.hybridSearch.search(
        testCase.query,
        this.topK,
        filters,
        this.trace,
      );

      let results: readonly RetrievalResult[] = candidates;
      let rerankFallback: boolean | undefined;
      if (this.useRerank) {
        const outcome = await this.engine.coreReranker.rerank(testCase.query, candidates, {
          ...(this.topK === undefined ? {} : { topK: this.topK }),
          ...(this.trace === undefined ? {} : { trace: this.trace }),
        });
        results = outcome.results;
        rerankFallback = outcome.fallback;
      }

      const retrievedIds = results.map((item) => item.chunk_id);
      const retrievedSources = results.map((item) => sourceOf(item) ?? '');
      const retrievedTexts = results.map((item) => item.text);
      const matchedRank = matchRank(retrievedIds, retrievedSources, testCase);

      return {
        query: testCase.query,
        retrievedIds,
        retrievedSources,
        retrievedTexts,
        expectedChunkIds: [...testCase.expected_chunk_ids],
        expectedSources: [...testCase.expected_sources],
        matchedRank,
        ...(rerankFallback === undefined ? {} : { rerankFallback }),
      };
    };

    if (this.trace === undefined) {
      return await work();
    }
    return await this.trace.measure('eval.retrieve.query', work, (result) => ({
      query: result.query,
      retrieved_count: result.retrievedIds.length,
      matched_rank: result.matchedRank,
    }));
  }

  /** 阶段 2：把整批样本翻成 EvalCase 交给 evaluator（外面套 `eval.score`） */
  private async scoreAll(perQuery: readonly EvalQueryResult[]): Promise<EvalReport[]> {
    const cases: EvalCase[] = perQuery.map(toEvalCase);
    const options: EvalOptions = this.topK === undefined ? {} : { topK: this.topK };

    const work = async (): Promise<EvalReport[]> => {
      const reports: EvalReport[] = [];
      // 顺序执行：多后端里可能有要花钱的 LLM-as-judge，别把好几路 LLM 并发打出去
      for (const evaluator of this.evaluators) {
        reports.push(await evaluator.evaluate(cases, options));
      }
      return reports;
    };

    if (this.trace === undefined) {
      return await work();
    }
    return await this.trace.measure('eval.score', work, (reports) => ({
      backends: reports.map((report) => report.backend),
      metrics: reports.flatMap((report) => report.metrics.map((metric) => metric.metric)),
    }));
  }
}

/** 双轨匹配：chunk id 命中 或 source 命中，取最靠前的排名（1-based）；没命中 → null */
function matchRank(
  retrievedIds: readonly string[],
  retrievedSources: readonly string[],
  testCase: GoldenTestSet['test_cases'][number],
): number | null {
  const expectedIds = new Set(testCase.expected_chunk_ids);
  const expectedSources = testCase.expected_sources;
  for (const [index, chunkId] of retrievedIds.entries()) {
    if (expectedIds.has(chunkId)) {
      return index + 1;
    }
    const source = retrievedSources[index];
    if (expectedSources.some((expected) => sourceMatches(source, expected))) {
      return index + 1;
    }
  }
  return null;
}

/**
 * 投影出 Evaluator 要的 `EvalCase`（见文件头第 1、2 点）。
 * `expectedIds` 里会**并入**「召回结果中来自期望文件的 chunk id」——
 * 这就是双轨 ground truth 在 ids-only 契约里的落地方式。
 */
function toEvalCase(item: EvalQueryResult): EvalCase {
  const matchedFromSources = item.retrievedIds.filter((_, index) => {
    const source = item.retrievedSources[index];
    return item.expectedSources.some((expected) => sourceMatches(source, expected));
  });
  const merged = new Set<string>([...item.expectedChunkIds, ...matchedFromSources]);
  const expectedIds =
    merged.size > 0
      ? [...merged]
      : // 一条都没召回到期望文件：这是 0 命中（合法），不是「没有标准答案」（会抛错）
        item.expectedSources.map((source) => `source:${source}`);

  return {
    query: item.query,
    expectedIds,
    retrievedIds: item.retrievedIds,
    // 正文一起带过去：纯计算指标忽略它，`llm_judge` 靠它判相关性
    retrievedTexts: item.retrievedTexts,
  };
}
