/**
 * 课 4 · D3 SparseRetriever（DEV_SPEC D3 / 行 2698-2720）
 *
 * 与 D2 DenseRetriever 对称的「稀疏那一路」：
 *   keywords → 读 `{bm25_dir}/{collection}.json` → 按 postings 累加 BM25 分
 *            → 取 top-k chunk_id → `vectorStore.getByIds()` 补 text/metadata → RetrievalResult[]
 *
 * 三个关键判断（面试常问）：
 *  1. **为什么命中后还要回向量库**：倒排表**故意不存正文**（C11 的落盘格式只有
 *     `{idf, df, postings}`）—— 正文只存一份，避免「两份数据改一处忘一处」。
 *     所以按 id 取正文是必需的，而 `BaseVectorStore.getByIds` 正是课 2 为此留的接口。
 *  2. **为什么用 `stats.doc_count` / `df` 重算 IDF，而不是读索引里的 `idf`**：
 *     索引里那份是 spec 原式（会为负）。打分口径换成 Lucene 恒正版（AGENTS.md ADR），
 *     索引里的 `idf` 字段因此弃用 —— 这只改「怎么算分」，不动「索引存什么」。
 *  3. **确定性**：同分时按 `chunk_id` 升序。排序不稳定会让「同一句话查两次顺序不同」，
 *     评估（课 6）就没法复现。
 *
 * 失败策略：**不在这里吞异常**（读索引失败 / 向量库挂 → 冒出去）。是否降级成单路是
 * D5 HybridSearch 的策略（谁有备选方案，谁负责 catch）。
 *
 * 4. **`retrieveAll`（无集合名时用）**：BM25 索引是每集合一个文件，而查询侧的 `collection`
 *    是可选的（MCP 工具参数）。没有集合名时不再「跳过稀疏路」，而是枚举 `bm25_dir` 里所有集合
 *    各查一遍，再按**名次**合并。
 *    为什么必须按名次（而不是按分数）：每个集合的 N / avgdl / df 是**各算各的** →
 *    BM25 分数跨集合量纲不可比（8 doc 的集合里随便一个词分都很高）。所以合并复用 RRF 的口径
 *    （只看「你在这个集合排第几」）；代价是合并后的 score 是 RRF 分（≈0.01 量级），
 *    不是 BM25 分 —— trace 里用 `merged_by: 'rrf-rank'` 标出来。
 */
import { DEFAULT_BM25_B, DEFAULT_BM25_K1, bm25Score } from '@/core/query_engine/bm25_scorer';
import { DEFAULT_RRF_K } from '@/core/query_engine/fusion';
import { rankSnapshot } from '@/core/trace/rank_snapshot';
import type { StageDataBuilder, TraceContext } from '@/core/trace/trace_context';
import { parseRetrievalResult, type RetrievalResult } from '@/core/types';
import type { Bm25Index, BM25Indexer } from '@/ingestion/storage/bm25_indexer';
import { LibsError } from '@/libs/errors';
import type { BaseVectorStore } from '@/libs/vector_store/base_vector_store';
import { getLogger, type Logger } from '@/observability/logger';

/** 打分结果（还没有正文）：`chunk_id` + 分数。跨集合合并也在这个形状上做 */
export interface RankedHit {
  readonly chunk_id: string;
  readonly score: number;
}

/**
 * 稀疏路「没结果」的**原因**：记进 trace 的 `sparse.skip` 段，页面据此给不同文案。
 *
 * 为什么需要它：以前这一路空着，页面只有一句「这一路没有召回（或没有排名快照）」——
 * 到底是没有索引、没提取到关键词、还是关键词没命中，全看不出来，
 * 于是「稀疏路永远 0」这个真 bug 在页面上躺了很久没人发现。
 */
export type SparseSkipReason =
  | 'no_keywords' // 问句没提取到关键词（QueryProcessor 只留长度 ≥2 的非数字词）
  | 'no_index' // 没有对应的 BM25 索引（该集合还没 ingest / 一个索引都没有）
  | 'no_match' // 索引读到了，但关键词在语料里没命中
  | 'no_store_record'; // 倒排表命中了，但向量库里已经没有这些 chunk（刚被删过）

export interface SparseRetrieverDeps {
  /** 读 C11 的索引（只用到 `load()` / `listCollections()`） */
  readonly bm25Indexer: Pick<BM25Indexer, 'load' | 'listCollections'>;
  /** 按 chunk_id 取正文（`getByIds`） */
  readonly vectorStore: BaseVectorStore;
  /** BM25 词频饱和系数，默认取 `settings.retrieval.k1` */
  readonly k1?: number;
  /** BM25 长度归一化强度，默认取 `settings.retrieval.b` */
  readonly b?: number;
  /** 跨集合合并用的 RRF 平滑常数，默认取 `settings.retrieval.rrf_k` */
  readonly rrfK?: number;
  /** 测试注入；默认 stderr 结构化日志 */
  readonly logger?: Logger;
}

export class SparseRetriever {
  private readonly bm25Indexer: Pick<BM25Indexer, 'load' | 'listCollections'>;
  private readonly vectorStore: BaseVectorStore;
  private readonly k1: number;
  private readonly b: number;
  private readonly rrfK: number;
  private readonly logger: Logger;

  constructor(deps: SparseRetrieverDeps) {
    this.bm25Indexer = deps.bm25Indexer;
    this.vectorStore = deps.vectorStore;
    this.k1 = deps.k1 ?? DEFAULT_BM25_K1;
    this.b = deps.b ?? DEFAULT_BM25_B;
    this.rrfK = deps.rrfK ?? DEFAULT_RRF_K;
    this.logger = deps.logger ?? getLogger();
  }

  /**
   * 关键词召回。
   * @param collection 读哪个集合的 BM25 索引（= ingest 时的 `--collection`）
   * @param keywords `QueryProcessor` 产出的关键词（已去重、小写；空数组 → `[]`）
   * @param topK 返回条数（正整数）
   * @param trace 可选：留 `sparse.load` / `sparse.score` / `sparse.fetch`
   */
  async retrieve(
    collection: string,
    keywords: readonly string[],
    topK: number,
    trace?: TraceContext,
  ): Promise<RetrievalResult[]> {
    if (!Number.isInteger(topK) || topK <= 0) {
      throw new LibsError(`SparseRetriever 的 topK 必须是正整数，收到 ${String(topK)}`);
    }
    if (keywords.length === 0) {
      // 没有关键词就没有词面召回（不是错误：纯语义查询会有这种输入）
      await this.recordSkip('no_keywords', trace);
      return [];
    }

    const index = await this.loadIndex(collection, trace);
    if (index === null) {
      // 这个集合还没 ingest（或索引被删了）：返回空，让上层提示「先 pnpm ingest」
      this.logger.warn('BM25 索引不存在，稀疏召回返回空', { collection });
      await this.recordSkip('no_index', trace, { collection });
      return [];
    }

    const ranked = await this.score(index, keywords, topK, trace);
    if (ranked.length === 0) {
      await this.recordSkip('no_match', trace, { collection });
      return [];
    }

    const results = await this.toResults(ranked, trace);
    if (results.length === 0) {
      await this.recordSkip('no_store_record', trace, { collection });
    }
    return results;
  }

  /**
   * 不指定集合时的稀疏召回：**枚举所有集合，各查一遍，按名次合并**。
   *
   * 为什么要有它：`collection` 是可选参数（MCP 工具 / 一次查全库的用法），而 BM25 索引
   * 每集合一个文件 —— 旧行为是「没有集合名就跳过稀疏路」，于是页面上永远是
   * 「Dense 有 10 条、Sparse 0 条」。dense 之所以不需要集合名，是因为所有 chunk 都在
   * 同一张向量表里（集合名只是 metadata）。
   *
   * @param keywords `QueryProcessor` 产出的关键词（空数组 → `[]`，一次盘都不读）
   * @param topK 合并后返回条数
   * @param trace 可选：`sparse.load`（记有哪些集合）/ `sparse.score`（合并后的排名快照）/ `sparse.fetch`
   */
  async retrieveAll(
    keywords: readonly string[],
    topK: number,
    trace?: TraceContext,
  ): Promise<RetrievalResult[]> {
    if (!Number.isInteger(topK) || topK <= 0) {
      throw new LibsError(`SparseRetriever 的 topK 必须是正整数，收到 ${String(topK)}`);
    }
    if (keywords.length === 0) {
      await this.recordSkip('no_keywords', trace);
      return [];
    }

    // 一个 span 装「枚举 + 逐个 load」：每集合一个 span 会让 append-only 的 trace 膨胀
    const loaded = await measured(
      trace,
      'sparse.load',
      async () => {
        const collections = await this.bm25Indexer.listCollections();
        const indexes: Array<{ collection: string; index: Bm25Index }> = [];
        for (const collection of collections) {
          const index = await this.bm25Indexer.load(collection);
          if (index !== null) {
            indexes.push({ collection, index });
          }
        }
        return { collections, indexes };
      },
      (result) => ({
        collections: result.collections,
        collection_count: result.collections.length,
        indexed_count: result.indexes.length,
      }),
    );

    if (loaded.indexes.length === 0) {
      // 一个索引都没有（还没 ingest / 索引被删了）：返回空，让上层提示「先 pnpm ingest」
      this.logger.warn('没有任何 BM25 索引，稀疏召回返回空', { collections: loaded.collections });
      await this.recordSkip('no_index', trace, { collections: loaded.collections });
      return [];
    }

    const merged = await measured(
      trace,
      'sparse.score',
      () => {
        const perCollection = loaded.indexes.map(({ collection, index }) => ({
          collection,
          ranked: this.scoreIndex(index, keywords, topK),
        }));
        const ranked = mergeRankedLists(
          perCollection.map((entry) => entry.ranked),
          this.rrfK,
        ).slice(0, topK);
        return {
          ranked,
          hit_collections: perCollection
            .filter((entry) => entry.ranked.length > 0)
            .map((entry) => entry.collection),
          doc_count: loaded.indexes.reduce((total, item) => total + item.index.stats.doc_count, 0),
        };
      },
      (result) => ({
        keyword_count: keywords.length,
        collection_count: loaded.indexes.length,
        doc_count: result.doc_count,
        hit_collections: result.hit_collections,
        // 页面 / 排障一眼看懂：这是名次合并出来的分，不是 BM25 分（不可与 dense 分数比大小）
        merged_by: 'rrf-rank',
        rrf_k: this.rrfK,
        top: rankSnapshot(result.ranked),
      }),
    );

    if (merged.ranked.length === 0) {
      await this.recordSkip('no_match', trace, { collections: loaded.collections });
      return [];
    }

    const results = await this.toResults(merged.ranked, trace);
    if (results.length === 0) {
      await this.recordSkip('no_store_record', trace, { collections: loaded.collections });
    }
    return results;
  }

  // -------------------------------------------------------------------------

  /**
   * 记一段 0ms 的 `sparse.skip`（**旁路**：没有 trace 就什么都不做）。
   * 瀑布图上会多一行「稀疏路停在哪一步」，而不是让页面只能猜。
   */
  private async recordSkip(
    reason: SparseSkipReason,
    trace?: TraceContext,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    if (trace === undefined) {
      return;
    }
    await trace.measure('sparse.skip', () => undefined, { reason, ...extra });
  }

  private async loadIndex(collection: string, trace?: TraceContext): Promise<Bm25Index | null> {
    const run = async (): Promise<Bm25Index | null> => await this.bm25Indexer.load(collection);
    if (trace === undefined) {
      return await run();
    }
    return await trace.measure('sparse.load', run, { collection });
  }

  /** 单集合打分（带 trace 的那层壳）：`sparse.score` 的 data 保持课 8 的形状 */
  private async score(
    index: Bm25Index,
    keywords: readonly string[],
    topK: number,
    trace?: TraceContext,
  ): Promise<RankedHit[]> {
    if (trace === undefined) {
      return this.scoreIndex(index, keywords, topK);
    }
    return await trace.measure('sparse.score', () => this.scoreIndex(index, keywords, topK), (scored) => ({
      keyword_count: keywords.length,
      doc_count: index.stats.doc_count,
      // 课 8：BM25 的排名快照（含分数 —— 与 dense 侧同一把口径，页面才能并排比）
      top: rankSnapshot(scored),
    }));
  }

  /** 累加打分 → 取 top-k（同分按 chunk_id 升序，保证确定性）。纯同步：两组调用方共用一份 */
  private scoreIndex(index: Bm25Index, keywords: readonly string[], topK: number): RankedHit[] {
    const totals = new Map<string, number>();
    const { doc_count: docCount, avg_doc_length: avgDocLength } = index.stats;

    for (const keyword of keywords) {
      const entry = index.terms[keyword];
      if (entry === undefined) {
        continue; // 查询词比语料「宽」是常态（这个语料里没这个词），不是错误
      }
      for (const posting of entry.postings) {
        const score = bm25Score({
          tf: posting.tf,
          docLength: posting.doc_length,
          df: entry.df,
          docCount,
          avgDocLength,
          k1: this.k1,
          b: this.b,
        });
        totals.set(posting.chunk_id, (totals.get(posting.chunk_id) ?? 0) + score);
      }
    }

    return [...totals.entries()]
      .map(([chunk_id, score]) => ({ chunk_id, score }))
      .sort((left, right) =>
        right.score !== left.score
          ? right.score - left.score
          : left.chunk_id < right.chunk_id
            ? -1
            : left.chunk_id > right.chunk_id
              ? 1
              : 0,
      )
      .slice(0, topK);
  }

  /** 打分结果 → 带正文的 `RetrievalResult[]`（按 chunk_id 回向量库取正文） */
  private async toResults(
    ranked: readonly RankedHit[],
    trace?: TraceContext,
  ): Promise<RetrievalResult[]> {
    const records = await this.fetchRecords(
      ranked.map((entry) => entry.chunk_id),
      trace,
    );
    const byId = new Map(records.map((record) => [record.id, record]));

    // 倒排表里有、向量库里没有（被删了 / 没写进去）→ 直接丢掉这条，不伪造空 text
    return ranked.flatMap((entry) => {
      const record = byId.get(entry.chunk_id);
      if (record === undefined) {
        return [];
      }
      return [
        parseRetrievalResult({
          chunk_id: entry.chunk_id,
          score: entry.score,
          text: record.text,
          metadata: record.metadata ?? {},
        }),
      ];
    });
  }

  private async fetchRecords(
    ids: readonly string[],
    trace?: TraceContext,
  ): Promise<Awaited<ReturnType<BaseVectorStore['getByIds']>>> {
    const run = async () => await this.vectorStore.getByIds(ids);
    if (trace === undefined) {
      return await run();
    }
    return await trace.measure('sparse.fetch', run, { id_count: ids.length });
  }
}

/**
 * 多份「已排序候选」→ 一份，**只看名次**（RRF，`score = Σ 1/(k + rank)`，rank 从 1 开始）。
 *
 * 为什么不按原始分数排：见文件头第 4 条（每个集合的 BM25 分数量纲不同）。
 * 为什么与 `rrfFuse` 分开写而不是复用：`rrfFuse` 吃的是 `RetrievalResult`（要带正文），
 * 而这里还在「只有 chunk_id + 分数」的阶段 —— 正文要合并完之后才回库取。
 * 两条约定与 `rrfFuse` 一致：同一路里重复 id 只按最好名次计一次；同分按 chunk_id 升序。
 */
export function mergeRankedLists(lists: readonly (readonly RankedHit[])[], k: number): RankedHit[] {
  if (!Number.isInteger(k) || k <= 0) {
    throw new LibsError(`RRF 的 k 必须是正整数，收到 ${String(k)}`);
  }

  const totals = new Map<string, number>();
  for (const list of lists) {
    const seen = new Set<string>();
    list.forEach((item, index) => {
      if (seen.has(item.chunk_id)) {
        return;
      }
      seen.add(item.chunk_id);
      totals.set(item.chunk_id, (totals.get(item.chunk_id) ?? 0) + 1 / (k + index + 1));
    });
  }

  return [...totals.entries()]
    .map(([chunk_id, score]) => ({ chunk_id, score }))
    .sort((left, right) =>
      right.score !== left.score
        ? right.score - left.score
        : left.chunk_id < right.chunk_id
          ? -1
          : left.chunk_id > right.chunk_id
            ? 1
            : 0,
    );
}

/**
 * 同 D5 `timed`：`trace` 没传就只跑活、一次打点都不做。
 * 不写 `trace?.measure(...)` —— 可选链在 undefined 时会把整个表达式短路成 undefined，
 * `run()` 就根本不会执行（很隐蔽的 bug）。
 */
async function measured<T>(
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
