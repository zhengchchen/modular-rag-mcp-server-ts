/**
 * 课 4 · 查询链路装配（D7 的 CLI 与将来的 MCP `query_knowledge_hub` 共用）
 *
 * 和 C14 的 `createIngestionPipeline(settings, deps)` 对称：**配置 → 一整套可用的对象**，
 * 依赖可以逐项注入（测试给 Fake embedding / 内存向量库，不联网、不花钱）。
 *
 * 为什么要有这一层而不是把装配写在 `scripts/query.ts` 里：
 *  1. 「哪个配置造哪个对象」是**领域知识**（`retrieval.k1/b` 归 SparseRetriever、
 *     `rerank.top_k` 归 CoreReranker、`rerank.backend` 归 libs 工厂）—— 写在脚本里，
 *     下一个调用方（MCP 工具 / 课 6 评估）就得抄一遍；
 *  2. 装配顺序里有异步（工厂是 async）与条件分支（llm 后端才需要 LLM 实例），
 *     集中一处才不会在某个调用点漏掉。
 *
 * 两处「按需造」：
 *  - 只有 `rerank.backend === 'llm'` 才去造 LLM（默认 none 不该因为没配 key 就起不来）；
 *  - BM25 / 向量库 / embedding 都是必造的（检索两路都要用）。
 */
import { createBm25Indexer, type BM25Indexer } from '@/ingestion/storage/bm25_indexer';
import { createEmbedding } from '@/libs/embedding/embedding_factory';
import type { BaseEmbedding } from '@/libs/embedding/base_embedding';
import { createLLM } from '@/libs/llm/llm_factory';
import { createReranker } from '@/libs/reranker/reranker_factory';
import type { BaseReranker } from '@/libs/reranker/base_reranker';
import { createVectorStore } from '@/libs/vector_store/vector_store_factory';
import type { BaseVectorStore } from '@/libs/vector_store/base_vector_store';
import { type Logger } from '@/observability/logger';

import { DenseRetriever } from '@/core/query_engine/dense_retriever';
import { HybridSearch } from '@/core/query_engine/hybrid_search';
import { QueryProcessor } from '@/core/query_engine/query_processor';
import { CoreReranker } from '@/core/query_engine/reranker';
import { SparseRetriever } from '@/core/query_engine/sparse_retriever';
import type { Settings } from '@/core/settings';

export interface QueryEngineDeps {
  readonly embedding?: BaseEmbedding;
  readonly vectorStore?: BaseVectorStore;
  readonly bm25Indexer?: BM25Indexer;
  readonly reranker?: BaseReranker;
  readonly queryProcessor?: QueryProcessor;
  readonly logger?: Logger;
}

export interface QueryEngine {
  /** D5：两路召回 + RRF + metadata 过滤 */
  readonly hybridSearch: HybridSearch;
  /** D6：精排（失败回退融合排序，并标记 fallback） */
  readonly coreReranker: CoreReranker;
}

/**
 * 上层（MCP 工具 / 评估脚本 / 测试替身）只需要的**结构化**接口。
 *
 * 为什么另给一个 `Like` 而不是直接用 `QueryEngine`：`HybridSearch` / `CoreReranker` 有私有字段，
 * TS 的类类型带 private 就**无法**被对象字面量满足 —— 测试想塞一个「只实现 search/rerank 的替身」
 * 就必须走结构化接口（同 D5 的 `DenseRetrieverLike` / `SparseRetrieverLike` 的做法）。
 */
export interface QueryEngineLike {
  readonly hybridSearch: { readonly search: HybridSearch['search'] };
  readonly coreReranker: { readonly rerank: CoreReranker['rerank'] };
}

export async function createQueryEngine(
  settings: Settings,
  deps: QueryEngineDeps = {},
): Promise<QueryEngine> {
  const embedding = deps.embedding ?? (await createEmbedding(settings.embedding));
  const vectorStore = deps.vectorStore ?? (await createVectorStore(settings.vector_store));
  const bm25Indexer = deps.bm25Indexer ?? createBm25Indexer(settings.ingestion);

  let reranker = deps.reranker;
  if (reranker === undefined) {
    // 只有 llm 后端需要 LLM 实例（默认 none：不该因为没配 api_key 就起不来）
    const llm = settings.rerank.backend === 'llm' ? await createLLM(settings.llm) : undefined;
    reranker = await createReranker(settings.rerank, llm === undefined ? {} : { llm });
  }

  const hybridSearch = new HybridSearch({
    retrieval: settings.retrieval,
    queryProcessor: deps.queryProcessor ?? new QueryProcessor(),
    denseRetriever: new DenseRetriever({ embedding, vectorStore }),
    sparseRetriever: new SparseRetriever({
      bm25Indexer,
      vectorStore,
      k1: settings.retrieval.k1,
      b: settings.retrieval.b,
      // 跨集合合并（无 collection 时）用的 RRF 平滑常数：与 D4 融合同一把口径
      rrfK: settings.retrieval.rrf_k,
    }),
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
  });

  const coreReranker = new CoreReranker({
    reranker,
    topK: settings.rerank.top_k,
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
  });

  return { hybridSearch, coreReranker };
}
