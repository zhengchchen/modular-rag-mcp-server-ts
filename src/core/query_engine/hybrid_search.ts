/**
 * 课 4 · D5 HybridSearch 编排（DEV_SPEC D5 / 行 2730-2745）
 *
 *   process() → 并行(dense + sparse) → fuse() → metadata 后置过滤 → Top-K
 *
 * 四条设计判断（面试重点）：
 *  1. **并行用 `Promise.allSettled` 而不是 `Promise.all`**：all 是「一崩全崩」，
 *     allSettled 才允许「收下成功的那一路」。spec 的验收标准 3 就是要求降级。
 *     两路**都**失败才抛错 —— 那时确实没有任何结果能给用户。
 *  2. **为什么过滤放在融合之后（后置）而不是检索前（前置）**：向量库没有 metadata 过滤能力
 *     （课 2 契约 4），倒排表更没有。后置是唯一「两路共用一份过滤代码」的位置；
 *     代价是候选要多取一点（`dense_top_k` / `sparse_top_k` 默认 20 > `fusion_top_k` 10），
 *     所以**先过滤再截断**（顺序反了会在「滤掉第一名」时白给一个空结果）。
 *  3. **`collection` 的来源有两个**：`filters.collection`（一次查询一个集合，CLI / MCP 用法）
 *     或构造时的 `defaultCollection`（服务长期只服务一个集合）。都**没有**时走
 *     `sparseRetriever.retrieveAll(...)`：枚举 `bm25_dir` 里所有集合各查一遍再按名次合并
 *     （旧行为是「跳过稀疏路」，结果就是 Dense 有 10 条、Sparse 永远 0 条 —— 见 sparse_retriever 文件头第 4 条）。
 *  4. **`fusion` 可注入**：默认就是纯函数 `rrfFuse`。spec 里 `HybridSearch.__init__` 收一个
 *     fusion 对象，TS 版把它降级成「一个函数」——它没有状态，不需要对象壳子；
 *     真要换 `weighted_sum` 也只是换这个函数。
 *
 * 与 spec 的差异（已记 AGENTS.md）：spec 签名是 `search(query, top_k, filters?, trace?)`，
 * 这里 `topK` 变成可选（默认 `settings.retrieval.fusion_top_k`），并多一个 `defaultCollection`。
 */
import { rrfFuse, type RrfFusionOptions } from '@/core/query_engine/fusion';
import type { ProcessedQuery, QueryProcessor } from '@/core/query_engine/query_processor';
import { rankSnapshot } from '@/core/trace/rank_snapshot';
import type { StageDataBuilder, TraceContext } from '@/core/trace/trace_context';
import type { RetrievalResult } from '@/core/types';
import { LibsError } from '@/libs/errors';
import type { Settings } from '@/core/settings';
import { getLogger, type Logger } from '@/observability/logger';

/** 只依赖 `retrieve` 一个方法：这样测试才能塞一个「只会抛错」的替身来验降级 */
export interface DenseRetrieverLike {
  retrieve(query: string, topK: number, trace?: TraceContext): Promise<RetrievalResult[]>;
}

export interface SparseRetrieverLike {
  retrieve(
    collection: string,
    keywords: readonly string[],
    topK: number,
    trace?: TraceContext,
  ): Promise<RetrievalResult[]>;
  /**
   * 没有集合名时的稀疏召回（D3 的 `retrieveAll`）：**必选**。
   *
   * 为什么不做成可选（缺了就跳过）：那样「稀疏路永远空」的坑会换个地方再出现 ——
   * 替身忘记实现它，测试还是绿的。宁可让测试替身也实现一遍。
   */
  retrieveAll(
    keywords: readonly string[],
    topK: number,
    trace?: TraceContext,
  ): Promise<RetrievalResult[]>;
}

/** 融合函数的形状（默认 `rrfFuse`；换算法只换这一个函数） */
export type FusionFn = (
  lists: readonly (readonly RetrievalResult[])[],
  options?: RrfFusionOptions,
) => RetrievalResult[];

export interface HybridSearchDeps {
  /** 搜索侧超参：`settings.retrieval`（`*_top_k` / `rrf_k` / `fusion_algorithm`） */
  readonly retrieval: Settings['retrieval'];
  readonly queryProcessor: QueryProcessor;
  readonly denseRetriever: DenseRetrieverLike;
  readonly sparseRetriever: SparseRetrieverLike;
  /** 稀疏路的默认集合（`filters.collection` 优先） */
  readonly defaultCollection?: string;
  /** 融合函数，默认 `rrfFuse` */
  readonly fusion?: FusionFn;
  /** 测试注入；默认 stderr 结构化日志 */
  readonly logger?: Logger;
}

export class HybridSearch {
  private readonly retrieval: Settings['retrieval'];
  private readonly queryProcessor: QueryProcessor;
  private readonly denseRetriever: DenseRetrieverLike;
  private readonly sparseRetriever: SparseRetrieverLike;
  private readonly defaultCollection?: string;
  private readonly fusion: FusionFn;
  private readonly logger: Logger;

  constructor(deps: HybridSearchDeps) {
    this.retrieval = deps.retrieval;
    this.queryProcessor = deps.queryProcessor;
    this.denseRetriever = deps.denseRetriever;
    this.sparseRetriever = deps.sparseRetriever;
    this.defaultCollection = deps.defaultCollection;
    this.fusion = deps.fusion ?? rrfFuse;
    this.logger = deps.logger ?? getLogger();
  }

  /**
   * 混合检索（本课的主入口）。
   *
   * @param query 用户问句（空 / 纯空白 → 直接 `[]`，两路都不调用）
   * @param topK 返回条数，默认 `settings.retrieval.fusion_top_k`
   * @param filters 后置过滤条件（`collection` / `doc_type` / 任意 metadata 键；数组值 = IN）
   * @param trace 可选：透传给两路检索器（各自留 `dense.*` / `sparse.*` 段）
   * @throws LibsError topK 非法、融合算法不支持、两路都失败、filters 不是键值对
   */
  async search(
    query: string,
    topK?: number,
    filters?: Record<string, unknown> | null,
    trace?: TraceContext,
  ): Promise<RetrievalResult[]> {
    const limit = topK ?? this.retrieval.fusion_top_k;
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new LibsError(`HybridSearch 的 topK 必须是正整数，收到 ${String(limit)}`);
    }
    if (this.retrieval.fusion_algorithm !== 'rrf') {
      throw new LibsError(
        `fusion_algorithm 目前只实现 rrf，收到 ${this.retrieval.fusion_algorithm}`,
      );
    }

    // ── 课 6 · F3 打点：三段（spec 的 5 段口径 ↔ 我们的段名，见 lesson-06）─────────
    const processed = await timed(
      trace,
      'query_processing',
      () => this.queryProcessor.process(query, filters),
      (result) => ({
        method: 'rule', // 没有 LLM 改写：D1 的 QueryProcessor 是规则式的
        keyword_count: result.keywords.length,
        filter_keys: Object.keys(result.filters),
      }),
    );
    if (processed.original.trim() === '') {
      return []; // 空问句：一次 embedding 请求都不该发（同 D2 的短路）
    }

    // 父 span：把并行两路包进去 —— 瀑布图上才看得出 dense.* / sparse.* 是**并排**跑的
    // （它们是这个 span 的子：靠课 6 的 AsyncLocalStorage 自动得出，不用手写 parent）
    const lists = await timed(
      trace,
      'hybrid.recall',
      async () => await this.recallBothPaths(processed, trace),
      (result) => ({ method: 'parallel', path_count: result.length }),
    );

    const fusionResult = await timed(
      trace,
      'fusion',
      () => {
        const fused = this.fusion(lists, { k: this.retrieval.rrf_k });
        const filtered = applyMetadataFilters(fused, processed.filters);
        return {
          sliced: filtered.slice(0, limit),
          counts: {
            candidates: lists.reduce((total, list) => total + list.length, 0),
            fused: fused.length,
            filtered: filtered.length,
            limit,
          },
        };
      },
      (result) => ({
        method: 'rrf',
        k: this.retrieval.rrf_k,
        ...result.counts,
        // 课 8：融合后的排名快照 = 「最终顺序」（页面拿它当 Rerank 之前的 before）
        top: rankSnapshot(result.sliced),
      }),
    );

    return fusionResult.sliced;
  }

  // -------------------------------------------------------------------------

  /**
   * 并行跑两路，返回「成功那几路」的候选列表（失败的路被丢掉 → 自然就是降级）。
   * 顺序固定为 `[dense, sparse]`：RRF 里先出现的那一路决定 text / metadata 用谁的。
   */
  private async recallBothPaths(
    processed: ProcessedQuery,
    trace?: TraceContext,
  ): Promise<readonly (readonly RetrievalResult[])[]> {
    const collection = readCollection(processed.filters) ?? this.defaultCollection;

    const [dense, sparse] = await Promise.allSettled([
      this.denseRetriever.retrieve(processed.original, this.retrieval.dense_top_k, trace),
      this.retrieveSparse(processed, collection, trace),
    ]);

    const lists: RetrievalResult[][] = [];
    if (dense.status === 'fulfilled') {
      lists.push(dense.value);
    }
    if (sparse.status === 'fulfilled') {
      lists.push(sparse.value);
    }

    if (dense.status === 'rejected' && sparse.status === 'rejected') {
      // 两路都炸才抛：此时确实拿不出任何结果，硬编一个「空结果」等于骗调用方
      throw new LibsError(
        `混合检索两路都失败：dense=${describeReason(dense.reason)}；sparse=${describeReason(sparse.reason)}`,
        { cause: dense.reason },
      );
    }
    if (dense.status === 'rejected') {
      this.logger.warn('稠密召回失败，降级为稀疏单路', { error: describeReason(dense.reason) });
    }
    if (sparse.status === 'rejected') {
      this.logger.warn('稀疏召回失败，降级为稠密单路', { error: describeReason(sparse.reason) });
    }

    return lists;
  }

  /**
   * 稀疏路：
   *  - 有集合名（`filters.collection` 或 `defaultCollection`）→ 只查那个 `{collection}.json`；
   *  - 没有集合名 → `retrieveAll`：枚举 `bm25_dir` 里所有集合各查一遍，按名次合并
   *    （不能跳过：dense 是查全表的，跳过就等于「不限集合时永远只有语义一路」）。
   */
  private async retrieveSparse(
    processed: ProcessedQuery,
    collection: string | undefined,
    trace?: TraceContext,
  ): Promise<RetrievalResult[]> {
    if (collection === undefined) {
      return await this.sparseRetriever.retrieveAll(
        processed.keywords,
        this.retrieval.sparse_top_k,
        trace,
      );
    }
    return await this.sparseRetriever.retrieve(
      collection,
      processed.keywords,
      this.retrieval.sparse_top_k,
      trace,
    );
  }
}

/**
 * metadata 后置过滤（spec 的 `_apply_metadata_filters`）。
 *
 * 语义只有三条，够用且好解释：
 *  - 多个键之间是 **AND**；
 *  - 单个键的值给**数组 = IN**（任意一个相等即可）；
 *  - `undefined` / `null` 的值 = **没约束**（方便调用方把「可选参数」直接塞进来）；
 *    metadata 里**没有**这个键则视为不匹配（过滤就是要筛掉它）。
 *
 * 比较是**严格相等**（`3` 不匹配 `'3'`）：JSON 里 `page` 是 number，写错类型应该查不出来，
 * 而不是被 `String()` 悄悄救回来。非标量（对象 / 数组）退化成字符串比较
 * —— 按 C12 的约定它们在 metadata 里本来就是 `{key}_json` 字符串。
 */
export function applyMetadataFilters(
  candidates: readonly RetrievalResult[],
  filters?: Record<string, unknown> | null,
): RetrievalResult[] {
  const constraints = Object.entries(filters ?? {}).filter(
    ([, expected]) => expected !== undefined && expected !== null,
  );
  if (constraints.length === 0) {
    return [...candidates];
  }
  return candidates.filter((candidate) =>
    constraints.every(([key, expected]) => matchesValue(candidate.metadata[key], expected)),
  );
}

function matchesValue(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    return expected.some((one) => matchesValue(actual, one));
  }
  if (actual === undefined) {
    return false;
  }
  return scalarOf(actual) === scalarOf(expected);
}

/** 标量原样比，其它（对象 / 数组）退化成字符串（metadata 里非标量本是 `{key}_json`） */
function scalarOf(value: unknown): string | number | boolean | null {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value === null) {
    return null;
  }
  return String(value);
}

/** `filters.collection` 只认非空字符串（数字 / 空串一律当没给） */
function readCollection(filters: Record<string, unknown>): string | undefined {
  const value = filters['collection'];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** 错误消息里只带「类名 + 消息」，不把整段 stack 甩进日志 / LibsError */
function describeReason(reason: unknown): string {
  if (reason instanceof Error) {
    return `${reason.name}: ${reason.message}`;
  }
  return String(reason);
}

/**
 * 课 6 · 埋点的薄封装：`trace` 没传（老调用方 / 不关心耗时）就只跑活、一次打点都不做。
 *
 * 为什么不直接写 `trace?.measure(...)`：`trace?.` 在 `undefined` 时会**整个表达式变成
 * undefined**，不会执行 `run()` —— 那是很隐蔽的 bug。这里显式分支，语义清楚。
 */
async function timed<T>(
  trace: TraceContext | undefined,
  stage: string,
  run: () => Promise<T> | T,
  data?: Record<string, unknown> | StageDataBuilder<T>,
): Promise<T> {
  if (trace === undefined) {
    return await run();
  }
  return await trace.measure(stage, run, data);
}
