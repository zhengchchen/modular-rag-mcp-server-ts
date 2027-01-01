/**
 * 课 4 · D2 DenseRetriever（query → embedding → VectorStore.query → RetrievalResult）
 *
 * 这一层薄得只有三步，但**三步各有一次「不花钱 / 不重复 / 不串味」的机会**：
 *  1. 空查询不调 embedding（一次请求就是钱）；
 *  2. 一次检索**只 embed 一次**（别在循环里调，或者 embed 完又 embed）；
 *  3. 输出统一成 `RetrievalResult`（D3 sparse、D4 fusion、D6 rerank 都吃这个形状，
 *     上层不必知道命中来自向量库还是倒排表）。
 *
 * 分工（别越界）：embedding 怎么算 → libs/embedding（课 2）；向量怎么查 → libs/vector_store（课 2）；
 * 本层只负责**编排 + 形状转换 + trace 留痕**。filters 不在这里：本仓库的 VectorStore
 * 没有 metadata 过滤能力（课 2 契约 4），按集合/字段过滤统一在 D5 后置做。
 */
import { describe, expect, it } from 'vitest';

import { DenseRetriever } from '@/core/query_engine/dense_retriever';
import { TraceContext } from '@/core/trace/trace_context';
import { LibsError } from '@/libs/errors';

import { FakeEmbedding } from '../fixtures/embedding';
import { InMemoryVectorStore } from '../fixtures/vector_store';

interface Harness {
  retriever: DenseRetriever;
  embedding: FakeEmbedding;
  store: InMemoryVectorStore;
}

/** 造一个 3 条语料的库（向量 = FakeEmbedding 的确定性向量），并清掉建库时的 embed 记录 */
async function harness(collection = 'docs'): Promise<Harness> {
  const embedding = new FakeEmbedding({ dimensions: 4 });
  const store = new InMemoryVectorStore('knowledge_hub');
  const corpus: Array<[string, string]> = [
    ['c1', '向量召回擅长语义相似'],
    ['c2', 'BM25 擅长精确关键词匹配'],
    ['c3', 'RRF 融合两路排名'],
  ];

  await store.upsert(
    await Promise.all(
      corpus.map(async ([id, text]) => ({
        id,
        text,
        vector: await embedding.embedOne(text),
        metadata: { collection },
      })),
    ),
  );
  embedding.calls.length = 0;

  return { retriever: new DenseRetriever({ embedding, vectorStore: store }), embedding, store };
}

describe('课 4 · D2 DenseRetriever', () => {
  it('一次检索只 embed 一次，且入参就是原问句', async () => {
    const h = await harness();

    await h.retriever.retrieve('怎么做混合检索', 3);

    expect(h.embedding.calls).toEqual([['怎么做混合检索']]);
  });

  it('返回 RetrievalResult 形状（chunk_id / score / text / metadata）且按 score 降序', async () => {
    const h = await harness();

    const results = await h.retriever.retrieve('RRF 融合两路排名', 3);

    expect(results.length).toBe(3);
    for (const result of results) {
      expect(typeof result.chunk_id).toBe('string');
      expect(typeof result.score).toBe('number');
      expect(typeof result.text).toBe('string');
      expect(result.metadata['collection']).toBe('docs'); // metadata 原样带出
    }
    const scores = results.map((result) => result.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it('问句就是某条语料原文时，那条必须排第一（cosine=1）', async () => {
    const h = await harness();

    const [top] = await h.retriever.retrieve('BM25 擅长精确关键词匹配', 3);

    expect(top?.chunk_id).toBe('c2');
    expect(top?.score).toBeCloseTo(1, 5);
  });

  it('topK 生效：要 1 条就只回 1 条', async () => {
    const h = await harness();

    const results = await h.retriever.retrieve('融合', 1);

    expect(results.length).toBe(1);
  });

  it('空查询 / 纯空白 → []，且一次 embedding 都不调（省一次请求）', async () => {
    const h = await harness();

    expect(await h.retriever.retrieve('', 3)).toEqual([]);
    expect(await h.retriever.retrieve('   \n ', 3)).toEqual([]);
    expect(h.embedding.calls).toEqual([]);
  });

  it('空库 → []（不报错，上层据此判断「还没 ingest」）', async () => {
    const embedding = new FakeEmbedding({ dimensions: 4 });
    const retriever = new DenseRetriever({ embedding, vectorStore: new InMemoryVectorStore() });

    expect(await retriever.retrieve('任意问题', 3)).toEqual([]);
  });

  it('topK 必须是正整数（0 / 负数 / 小数都在构造调用期就炸，不静默兜底）', async () => {
    const h = await harness();

    await expect(h.retriever.retrieve('问题', 0)).rejects.toThrow(LibsError);
    await expect(h.retriever.retrieve('问题', -2)).rejects.toThrow(LibsError);
    await expect(h.retriever.retrieve('问题', 1.5)).rejects.toThrow(LibsError);
  });

  it('传了 TraceContext 就留两段：dense.embed + dense.query（课 5 的瀑布图要）', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.retriever.retrieve('融合', 2, trace);

    const stages = trace.toDict().stages.map((stage) => stage.stage);
    expect(stages).toContain('dense.embed');
    expect(stages).toContain('dense.query');
  });

  it('向量库抛错时原样冒出去（不在这里吞掉：降级是 D5 HybridSearch 的策略）', async () => {
    const embedding = new FakeEmbedding({ dimensions: 4 });
    class BrokenStore extends InMemoryVectorStore {
      override async query(): Promise<never> {
        throw new LibsError('向量库炸了');
      }
    }
    const retriever = new DenseRetriever({ embedding, vectorStore: new BrokenStore() });

    await expect(retriever.retrieve('问题', 2)).rejects.toThrow(/向量库炸了/);
  });
});
