/**
 * 课 4 · D5 HybridSearch 编排（DEV_SPEC D5 / 行 2730-2745）
 *
 * 流程就是 spec 那一行：
 *   query_processor.process() → 并行(dense.retrieve + sparse.retrieve) → fusion.fuse()
 *                             → metadata 后置过滤 → Top-K
 *
 * 三件必须钉住的验收标准（spec 2741-2744）：
 *  1. 返回 Top-K，且 text / metadata 都在；
 *  2. filters 生效：`collection`（切片 4.3 已盖进 chunk metadata）、`doc_type`（loader 写的）；
 *  3. **任一路失败能降级到单路** —— 这是本片唯一「策略性」的代码，用 `Promise.allSettled`
 *     而不是 `Promise.all`：all 是「一个失败就全崩」，allSettled 才允许「收下成功的那一路」。
 *
 * 为什么用真 DenseRetriever + 真 SparseRetriever 而不是两个 fake（这是集成测试）：
 *  夹具数据（内存向量库 + 真的 BM25 索引文件）能跑通，才说明 D2 / D3 / D4 的接口真的接得上；
 *  需要「模拟某一路失败」时就地换成会抛错的替身（它只实现 `retrieve` 一个方法）。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { DenseRetriever } from '@/core/query_engine/dense_retriever';
import {
  HybridSearch,
  applyMetadataFilters,
  type DenseRetrieverLike,
  type SparseRetrieverLike,
} from '@/core/query_engine/hybrid_search';
import { QueryProcessor } from '@/core/query_engine/query_processor';
import { SparseRetriever } from '@/core/query_engine/sparse_retriever';
import type { Settings } from '@/core/settings';
import { TraceContext } from '@/core/trace/trace_context';
import type { RetrievalResult } from '@/core/types';
import { SparseEncoder } from '@/ingestion/embedding/sparse_encoder';
import { BM25Indexer } from '@/ingestion/storage/bm25_indexer';
import { LibsError } from '@/libs/errors';

import { FakeEmbedding } from '../fixtures/embedding';
import { InMemoryVectorStore } from '../fixtures/vector_store';

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 断言与 ICU 切分解耦：查询侧与建索引侧都用「按空格切」 */
const whitespace = (text: string): string[] => text.split(/\s+/).filter((token) => token !== '');

/** `settings.retrieval` 的默认值（改这里等于改配置模板，故显式写全） */
const RETRIEVAL: Settings['retrieval'] = {
  sparse_backend: 'bm25',
  fusion_algorithm: 'rrf',
  dense_top_k: 20,
  sparse_top_k: 20,
  fusion_top_k: 10,
  rrf_k: 60,
  k1: 1.2,
  b: 0.75,
};

/**
 * 语料：`docs` 集合 3 条（d1/d2/d3，进 BM25 索引）+ `other` 集合 1 条（o1，只进向量库）。
 * 向量是 one-hot 变体 → 查询向量 [1,0,0] 时 dense 排序确定：d1(1.0) → o1(0.994) → d2/d3(0)。
 * `docs` 的 BM25 索引里**没有** o1 —— 这正是「sparse 只查一个集合、dense 查全表」的现实。
 */
const DOCS = [
  { id: 'd1', text: '向量 召回 擅长 语义 相似', vector: [1, 0, 0], metadata: { collection: 'docs', doc_type: 'md' } },
  { id: 'd2', text: 'bm25 擅长 关键词 精确 匹配', vector: [0, 1, 0], metadata: { collection: 'docs', doc_type: 'md' } },
  { id: 'd3', text: 'rrf 融合 两路 排名 算法', vector: [0, 0, 1], metadata: { collection: 'docs', doc_type: 'pdf' } },
  { id: 'o1', text: '向量 召回 其他 集合 内容', vector: [0.9, 0.1, 0], metadata: { collection: 'other', doc_type: 'txt' } },
];

interface Harness {
  hybrid: HybridSearch;
  store: InMemoryVectorStore;
  dense: DenseRetriever;
  sparse: SparseRetriever;
  embedding: FakeEmbedding;
}

interface HarnessOptions {
  readonly dense?: DenseRetrieverLike;
  readonly sparse?: SparseRetrieverLike;
  readonly retrieval?: Partial<Settings['retrieval']>;
  readonly defaultCollection?: string;
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'rag-hybrid-test-'));
  dirs.push(dir);
  const indexer = new BM25Indexer({ bm25Dir: join(dir, 'bm25') });
  const store = new InMemoryVectorStore('knowledge_hub');
  // 查询向量固定 [1,0,0]：dense 的排序因此完全可预测
  const embedding = new FakeEmbedding({ dimensions: 3, onEmbed: () => [[1, 0, 0]] });

  await store.upsert(DOCS);

  const encoder = new SparseEncoder({ tokenize: whitespace });
  const docsChunks = DOCS.filter((doc) => doc.metadata.collection === 'docs').map((doc) => ({
    id: doc.id,
    text: doc.text,
    metadata: doc.metadata,
    start_offset: 0,
    end_offset: doc.text.length,
  }));
  await indexer.build('docs', encoder.encode(docsChunks));

  const dense = new DenseRetriever({ embedding, vectorStore: store });
  const sparse = new SparseRetriever({ bm25Indexer: indexer, vectorStore: store });

  const hybrid = new HybridSearch({
    retrieval: { ...RETRIEVAL, ...options.retrieval },
    queryProcessor: new QueryProcessor({ tokenize: whitespace }),
    denseRetriever: options.dense ?? dense,
    sparseRetriever: options.sparse ?? sparse,
    ...(options.defaultCollection === undefined ? {} : { defaultCollection: options.defaultCollection }),
  });

  return { hybrid, store, dense, sparse, embedding };
}

/** 会抛错的替身（单集合 / 跨集合两条路都抛 → 用来验降级） */
function failing(message: string): DenseRetrieverLike & SparseRetrieverLike {
  return {
    retrieve: async () => {
      throw new LibsError(message);
    },
    retrieveAll: async () => {
      throw new LibsError(message);
    },
  } as DenseRetrieverLike & SparseRetrieverLike;
}

const ids = (results: readonly RetrievalResult[]): string[] => results.map((item) => item.chunk_id);

describe('课 4 · D5 HybridSearch 编排', () => {
  it('返回 Top-K：chunk 文本与 metadata 都在，集合过滤生效（dense 全表命中也被滤掉）', async () => {
    const h = await harness();

    const results = await h.hybrid.search('向量 召回', 2, { collection: 'docs' });

    expect(results).toHaveLength(2);
    expect(results[0]?.chunk_id).toBe('d1');
    expect(results[0]?.text).toBe('向量 召回 擅长 语义 相似');
    expect(results[0]?.metadata).toEqual({ collection: 'docs', doc_type: 'md' });
    // o1 在 other 集合：dense 能召回，但被 filters 滤掉
    expect(ids(results)).not.toContain('o1');
  });

  it('两路 RRF 融合：dense rank1 + sparse rank1 → 分数 = 2/(k+1)', async () => {
    const h = await harness();

    const [top] = await h.hybrid.search('向量 召回', 5, { collection: 'docs' });

    expect(top?.chunk_id).toBe('d1'); // 两路都排第一
    expect(top?.score).toBeCloseTo(1 / (60 + 1) + 1 / (60 + 1), 12);
  });

  it('filters 支持 doc_type（loader 写的 metadata 字段）', async () => {
    const h = await harness();

    const results = await h.hybrid.search('rrf 融合', 10, { collection: 'docs', doc_type: 'pdf' });

    expect(ids(results)).toEqual(['d3']);
  });

  it('filters 的值给数组 = IN 语义（doc_type 属于 md|pdf）', async () => {
    const h = await harness();

    const results = await h.hybrid.search('向量 召回', 10, {
      collection: 'docs',
      doc_type: ['md', 'pdf'],
    });

    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(ids(results)).not.toContain('o1');
    expect(results.every((item) => item.metadata['doc_type'] !== 'txt')).toBe(true);
  });

  it('过滤发生在 Top-K 截断之前（top_k=1 也能拿到过滤后的第一名）', async () => {
    const h = await harness();

    // dense 的第一名是 d1（docs）→ 被 collection=other 滤掉，应当返回 o1 而不是空
    const results = await h.hybrid.search('向量 召回', 1, { collection: 'other' });

    expect(ids(results)).toEqual(['o1']);
  });

  it('没有 collection → 稀疏路走 `retrieveAll`（跨集合），不再跳过', async () => {
    const h = await harness();
    let keywordsSeen: readonly string[] | null = null;
    const spy: SparseRetrieverLike = {
      retrieve: async () => {
        throw new LibsError('没有 collection 时不该走单集合路径');
      },
      retrieveAll: async (keywords) => {
        keywordsSeen = keywords;
        return [];
      },
    };
    const counting = new HybridSearch({
      retrieval: RETRIEVAL,
      queryProcessor: new QueryProcessor({ tokenize: whitespace }),
      denseRetriever: h.dense,
      sparseRetriever: spy,
    });

    const results = await counting.search('向量 召回', 5);

    expect(keywordsSeen).toEqual(['向量', '召回']);
    expect(results.length).toBeGreaterThan(0); // dense 单路照样出结果
  });

  it('没有 collection + 有 BM25 索引 → 稀疏路真的命中（d1 两路都中 = 2/61）', async () => {
    const h = await harness();

    const results = await h.hybrid.search('向量 召回', 5);

    const top = results.find((item) => item.chunk_id === 'd1');
    expect(top?.score).toBeCloseTo(2 / (60 + 1), 12);
  });

  it('defaultCollection 可替代 filters.collection 给稀疏路用', async () => {
    const h = await harness({ defaultCollection: 'docs' });

    const results = await h.hybrid.search('向量 召回', 5);

    expect(results[0]?.chunk_id).toBe('d1');
    expect(results[0]?.score).toBeCloseTo(2 / (60 + 1), 12); // 两路都命中 → 稀疏路真的跑了
  });

  it('dense 失败 → 降级为 sparse 单路（正文 / 分数仍是合法 RetrievalResult）', async () => {
    const h = await harness({ dense: failing('dense 炸了：连接超时') });

    const results = await h.hybrid.search('向量 召回', 5, { collection: 'docs' });

    expect(ids(results)).toEqual(['d1']);
    expect(results[0]?.text).toBe('向量 召回 擅长 语义 相似');
    expect(results[0]?.score).toBeCloseTo(1 / (60 + 1), 12); // 只有一路的贡献
  });

  it('sparse 失败 → 降级为 dense 单路', async () => {
    const h = await harness({ sparse: failing('sparse 炸了：索引文件损坏') });

    const results = await h.hybrid.search('向量 召回', 3, { collection: 'docs' });

    expect(results[0]?.chunk_id).toBe('d1');
    expect(results[0]?.score).toBeCloseTo(1 / (60 + 1), 12);
    expect(results.every((item) => item.text !== '')).toBe(true);
  });

  it('两路都失败 → 抛 LibsError（消息里两边的错因都在）', async () => {
    const h = await harness({
      dense: failing('dense 炸了：401'),
      sparse: failing('sparse 炸了：ENOENT'),
    });

    await expect(h.hybrid.search('向量 召回', 5, { collection: 'docs' })).rejects.toThrow(LibsError);
    await expect(h.hybrid.search('向量 召回', 5, { collection: 'docs' })).rejects.toThrow(
      /dense 炸了：401[\s\S]*sparse 炸了：ENOENT/,
    );
  });

  it('空查询 → []，且两路一次都不调用（不花钱、不读盘）', async () => {
    const called: string[] = [];
    const spy = new HybridSearch({
      retrieval: RETRIEVAL,
      queryProcessor: new QueryProcessor({ tokenize: whitespace }),
      denseRetriever: {
        retrieve: async () => {
          called.push('dense');
          return [];
        },
      },
      sparseRetriever: {
        retrieve: async () => {
          called.push('sparse');
          return [];
        },
        retrieveAll: async () => {
          called.push('sparse');
          return [];
        },
      },
      defaultCollection: 'docs',
    });

    expect(await spy.search('   ', 5, { collection: 'docs' })).toEqual([]);
    expect(called).toEqual([]);
  });

  it('fusion_algorithm 非 rrf → LibsError（没实现的分支 fail-fast，不静默）', async () => {
    const h = await harness({ retrieval: { fusion_algorithm: 'weighted_sum' } });

    await expect(h.hybrid.search('向量 召回', 5, { collection: 'docs' })).rejects.toThrow(LibsError);
  });

  it('确定性：同一查询跑两次，顺序与分数完全一致', async () => {
    const h = await harness();

    const first = await h.hybrid.search('向量 召回', 5, { collection: 'docs' });
    const second = await h.hybrid.search('向量 召回', 5, { collection: 'docs' });

    expect(ids(first)).toEqual(ids(second));
    expect(first.map((item) => item.score)).toEqual(second.map((item) => item.score));
  });

  it('rrf_k 来自 settings.retrieval（改成 1 → 分数按 1/(1+rank) 算）', async () => {
    const h = await harness({ retrieval: { rrf_k: 1 } });

    const [top] = await h.hybrid.search('向量 召回', 5, { collection: 'docs' });

    expect(top?.score).toBeCloseTo(1 / 2 + 1 / 2, 12);
  });
});

describe('课 4 · D5 后置过滤 applyMetadataFilters（纯函数）', () => {
  const candidate = (chunk_id: string, metadata: Record<string, unknown>): RetrievalResult => ({
    chunk_id,
    score: 1,
    text: `${chunk_id} 正文`,
    metadata,
  });

  const candidates = [
    candidate('a', { collection: 'docs', doc_type: 'md', page: 3 }),
    candidate('b', { collection: 'docs', doc_type: 'pdf' }),
    candidate('c', { collection: 'other', doc_type: 'txt' }),
  ];

  it('空 filters（undefined / null / {}）→ 原样返回', () => {
    expect(ids(applyMetadataFilters(candidates, undefined))).toEqual(['a', 'b', 'c']);
    expect(ids(applyMetadataFilters(candidates, null))).toEqual(['a', 'b', 'c']);
    expect(ids(applyMetadataFilters(candidates, {}))).toEqual(['a', 'b', 'c']);
  });

  it('多个键是 AND：collection=docs 且 doc_type=md → 只剩 a', () => {
    expect(ids(applyMetadataFilters(candidates, { collection: 'docs', doc_type: 'md' }))).toEqual([
      'a',
    ]);
  });

  it('数组值 = OR：doc_type 属于 [pdf, txt] → 剩下 b / c', () => {
    expect(ids(applyMetadataFilters(candidates, { doc_type: ['pdf', 'txt'] }))).toEqual(['b', 'c']);
  });

  it('metadata 里没有这个键 → 该条被滤掉（不是「不过滤」）', () => {
    expect(ids(applyMetadataFilters(candidates, { page: 3 }))).toEqual(['a']);
  });

  it('数字按严格相等比较（page: 3 匹配 3，不匹配 "3"）', () => {
    expect(ids(applyMetadataFilters(candidates, { page: '3' }))).toEqual([]);
  });

  it('值为 undefined / null 的 filter 当作「没约束」', () => {
    expect(
      ids(applyMetadataFilters(candidates, { collection: 'docs', doc_type: undefined, page: null })),
    ).toEqual(['a', 'b']);
  });
});


// ---------------------------------------------------------------------------
// 课 6 · F3：Query 链路打点（spec 的 5 段口径 → 我们的段名见 docs/lessons/lesson-06.md）
// ---------------------------------------------------------------------------

describe('课 6 · F3 Query 链路打点', () => {
  it('一次检索留齐 spec 的 5 段口径：query_processing / hybrid.recall(含 dense.* sparse.*) / fusion', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.hybrid.search('向量 召回', 3, { collection: 'docs' }, trace);

    const names = trace.toDict().stages.map((stage) => stage.stage);
    expect(names).toEqual(
      expect.arrayContaining([
        'query_processing',
        'hybrid.recall',
        'fusion',
        'dense.embed',
        'dense.query',
        'sparse.load',
        'sparse.score',
        'sparse.fetch',
      ]),
    );
  });

  it('两路并行的段都挂在 hybrid.recall 下面（同一个父 span）', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.hybrid.search('向量 召回', 3, { collection: 'docs' }, trace);

    const stages = trace.toDict().stages;
    const recall = stages.find((stage) => stage.stage === 'hybrid.recall');
    const children = stages
      .filter((stage) => stage.parent_span_id === recall?.span_id)
      .map((stage) => stage.stage);

    expect(recall?.parent_span_id).toBeNull();
    expect(recall?.depth).toBe(0);
    expect(children).toEqual(
      expect.arrayContaining(['dense.embed', 'dense.query', 'sparse.load', 'sparse.score', 'sparse.fetch']),
    );
  });

  it('query_processing 段记 method + 关键词数 + 过滤键', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.hybrid.search('向量 召回', 3, { collection: 'docs' }, trace);

    const stage = trace.toDict().stages.find((s) => s.stage === 'query_processing');
    expect(stage?.data).toEqual({ method: 'rule', keyword_count: 2, filter_keys: ['collection'] });
  });

  it('fusion 段记 method / k / 候选数 → 融合后 → 过滤后 → limit（「为什么只剩 1 条」有据可查）', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.hybrid.search('向量 召回', 1, { collection: 'other' }, trace);

    const stage = trace.toDict().stages.find((s) => s.stage === 'fusion');
    expect(stage?.data).toMatchObject({ method: 'rrf', k: 60, limit: 1 });
    expect(typeof stage?.data?.['candidates']).toBe('number');
    expect(typeof stage?.data?.['fused']).toBe('number');
    expect(stage?.data?.['filtered']).toBe(1);
  });

  it('不传 trace 时一次打点都不做（课 4 的行为不变）', async () => {
    const h = await harness();

    const results = await h.hybrid.search('向量 召回', 2, { collection: 'docs' });

    expect(ids(results)).toContain('d1');
  });
});

// ---------------------------------------------------------------------------
// 课 8 · 排名快照（Dashboard「Query 追踪」页要画 Dense vs Sparse 对比 / Rerank 前后）
// ---------------------------------------------------------------------------

/** 快照段的形状断言：非空、每项只有 chunk_id + score、长度 ≤ 10 */
function expectSnapshot(value: unknown): Array<{ chunk_id: string; score: number }> {
  expect(Array.isArray(value)).toBe(true);
  const items = value as Array<Record<string, unknown>>;
  expect(items.length).toBeGreaterThan(0);
  expect(items.length).toBeLessThanOrEqual(10);
  for (const item of items) {
    expect(Object.keys(item).sort()).toEqual(['chunk_id', 'score']);
    expect(typeof item['chunk_id']).toBe('string');
    expect(typeof item['score']).toBe('number');
  }
  return items as Array<{ chunk_id: string; score: number }>;
}

describe('课 8 · Query trace 的排名快照（画图数据）', () => {
  it('dense.query 段带 top 快照（顺序 = dense 排名）', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.hybrid.search('向量 召回', 5, { collection: 'docs' }, trace);

    const stage = trace.toDict().stages.find((s) => s.stage === 'dense.query');
    const top = expectSnapshot(stage?.data?.['top']);
    // dense 的排序由 one-hot 向量定死：d1(1.0) 在 o1(0.994) 之前
    expect(top[0]?.chunk_id).toBe('d1');
  });

  it('sparse.score 段带 top 快照（顺序 = BM25 排名）', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.hybrid.search('bm25 关键词', 5, { collection: 'docs' }, trace);

    const stage = trace.toDict().stages.find((s) => s.stage === 'sparse.score');
    const top = expectSnapshot(stage?.data?.['top']);
    expect(top[0]?.chunk_id).toBe('d2');
  });

  it('fusion 段带 top 快照（顺序 = 融合后、过滤后的最终顺序）', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    const results = await h.hybrid.search('向量 召回', 5, { collection: 'docs' }, trace);

    const stage = trace.toDict().stages.find((s) => s.stage === 'fusion');
    const top = expectSnapshot(stage?.data?.['top']);
    expect(top.map((item) => item.chunk_id)).toEqual(results.map((result) => result.chunk_id));
  });

  it('快照不把正文抄进 trace（一行 trace 不能因为加了 top 就涨成几百 KB）', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.hybrid.search('向量 召回', 5, { collection: 'docs' }, trace);

    const json = JSON.stringify(trace.toDict());
    expect(json).not.toContain('擅长');
  });
});


