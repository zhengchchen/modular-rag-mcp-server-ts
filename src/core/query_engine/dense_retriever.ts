/**
 * 课 4 · D2 DenseRetriever（DEV_SPEC D2 / 行 2675-2696）
 *
 * 三步，且只有三步：**问句 → 向量 → 查库 → 统一形状**。
 *   query → embedding.embedOne(query) → vectorStore.query(vector, {topK}) → RetrievalResult[]
 *
 * 为什么这一层「薄」也要单独存在：
 *  1. **编排是有成本的**：空查询不该发请求（一次 embedding 就是钱）；一次检索只该 embed 一次；
 *     向量库的 `VectorHit`（带 distance / score）要翻译成上层的 `RetrievalResult`。
 *  2. **它是「稠密那一路」**：D5 HybridSearch 会把它和 D3 SparseRetriever 并行跑，
 *     然后交给 D4 融合 —— 两路的输出形状必须一致（都在这里统一）。
 *  3. **失败不在这里吞**：向量库挂了要冒出去，由 D5 决定「降级成单路」还是「整次失败」。
 *     分层原则：**谁有备选方案，谁负责 catch**。
 *
 * 两个刻意的「不做」：
 *  - **不接 filters**：本仓库的 `BaseVectorStore.query` 只按相似度取 top-k，没有 metadata 过滤
 *    （课 2 契约 4 已声明）；按集合 / 字段过滤统一在 D5 后置做（spec D5 就是这么安排的）。
 *  - **不截断语义**：`topK` 只是「问库要多少条」，上层要各自取 `dense_top_k` 是配置的事。
 */
import type { TraceContext } from '@/core/trace/trace_context';
import { rankSnapshot } from '@/core/trace/rank_snapshot';
import { parseRetrievalResult, type RetrievalResult } from '@/core/types';
import type { BaseEmbedding } from '@/libs/embedding/base_embedding';
import { LibsError } from '@/libs/errors';
import type { BaseVectorStore } from '@/libs/vector_store/base_vector_store';

export interface DenseRetrieverDeps {
  /** 查询侧向量化（与建库时同一个模型，否则维度/语义空间都对不上） */
  readonly embedding: BaseEmbedding;
  /** 向量库（生产 = LanceDB；测试注入 InMemoryVectorStore） */
  readonly vectorStore: BaseVectorStore;
}

export class DenseRetriever {
  private readonly embedding: BaseEmbedding;
  private readonly vectorStore: BaseVectorStore;

  constructor(deps: DenseRetrieverDeps) {
    this.embedding = deps.embedding;
    this.vectorStore = deps.vectorStore;
  }

  /**
   * 语义召回。
   * @param query 原始问句（空 / 纯空白 → 直接 `[]`，不发请求）
   * @param topK 问向量库要多少条候选（必须正整数）
   * @param trace 可选：会留 `dense.embed` / `dense.query` 两段（课 5 的耗时瀑布图用）
   * @throws LibsError topK 非法
   * @throws ProviderCallError / LibsError embedding 或向量库失败（不在这里吞，见文件头第 3 条）
   */
  async retrieve(query: string, topK: number, trace?: TraceContext): Promise<RetrievalResult[]> {
    if (!Number.isInteger(topK) || topK <= 0) {
      throw new LibsError(`DenseRetriever 的 topK 必须是正整数，收到 ${String(topK)}`);
    }
    if (query.trim() === '') {
      return []; // 空问句没有语义可召回，别浪费一次 embedding 请求
    }

    const vector = await this.embed(query, trace);
    const hits = await this.queryStore(vector, topK, trace);

    return hits.map((hit) =>
      parseRetrievalResult({
        chunk_id: hit.record.id,
        score: hit.score,
        text: hit.record.text,
        metadata: hit.record.metadata ?? {},
      }),
    );
  }

  // -------------------------------------------------------------------------

  private async embed(query: string, trace?: TraceContext): Promise<number[]> {
    const run = async (): Promise<number[]> => await this.embedding.embedOne(query);
    if (trace === undefined) {
      return await run();
    }
    return await trace.measure('dense.embed', run, { model: this.embedding.model });
  }

  private async queryStore(
    vector: readonly number[],
    topK: number,
    trace?: TraceContext,
  ): Promise<Awaited<ReturnType<BaseVectorStore['query']>>> {
    const run = async () => await this.vectorStore.query(vector, { topK });
    if (trace === undefined) {
      return await run();
    }
    return await trace.measure('dense.query', run, (hits) => ({
      top_k: topK,
      collection: this.vectorStore.collectionName,
      // 课 8：排名快照（Dashboard「Dense vs Sparse 对比」要顺序 + 分数，光有计数画不出来）
      top: rankSnapshot(hits.map((hit) => ({ chunk_id: hit.record.id, score: hit.score }))),
    }));
  }
}
