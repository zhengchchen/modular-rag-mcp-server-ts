/**
 * 课 4 · D3 SparseRetriever（关键词 → BM25 索引打分 → getByIds 补正文 → RetrievalResult）
 *
 * 它是「稀疏那一路」，与 D2 DenseRetriever 对称：
 *   dense：问句 → 向量 → 向量库查相似度
 *   sparse：关键词 → 倒排表算 BM25 → 按 chunk_id 回向量库取正文
 *
 * 为什么 sparse 也要回向量库（`getByIds`）：
 *  倒排表里只有 `{idf, df, postings:[{chunk_id, tf, doc_length}]}`（C11 的落盘格式）——
 *  它**故意不存正文**（存了就是两份、改一处忘一处）。所以命中后要按 id 取 text/metadata，
 *  而仓库里唯一「按 id 存取正文」的地方就是向量库（课 2 契约 5：缺的 id 跳过不报错，正是为这里准备的）。
 *
 * 打分口径（已决定，见 AGENTS.md ADR + bm25-scorer.test.ts）：**Lucene 恒正 IDF**，
 * `k1=1.2` / `b=0.75` 由构造器注入（生产来自 `settings.retrieval.k1/b`）。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { bm25Idf } from '@/core/query_engine/bm25_scorer';
import { SparseRetriever, mergeRankedLists } from '@/core/query_engine/sparse_retriever';
import { TraceContext } from '@/core/trace/trace_context';
import type { Chunk } from '@/core/types';
import { SparseEncoder } from '@/ingestion/embedding/sparse_encoder';
import { BM25Indexer } from '@/ingestion/storage/bm25_indexer';
import { LibsError } from '@/libs/errors';

import { InMemoryVectorStore } from '../fixtures/vector_store';

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 三条语料，每条 5 个词（按空格切，doc_length 全是 5 → avgdl=5，便于手算） */
const CORPUS: Array<[string, string]> = [
  ['c1', '向量 召回 擅长 语义 相似'],
  ['c2', 'bm25 擅长 关键词 精确 匹配'],
  ['c3', 'rrf 融合 两路 排名 算法'],
];

interface Harness {
  retriever: SparseRetriever;
  store: InMemoryVectorStore;
  bm25Dir: string;
}

async function harness(options: { skipIndex?: boolean; k1?: number; b?: number } = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'rag-sparse-test-'));
  dirs.push(dir);
  const bm25Dir = join(dir, 'bm25');
  const indexer = new BM25Indexer({ bm25Dir });
  const store = new InMemoryVectorStore('knowledge_hub');

  if (options.skipIndex !== true) {
    // 注入「按空格切」的分词器：断言与 ICU 的切分结果解耦（同 C9 的做法）
    const encoder = new SparseEncoder({
      tokenize: (text) => text.split(/\s+/).filter((token) => token !== ''),
    });
    const chunks: Chunk[] = CORPUS.map(([id, text]) => ({
      id,
      text,
      metadata: {},
      start_offset: 0,
      end_offset: text.length,
    }));
    await indexer.build('docs', encoder.encode(chunks));

    await store.upsert(
      CORPUS.map(([id, text]) => ({
        id,
        text,
        vector: [1, 0, 0, 0],
        metadata: { collection: 'docs' },
      })),
    );
  }

  return {
    retriever: new SparseRetriever({
      bm25Indexer: indexer,
      vectorStore: store,
      ...(options.k1 === undefined ? {} : { k1: options.k1 }),
      ...(options.b === undefined ? {} : { b: options.b }),
    }),
    store,
    bm25Dir,
  };
}

describe('课 4 · D3 SparseRetriever', () => {
  it('单个关键词命中 → RetrievalResult 带 text / metadata（正文来自向量库 getByIds）', async () => {
    const h = await harness();

    const results = await h.retriever.retrieve('docs', ['bm25'], 3);

    expect(results.length).toBe(1);
    expect(results[0]?.chunk_id).toBe('c2');
    expect(results[0]?.text).toBe('bm25 擅长 关键词 精确 匹配');
    expect(results[0]?.metadata['collection']).toBe('docs');
  });

  it('分数与手算一致：df=1、N=3、dl=avgdl=5、tf=1 → 恰好等于 idf', async () => {
    const h = await harness();

    const [top] = await h.retriever.retrieve('docs', ['bm25'], 1);

    // idf = ln(1 + (3 - 1 + 0.5) / (1 + 0.5)) = ln(2.6667) ≈ 0.98083
    expect(top?.score).toBeCloseTo(bm25Idf(3, 1), 8);
  });

  it('多个关键词分数累加（同一个 chunk 命中越多词分越高）', async () => {
    const h = await harness();

    const results = await h.retriever.retrieve('docs', ['bm25', '关键词'], 3);

    expect(results[0]?.chunk_id).toBe('c2');
    expect(results[0]?.score).toBeCloseTo(bm25Idf(3, 1) + bm25Idf(3, 1), 8);
  });

  it('**恒正 IDF**：df > N/2 的高频词照样正分（spec 原式此时为负 → 排序会反常）', async () => {
    const h = await harness();

    // '擅长' 出现在 c1、c2 → df=2，N=3 → 2 > 1.5
    const results = await h.retriever.retrieve('docs', ['擅长'], 3);

    expect(results.length).toBe(2);
    for (const result of results) {
      expect(result.score).toBeGreaterThan(0);
      expect(result.score).toBeCloseTo(bm25Idf(3, 2), 8);
    }
  });

  it('同分时按 chunk_id 升序（确定性：同样的输入永远同样的顺序）', async () => {
    const h = await harness();

    const results = await h.retriever.retrieve('docs', ['擅长'], 3);

    expect(results.map((result) => result.chunk_id)).toEqual(['c1', 'c2']);
  });

  it('topK 生效（要 1 条不给 2 条）', async () => {
    const h = await harness();

    const results = await h.retriever.retrieve('docs', ['擅长'], 1);

    expect(results.length).toBe(1);
  });

  it('关键词全部未命中 → []（不报错）', async () => {
    const h = await harness();

    expect(await h.retriever.retrieve('docs', ['不存在的词'], 3)).toEqual([]);
  });

  it('关键词为空 → []（上层 query_processor 返回空关键词时的自然行为）', async () => {
    const h = await harness();

    expect(await h.retriever.retrieve('docs', [], 3)).toEqual([]);
  });

  it('索引不存在（这个集合还没 ingest）→ []，不抛错', async () => {
    const h = await harness({ skipIndex: true });

    expect(await h.retriever.retrieve('docs', ['bm25'], 3)).toEqual([]);
  });

  it('向量库里缺了这个 chunk_id → 返回空，而不是伪造一条 text 为空的命中', async () => {
    const h = await harness();
    await h.store.deleteByIds(['c2']); // 倒排表里还留着 c2 的 posting

    expect(await h.retriever.retrieve('docs', ['bm25'], 3)).toEqual([]);
  });

  it('传了 trace 会留稀疏那一路的打点（课 5 的耗时瀑布图用）', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.retriever.retrieve('docs', ['bm25'], 2, trace);

    const stages = trace.toDict().stages.map((stage) => stage.stage);
    expect(stages.some((stage) => stage.startsWith('sparse'))).toBe(true);
  });

  it('k1 / b 真的生效（同样的词频与长度，换超参分数不同）', async () => {
    // 单独的语料：x1 里「词」出现 3 次（短），x2 里出现 1 次（长）→ 长度归一与饱和都会咬人
    const dir = mkdtempSync(join(tmpdir(), 'rag-sparse-k1-'));
    dirs.push(dir);
    const indexer = new BM25Indexer({ bm25Dir: join(dir, 'bm25') });
    const encoder = new SparseEncoder({ tokenize: (text) => text.split(/\s+/).filter(Boolean) });
    const corpus: Array<[string, string]> = [
      ['x1', '词 词 词 别的'],
      ['x2', '词 别的 别的 别的 别的 别的 别的 别的 别的 别的'],
    ];
    const chunks: Chunk[] = corpus.map(([id, text]) => ({
      id,
      text,
      metadata: {},
      start_offset: 0,
      end_offset: text.length,
    }));
    await indexer.build('tune', encoder.encode(chunks));
    const store = new InMemoryVectorStore();
    await store.upsert(corpus.map(([id, text]) => ({ id, text, vector: [1, 0, 0, 0] })));

    const defaulted = new SparseRetriever({ bm25Indexer: indexer, vectorStore: store });
    const noLengthNorm = new SparseRetriever({ bm25Indexer: indexer, vectorStore: store, b: 0 });

    const a = await defaulted.retrieve('tune', ['词'], 2);
    const b = await noLengthNorm.retrieve('tune', ['词'], 2);

    expect(a[0]?.score).not.toBeCloseTo(b[0]?.score ?? Number.NaN, 10);
  });
});

/**
 * 修复「Sparse 永远空」：查询不带 collection 时（MCP 的 `query_knowledge_hub` 里它是可选的），
 * 旧行为是**跳过稀疏路** → 页面上 Dense 有 10 条、Sparse 0 条。
 * 新行为：枚举 `bm25_dir` 里所有集合各查一遍，再**按名次**合并（跨集合 BM25 分数量纲不可比）。
 */
describe('修复 · retrieveAll（无集合名 → 跨集合稀疏召回 + 名次合并）', () => {
  const OTHER: Array<[string, string]> = [['o1', 'bm25 另一 个 集合 内容']];

  /** docs（c1/c2/c3）+ other（o1）；`dup` 再收一份 c2，用来验「同名次分叠加」 */
  async function multiHarness(options: { skipIndex?: boolean; dup?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'rag-sparse-all-'));
    dirs.push(dir);
    const indexer = new BM25Indexer({ bm25Dir: join(dir, 'bm25') });
    const store = new InMemoryVectorStore('knowledge_hub');
    const encoder = new SparseEncoder({
      tokenize: (text) => text.split(/\s+/).filter((token) => token !== ''),
    });
    const chunksOf = (rows: Array<[string, string]>): Chunk[] =>
      rows.map(([id, text]) => ({
        id,
        text,
        metadata: {},
        start_offset: 0,
        end_offset: text.length,
      }));

    if (options.skipIndex !== true) {
      await indexer.build('docs', encoder.encode(chunksOf(CORPUS)));
      await indexer.build('other', encoder.encode(chunksOf(OTHER)));
      if (options.dup === true) {
        await indexer.build('dup', encoder.encode(chunksOf([['c2', 'bm25 擅长 关键词 精确 匹配']])));
      }
    }
    await store.upsert(
      [...CORPUS, ...OTHER].map(([id, text]) => ({
        id,
        text,
        vector: [1, 0, 0, 0],
        metadata: { collection: 'docs' },
      })),
    );

    return {
      retriever: new SparseRetriever({ bm25Indexer: indexer, vectorStore: store }),
      store,
    };
  }

  it('两个集合都命中 → 合并成一份（正文由向量库按 id 取回）', async () => {
    const h = await multiHarness();

    const results = await h.retriever.retrieveAll(['bm25'], 5);

    // 每个集合内的第 1 名 → 名次分相同 → 同分按 chunk_id 升序（确定性）
    expect(results.map((result) => result.chunk_id)).toEqual(['c2', 'o1']);
    expect(results[0]?.text).toBe('bm25 擅长 关键词 精确 匹配');
    expect(results[1]?.text).toBe('bm25 另一 个 集合 内容');
  });

  it('合并后的分是**名次分** 1/(k+1)（不是 BM25 分 —— 跨集合量纲不可比）', async () => {
    const h = await multiHarness();

    const results = await h.retriever.retrieveAll(['bm25'], 5);

    for (const result of results) {
      expect(result.score).toBeCloseTo(1 / (60 + 1), 12);
    }
  });

  it('同一个 chunk 在两个集合里都命中 → 名次分叠加（2/(k+1)）', async () => {
    const h = await multiHarness({ dup: true });

    const results = await h.retriever.retrieveAll(['bm25'], 5);

    expect(results.map((result) => result.chunk_id)).toEqual(['c2', 'o1']);
    expect(results[0]?.score).toBeCloseTo(2 / (60 + 1), 12);
    expect(results[1]?.score).toBeCloseTo(1 / (60 + 1), 12);
  });

  it('topK 是「合并后」的条数上限', async () => {
    const h = await multiHarness();

    const results = await h.retriever.retrieveAll(['bm25'], 1);

    expect(results.map((result) => result.chunk_id)).toEqual(['c2']);
  });

  it('关键词为空 → []（一次盘都不读）', async () => {
    const h = await multiHarness();

    expect(await h.retriever.retrieveAll([], 3)).toEqual([]);
  });

  it('一个索引都没有（还没 ingest）→ []，不抛错', async () => {
    const h = await multiHarness({ skipIndex: true });

    expect(await h.retriever.retrieveAll(['bm25'], 3)).toEqual([]);
  });

  it('trace 记下「查了哪些集合」与「合并口径」（页面/排障要看得出这不是 BM25 分）', async () => {
    const h = await multiHarness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.retriever.retrieveAll(['bm25'], 5, trace);

    const stages = trace.toDict().stages;
    const load = stages.find((stage) => stage.stage === 'sparse.load');
    expect(load?.data?.['collections']).toEqual(['docs', 'other']);

    const score = stages.find((stage) => stage.stage === 'sparse.score');
    expect(score?.data?.['merged_by']).toBe('rrf-rank');
    expect(score?.data?.['hit_collections']).toEqual(['docs', 'other']);
    expect(Array.isArray(score?.data?.['top'])).toBe(true);
  });

  it('mergeRankedLists：k 必须是正整数（配错要早炸，别静默算错分）', () => {
    expect(() => mergeRankedLists([], 0)).toThrow(LibsError);
    expect(() => mergeRankedLists([], 1.5)).toThrow(LibsError);
  });
});

/**
 * 课 8 补丁 · `sparse.skip`：把「这一路为什么空」写成 trace 里的**事实**。
 *
 * 没有它，页面只有一句「这一路没有召回（或没有排名快照）」—— 分不清「没索引」「没关键词」
 * 「关键词没命中」，于是「不限集合时稀疏路永远 0」这个真 bug 在页面上躺了很久。
 */
describe('补丁 · sparse.skip（空因可见）', () => {
  /** 取 trace 里 sparse.skip 段的 data.reason */
  function skipReason(trace: TraceContext): unknown {
    return trace.toDict().stages.find((stage) => stage.stage === 'sparse.skip')?.data?.['reason'];
  }

  it('关键词为空 → reason=no_keywords', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.retriever.retrieve('docs', [], 3, trace);

    expect(skipReason(trace)).toBe('no_keywords');
  });

  it('集合没有索引 → reason=no_index（并带上 collection）', async () => {
    const h = await harness({ skipIndex: true });
    const trace = new TraceContext({ traceType: 'query' });

    await h.retriever.retrieve('docs', ['bm25'], 3, trace);

    const stage = trace.toDict().stages.find((item) => item.stage === 'sparse.skip');
    expect(stage?.data?.['reason']).toBe('no_index');
    expect(stage?.data?.['collection']).toBe('docs');
  });

  it('关键词没命中 → reason=no_match', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.retriever.retrieve('docs', ['不存在的词'], 3, trace);

    expect(skipReason(trace)).toBe('no_match');
  });

  it('倒排表命中但向量库已删掉 → reason=no_store_record', async () => {
    const h = await harness();
    await h.store.deleteByIds(['c2']);
    const trace = new TraceContext({ traceType: 'query' });

    await h.retriever.retrieve('docs', ['bm25'], 3, trace);

    expect(skipReason(trace)).toBe('no_store_record');
  });

  it('跨集合路径同样记：一个索引都没有 → reason=no_index', async () => {
    const h = await harness({ skipIndex: true });
    const trace = new TraceContext({ traceType: 'query' });

    await h.retriever.retrieveAll(['bm25'], 3, trace);

    expect(skipReason(trace)).toBe('no_index');
  });

  it('有命中时**不写** sparse.skip（空因段只在真空时出现）', async () => {
    const h = await harness();
    const trace = new TraceContext({ traceType: 'query' });

    await h.retriever.retrieve('docs', ['bm25'], 3, trace);

    expect(trace.toDict().stages.some((stage) => stage.stage === 'sparse.skip')).toBe(false);
  });
});
