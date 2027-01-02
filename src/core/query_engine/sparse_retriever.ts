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
 */
import { DEFAULT_BM25_B, DEFAULT_BM25_K1, bm25Score } from '@/core/query_engine/bm25_scorer';
import { rankSnapshot } from '@/core/trace/rank_snapshot';
import type { TraceContext } from '@/core/trace/trace_context';
import { parseRetrievalResult, type RetrievalResult } from '@/core/types';
import type { Bm25Index, BM25Indexer } from '@/ingestion/storage/bm25_indexer';
import { LibsError } from '@/libs/errors';
import type { BaseVectorStore } from '@/libs/vector_store/base_vector_store';
import { getLogger, type Logger } from '@/observability/logger';

export interface SparseRetrieverDeps {
  /** 读 C11 的索引（只用到 `load()`） */
  readonly bm25Indexer: BM25Indexer;
  /** 按 chunk_id 取正文（`getByIds`） */
  readonly vectorStore: BaseVectorStore;
  /** BM25 词频饱和系数，默认取 `settings.retrieval.k1` */
  readonly k1?: number;
  /** BM25 长度归一化强度，默认取 `settings.retrieval.b` */
  readonly b?: number;
  /** 测试注入；默认 stderr 结构化日志 */
  readonly logger?: Logger;
}

export class SparseRetriever {
  private readonly bm25Indexer: BM25Indexer;
  private readonly vectorStore: BaseVectorStore;
  private readonly k1: number;
  private readonly b: number;
  private readonly logger: Logger;

  constructor(deps: SparseRetrieverDeps) {
    this.bm25Indexer = deps.bm25Indexer;
    this.vectorStore = deps.vectorStore;
    this.k1 = deps.k1 ?? DEFAULT_BM25_K1;
    this.b = deps.b ?? DEFAULT_BM25_B;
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
      return []; // 没有关键词就没有词面召回（不是错误：纯语义查询会有这种输入）
    }

    const index = await this.loadIndex(collection, trace);
    if (index === null) {
      // 这个集合还没 ingest（或索引被删了）：返回空，让上层提示「先 pnpm ingest」
      this.logger.warn('BM25 索引不存在，稀疏召回返回空', { collection });
      return [];
    }

    const ranked = await this.score(index, keywords, topK, trace);
    if (ranked.length === 0) {
      return [];
    }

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

  // -------------------------------------------------------------------------

  private async loadIndex(collection: string, trace?: TraceContext): Promise<Bm25Index | null> {
    const run = async (): Promise<Bm25Index | null> => await this.bm25Indexer.load(collection);
    if (trace === undefined) {
      return await run();
    }
    return await trace.measure('sparse.load', run, { collection });
  }

  /** 累加打分 → 取 top-k（同分按 chunk_id 升序，保证确定性） */
  private async score(
    index: Bm25Index,
    keywords: readonly string[],
    topK: number,
    trace?: TraceContext,
  ): Promise<Array<{ chunk_id: string; score: number }>> {
    const run = async (): Promise<Array<{ chunk_id: string; score: number }>> => {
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
    };

    if (trace === undefined) {
      return await run();
    }
    return await trace.measure('sparse.score', run, (scored) => ({
      keyword_count: keywords.length,
      doc_count: index.stats.doc_count,
      // 课 8：BM25 的排名快照（含分数 —— 与 dense 侧同一把口径，页面才能并排比）
      top: rankSnapshot(scored),
    }));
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
