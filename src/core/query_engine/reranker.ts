/**
 * 课 4 · D6 CoreReranker（DEV_SPEC D6 / 行 2747-2754）
 *
 * Core 层对 `libs.reranker` 的编排，只做三件事：
 *  1. `RetrievalResult[]` → `RerankCandidate[]`（`chunk_id` → `id`）后调后端；
 *  2. **截断 `top_k`**（libs 契约「只排序不截断」，截断归 core，取 `settings.rerank.top_k`）；
 *  3. **失败 / 超时回退融合排序**，并显式打上 `fallback: true` + 原因。
 *
 * 为什么返回 `{results, fallback, fallback_reason?, backend}` 而不是裸数组：
 *  回退后用户看到的仍是「融合顺序」，如果不标记，线上后端挂三天也没人发现；
 *  「这条结果可信到什么程度」必须能被上层（CLI `--verbose` / MCP 响应 / 课 5 trace）看见。
 *
 * 为什么超时也算回退：LLM rerank 是**串在用户请求路径上**的一跳，它慢 30 秒
 * 就是整个检索慢 30 秒；宁可退到融合排序，也不把请求挂死。
 * （`settings.rerank` 只有 backend / model / top_k —— 没有 timeout 字段，
 *   所以 `timeoutMs` 是构造参数，由调用方按场景给；不给就只靠后端自己的超时。）
 *
 * 两处刻意的严格：
 *  - 后端返回**不认识的候选 id** → 当异常处理并回退（后端与候选集不同源，结果不可信）；
 *  - 空候选集 → 直接 `[]`，**一次后端调用都不发**（LLM 一分钱都不该花）。
 */
import { rankSnapshot } from '@/core/trace/rank_snapshot';
import type { TraceContext } from '@/core/trace/trace_context';
import { parseRetrievalResult, type RetrievalResult } from '@/core/types';
import { LibsError } from '@/libs/errors';
import type { BaseReranker, RerankCandidate, RerankResult } from '@/libs/reranker/base_reranker';
import { getLogger, type Logger } from '@/observability/logger';

/** 默认 `top_k`，与 `settings.rerank.top_k` 的默认值一致 */
export const DEFAULT_RERANK_TOP_K = 5;

export interface CoreRerankerDeps {
  /** `libs.reranker` 的后端（`settings.rerank.backend` 经工厂造出来的那个） */
  readonly reranker: BaseReranker;
  /** 默认 `top_k`（生产取 `settings.rerank.top_k`） */
  readonly topK?: number;
  /** 超过这个毫秒数就回退（可选；`settings` 里暂无此字段） */
  readonly timeoutMs?: number;
  /** 测试注入；默认 stderr 结构化日志 */
  readonly logger?: Logger;
}

export interface RerankOptions {
  /** 覆盖默认 `top_k` */
  readonly topK?: number;
  /** 给了就留一段 `rerank.rank` */
  readonly trace?: TraceContext;
}

export interface RerankOutcome {
  /** 最终结果（已截断到 top_k） */
  readonly results: RetrievalResult[];
  /** true = 后端没参与，返回的是融合顺序 */
  readonly fallback: boolean;
  /** 只在 fallback 时有：后端错因 / 超时说明 */
  readonly fallback_reason?: string;
  /** 配置的后端名（`none` / `cross_encoder` / `llm`），便于日志与观测 */
  readonly backend: string;
}

export class CoreReranker {
  private readonly reranker: BaseReranker;
  private readonly topK: number;
  private readonly timeoutMs?: number;
  private readonly logger: Logger;

  constructor(deps: CoreRerankerDeps) {
    const topK = deps.topK ?? DEFAULT_RERANK_TOP_K;
    // 构造期就炸：与 QueryProcessor / BatchProcessor 的校验位置保持一致
    if (!Number.isInteger(topK) || topK <= 0) {
      throw new LibsError(`CoreReranker 的 topK 必须是正整数，收到 ${String(deps.topK)}`);
    }
    this.reranker = deps.reranker;
    this.topK = topK;
    this.timeoutMs = deps.timeoutMs;
    this.logger = deps.logger ?? getLogger();
  }

  /**
   * 精排候选（失败 / 超时回退融合顺序，见文件头）。
   *
   * @param query 用户问句（cross-encoder / llm 要用它判断相关性）
   * @param candidates 已排好序的候选（D5 的融合结果）
   * @param options `topK` 覆盖 / `trace`
   * @throws LibsError topK 非法（只有这一个错 —— 后端任何异常都会变成 fallback）
   */
  async rerank(
    query: string,
    candidates: readonly RetrievalResult[],
    options: RerankOptions = {},
  ): Promise<RerankOutcome> {
    const topK = options.topK ?? this.topK;
    if (!Number.isInteger(topK) || topK <= 0) {
      throw new LibsError(`CoreReranker 的 topK 必须是正整数，收到 ${String(options.topK)}`);
    }

    const backend = this.reranker.backend;
    if (candidates.length === 0) {
      return { results: [], fallback: false, backend }; // 空候选不打扰后端
    }

    try {
      const ranked = await this.callBackend(query, candidates, options.trace);
      const results = toResults(ranked, candidates).slice(0, topK);
      return { results, fallback: false, backend };
    } catch (error) {
      const reason = describeReason(error);
      this.logger.warn('精排失败，回退为融合排序', { backend, error: reason });
      return {
        results: candidates.slice(0, topK),
        fallback: true,
        fallback_reason: reason,
        backend,
      };
    }
  }

  // -------------------------------------------------------------------------

  private async callBackend(
    query: string,
    candidates: readonly RetrievalResult[],
    trace?: TraceContext,
  ): Promise<RerankResult[]> {
    const run = async (): Promise<RerankResult[]> =>
      await withTimeout(this.reranker.rerank(query, candidates.map(toCandidate)), this.timeoutMs);

    if (trace === undefined) {
      return await run();
    }
    return await trace.measure('rerank.rank', run, (results) => ({
      backend: this.reranker.backend,
      candidates: candidates.length,
      // 课 8：**精排前后各一份排名快照** —— 「Rerank 到底改了谁的排名」是页面上最想看的
      // 一栏；回退时 builder 不会被调用（课 6 契约：不留半截数据），页面用 fusion.top 当 before。
      before: rankSnapshot(candidates),
      after: rankSnapshot(
        results.map((result) => ({ chunk_id: result.candidate.id, score: result.score })),
      ),
    }));
  }
}

/** `RetrievalResult` → `RerankCandidate`（libs 层只认识 id / text / score） */
function toCandidate(result: RetrievalResult): RerankCandidate {
  return { id: result.chunk_id, text: result.text, score: result.score };
}

/**
 * 把重排结果映射回原来的 `RetrievalResult`：只换 `score` 与顺序，text / metadata 原样带走。
 * 后端返回了批次里没有的 id → 抛错（外层会当异常回退），不猜、不丢、不补。
 */
function toResults(
  ranked: readonly RerankResult[],
  candidates: readonly RetrievalResult[],
): RetrievalResult[] {
  const byId = new Map(candidates.map((candidate) => [candidate.chunk_id, candidate]));
  return ranked.map((entry) => {
    const original = byId.get(entry.candidate.id);
    if (original === undefined) {
      throw new LibsError(`精排返回了候选集之外的 id："${entry.candidate.id}"`);
    }
    return parseRetrievalResult({ ...original, score: entry.score });
  });
}

/**
 * 给 promise 加一个「最多等 ms」的闸门。
 * 说明：超时后底层请求**不会被取消**（libs 层的 rerank 没有 signal 参数），
 * 只是我们不再等它 —— 所以这里挂一个 `catch` 兜住迟到的拒绝，避免 unhandledRejection。
 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs?: number): Promise<T> {
  if (timeoutMs === undefined) {
    return await promise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new LibsError(`精排超时（>${timeoutMs}ms）`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    void promise.catch(() => undefined);
  }
}

/** 错误消息里只带「类名 + 消息」，不把整段 stack 甩进日志 */
function describeReason(reason: unknown): string {
  if (reason instanceof Error) {
    return `${reason.name}: ${reason.message}`;
  }
  return String(reason);
}
