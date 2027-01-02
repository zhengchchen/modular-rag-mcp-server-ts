/**
 * C11 · BM25Indexer（DEV_SPEC C11 / 行 2577-2591）
 *
 * SparseEncoder（C9）给的只有 `{terms: tf, doc_length}`，因为 df / N / avgdl
 * 必须**看完整语料**才算得出来。C11 就是把「整个集合的原料」变成可查询的倒排索引：
 *
 *   terms[term] = { idf, df, postings: [{chunk_id, tf, doc_length}] }
 *
 * 三条硬契约（本文件钉死）：
 *  1. **roundtrip**：build 落盘 → load 回来 → 同一语料得出同样的 idf / postings；
 *  2. **IDF 公式照 spec**：`ln((N - df + 0.5) / (df + 0.5))`。注意 `df > N/2` 时它是**负数**
 *     （小语料里几乎全负）—— 这是 spec 原式的已知现象，测试把确切数值钉住，
 *     课 4 D3 打分时若需要「恒正」再讨论换 Lucene 版（`ln(1 + ...)`）；
 *  3. **增量 upsert 是覆盖不是追加**：同一 chunk 重编码后 postings 不会重复、df 不会虚增。
 *
 * 全部落 tmpdir：不写仓库的 `data/db/bm25/`。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { DEFAULT_IMAGE_CAPTIONING, DEFAULT_INGESTION_PATHS } from '@/core/settings';
import { SparseEncoder, type SparseEncoding } from '@/ingestion/embedding/sparse_encoder';
import { BM25Indexer, createBm25Indexer } from '@/ingestion/storage/bm25_indexer';
import { LibsError } from '@/libs/errors';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-bm25-test-'));
  dirs.push(dir);
  return dir;
}

function indexer(bm25Dir = join(tempDir(), 'bm25')): BM25Indexer {
  return new BM25Indexer({ bm25Dir });
}

/** 手写一条稀疏编码（数值可控，不让分词器影响断言） */
function sparse(chunk_id: string, terms: Record<string, number>, doc_length: number): SparseEncoding {
  return { chunk_id, vector: { terms, doc_length } };
}

/**
 * 手算用的语料（3 篇）：
 *   c1: "alpha beta beta"  → doc_length 3
 *   c2: "beta gamma"       → doc_length 2
 *   c3: "alpha beta"       → doc_length 2
 * N=3, total_doc_length=7, avgdl=7/3
 *   alpha: df=2 → idf = ln((3-2+0.5)/(2+0.5)) = ln(1.5/2.5)
 *   beta : df=3 → idf = ln((3-3+0.5)/(3+0.5)) = ln(0.5/3.5)
 *   gamma: df=1 → idf = ln((3-1+0.5)/(1+0.5)) = ln(2.5/1.5)
 */
const CORPUS: readonly SparseEncoding[] = [
  sparse('c1', { alpha: 1, beta: 2 }, 3),
  sparse('c2', { beta: 1, gamma: 1 }, 2),
  sparse('c3', { alpha: 1, beta: 1 }, 2),
];

const IDF_ALPHA = Math.log(1.5 / 2.5);
const IDF_BETA = Math.log(0.5 / 3.5);
const IDF_GAMMA = Math.log(2.5 / 1.5);

const whitespace = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token !== '');

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('C11 · BM25Indexer roundtrip', () => {
  it('build 落盘 → load 回来：postings / df / idf / avgdl 全对', async () => {
    const index = indexer();
    await index.build('docs', CORPUS);

    const loaded = await index.load('docs');

    expect(loaded?.collection).toBe('docs');
    expect(loaded?.stats).toEqual({
      doc_count: 3,
      total_doc_length: 7,
      avg_doc_length: 7 / 3,
    });
    // postings 里带着 tf 与该 chunk 的 doc_length（BM25 打分要用，编码期算不出来）
    expect(loaded?.terms['alpha']?.postings).toEqual([
      { chunk_id: 'c1', tf: 1, doc_length: 3 },
      { chunk_id: 'c3', tf: 1, doc_length: 2 },
    ]);
    expect(loaded?.terms['beta']?.postings).toEqual([
      { chunk_id: 'c1', tf: 2, doc_length: 3 },
      { chunk_id: 'c2', tf: 1, doc_length: 2 },
      { chunk_id: 'c3', tf: 1, doc_length: 2 },
    ]);
  });

  it('IDF 公式照 spec：ln((N - df + 0.5) / (df + 0.5))，数值手算对得上', async () => {
    const index = indexer();
    await index.build('docs', CORPUS);

    const loaded = await index.load('docs');

    expect(loaded?.terms['alpha']?.df).toBe(2);
    expect(loaded?.terms['alpha']?.idf).toBeCloseTo(IDF_ALPHA, 12);
    expect(loaded?.terms['beta']?.df).toBe(3);
    expect(loaded?.terms['beta']?.idf).toBeCloseTo(IDF_BETA, 12);
    expect(loaded?.terms['gamma']?.df).toBe(1);
    expect(loaded?.terms['gamma']?.idf).toBeCloseTo(IDF_GAMMA, 12);
  });

  it('IDF 在 df > N/2 时是负数（spec 原式的已知现象，不是 bug）', async () => {
    const index = indexer();
    await index.build('docs', CORPUS);

    const loaded = await index.load('docs');

    expect(IDF_ALPHA).toBeLessThan(0); // df=2 > 3/2
    expect(IDF_BETA).toBeLessThan(0); // df=3
    expect(loaded?.terms['beta']?.idf).toBeLessThan(0);
    // 稀疏词反而为正：稀有词权重更高，方向是对的
    expect(loaded?.terms['gamma']?.idf).toBeGreaterThan(0);
  });

  it('build 返回统计摘要（不带 postings，日志 / CLI 直接打）', async () => {
    const stats = await indexer().build('docs', CORPUS);

    expect(stats).toEqual({
      collection: 'docs',
      doc_count: 3,
      term_count: 3,
      avg_doc_length: 7 / 3,
    });
  });

  it('同一语料 build 两次 → 索引内容完全一致（只差 updated_at）', async () => {
    const index = indexer();
    await index.build('docs', CORPUS);
    const first = await index.load('docs');
    await index.build('docs', CORPUS);
    const second = await index.load('docs');

    expect({ ...second, updated_at: '' }).toEqual({ ...first, updated_at: '' });
  });

  it('空语料 build → 合法空索引（doc_count 0、avgdl 0、terms 为空）', async () => {
    const index = indexer();
    const stats = await index.build('docs', []);

    expect(stats).toEqual({
      collection: 'docs',
      doc_count: 0,
      term_count: 0,
      avg_doc_length: 0,
    });
    expect((await index.load('docs'))?.terms).toEqual({});
  });

  it('同一个 chunk 里重复的 term 只占一条 posting（tf 记次数）', async () => {
    const index = indexer();
    await index.build('docs', [sparse('c1', { alpha: 5 }, 5)]);

    const postings = (await index.load('docs'))?.terms['alpha']?.postings;

    expect(postings).toHaveLength(1);
    expect(postings?.[0]?.tf).toBe(5);
  });
});

describe('C11 · 增量 upsert / 删除', () => {
  it('upsert 新 chunk → N / df / avgdl / idf 全部重算', async () => {
    const index = indexer();
    await index.build('docs', CORPUS.slice(0, 2)); // N=2, total=5
    await index.upsert('docs', [sparse('c3', { alpha: 1, beta: 1 }, 2)]);

    const loaded = await index.load('docs');

    expect(loaded?.stats.doc_count).toBe(3);
    expect(loaded?.stats.avg_doc_length).toBeCloseTo(7 / 3, 12);
    // N 从 2 变 3、alpha 的 df 从 1 变 2 → idf 必须重算，不能沿用旧值
    expect(loaded?.terms['alpha']?.df).toBe(2);
    expect(loaded?.terms['alpha']?.idf).toBeCloseTo(IDF_ALPHA, 12);
    expect(loaded?.terms['gamma']?.df).toBe(1);
  });

  it('upsert 同一个 chunk_id（内容变了）→ 覆盖旧 postings：不重复、df 不虚增', async () => {
    const index = indexer();
    await index.build('docs', CORPUS);

    // c2 原来含 gamma，改成只含 delta
    await index.upsert('docs', [sparse('c2', { beta: 1, delta: 1 }, 2)]);

    const loaded = await index.load('docs');

    expect(loaded?.stats.doc_count).toBe(3); // 没变成 4
    expect(loaded?.terms['gamma']).toBeUndefined(); // 只被 c2 命中 → 整个 term 消失
    expect(loaded?.terms['delta']?.postings).toEqual([
      { chunk_id: 'c2', tf: 1, doc_length: 2 },
    ]);
    expect(loaded?.terms['beta']?.df).toBe(3); // c1 / c2 / c3 各一条，不是 4
    expect(loaded?.terms['beta']?.postings.filter((p) => p.chunk_id === 'c2')).toHaveLength(1);
  });

  it('upsert 空数组 → 不动索引（没有文件也不会创建文件）', async () => {
    const index = indexer(join(tempDir(), 'bm25'));

    const stats = await index.upsert('nobody', []);

    expect(stats).toEqual({
      collection: 'nobody',
      doc_count: 0,
      term_count: 0,
      avg_doc_length: 0,
    });
    expect(await index.load('nobody')).toBeNull();
  });

  it('removeByChunkIds：被删 chunk 独占的 term 整个消失，其余重算', async () => {
    const index = indexer();
    await index.build('docs', CORPUS);

    const stats = await index.removeByChunkIds('docs', ['c2']);

    const loaded = await index.load('docs');

    expect(loaded?.terms['gamma']).toBeUndefined(); // 只有 c2 有 gamma
    expect(loaded?.terms['beta']?.df).toBe(2); // c1 / c3
    expect(stats.doc_count).toBe(2);
    expect(stats.avg_doc_length).toBeCloseTo(5 / 2, 12);
  });

  it('removeByChunkIds 传不存在的 id → 什么都不变', async () => {
    const index = indexer();
    await index.build('docs', CORPUS);
    const before = await index.load('docs');

    await index.removeByChunkIds('docs', ['不存在']);

    expect({ ...(await index.load('docs')), updated_at: '' }).toEqual({
      ...before,
      updated_at: '',
    });
  });
});

describe('C11 · 加载容错与落盘细节', () => {
  it('load 不存在的集合 → null（不是抛错：新集合第一次摄取很正常）', async () => {
    expect(await indexer().load('docs')).toBeNull();
  });

  it('load 到坏 JSON → LibsError（消息里带集合名，方便定位是哪个文件）', async () => {
    const dir = join(tempDir(), 'bm25');
    const index = new BM25Indexer({ bm25Dir: dir });
    await index.build('docs', CORPUS);
    writeFileSync(join(dir, 'docs.json'), '{ 这不是 JSON', 'utf8');

    await expect(index.load('docs')).rejects.toThrow(LibsError);
    await expect(index.load('docs')).rejects.toThrow(/docs/);
  });

  it('load 到结构不对的 JSON（缺 stats）→ LibsError（不让脏数据流进课 4 打分）', async () => {
    const dir = join(tempDir(), 'bm25');
    const index = new BM25Indexer({ bm25Dir: dir });
    await index.build('docs', CORPUS);
    writeFileSync(join(dir, 'docs.json'), JSON.stringify({ version: 1, terms: {} }), 'utf8');

    await expect(index.load('docs')).rejects.toThrow(LibsError);
  });

  it('非法 collection 名（路径穿越 / 带分隔符）→ LibsError', async () => {
    const index = indexer();

    await expect(index.build('../etc', CORPUS)).rejects.toThrow(LibsError);
    await expect(index.build('a/b', CORPUS)).rejects.toThrow(LibsError);
    await expect(index.load('..')).rejects.toThrow(LibsError);
  });

  it('bm25Dir 不存在时自动创建（含多层嵌套）', async () => {
    const dir = join(tempDir(), 'deep', 'nested', 'bm25');
    const index = new BM25Indexer({ bm25Dir: dir });

    await index.build('docs', CORPUS);

    expect(existsSync(join(dir, 'docs.json'))).toBe(true);
  });

  it('落盘文件是可读 JSON，且不留 .tmp 残留（原子写：tmp + rename）', async () => {
    const dir = join(tempDir(), 'bm25');
    const index = new BM25Indexer({ bm25Dir: dir });

    await index.build('docs', CORPUS);

    const raw = readFileSync(join(dir, 'docs.json'), 'utf8');
    expect(JSON.parse(raw).collection).toBe('docs');
    expect(existsSync(join(dir, 'docs.json.tmp'))).toBe(false);
  });

  it('词项叫 __proto__ / constructor 也能正常存取（不能踩原型链）', async () => {
    const index = indexer();
    const tricky = sparse('c1', {}, 3);
    // 用 fromEntries 造「自有属性 __proto__」的 terms（字面量会走原型 setter）
    const encoding: SparseEncoding = {
      chunk_id: tricky.chunk_id,
      vector: {
        terms: Object.fromEntries([
          ['__proto__', 1],
          ['constructor', 2],
        ]),
        doc_length: 3,
      },
    };
    await index.build('docs', [encoding]);

    const loaded = await index.load('docs');

    expect(loaded?.terms['constructor']?.df).toBe(1);
    expect(Object.keys(loaded?.terms ?? {})).toContain('__proto__');
    expect(loaded?.terms['__proto__']?.postings[0]?.tf).toBe(1);
  });

  it('与 SparseEncoder 串起来：真实分词产出的编码能建索引', async () => {
    const encoder = new SparseEncoder({ tokenize: whitespace });
    const encodings = encoder.encode([
      { id: 'c1', text: 'alpha beta beta', metadata: {}, start_offset: 0, end_offset: 15 },
      { id: 'c2', text: 'beta gamma', metadata: {}, start_offset: 0, end_offset: 10 },
    ]);

    const index = indexer();
    await index.build('docs', encodings);

    const loaded = await index.load('docs');

    expect(loaded?.terms['beta']?.df).toBe(2);
    expect(loaded?.terms['beta']?.postings[0]).toEqual({
      chunk_id: 'c1',
      tf: 2,
      doc_length: 3,
    });
  });

  it('createBm25Indexer 按 settings.ingestion.paths.bm25_dir 装配', async () => {
    const bm25Dir = join(tempDir(), 'bm25');
    const index = createBm25Indexer({
      chunk_size: 100,
      chunk_overlap: 10,
      splitter: 'recursive',
      batch_size: 100,
      chunk_refiner: { use_llm: false },
      metadata_enricher: { use_llm: false },
      image_captioning: DEFAULT_IMAGE_CAPTIONING,
      paths: { ...DEFAULT_INGESTION_PATHS, bm25_dir: bm25Dir },
    });

    await index.build('docs', CORPUS);

    expect(existsSync(join(bm25Dir, 'docs.json'))).toBe(true);
  });
});

describe('E5 · listChunkIds（枚举集合里的 chunk id —— E5 取文档片段靠它）', () => {
  it('跨 term 合并去重并排序', async () => {
    const index = indexer();
    await index.build('docs', CORPUS);

    expect(await index.listChunkIds('docs')).toEqual(['c1', 'c2', 'c3']);
  });

  it('增量 upsert 之后新 chunk 也在名单里（覆盖写不产生重复）', async () => {
    const index = indexer();
    await index.build('docs', CORPUS);
    await index.upsert('docs', [sparse('c4', { delta: 1 }, 1)]);

    expect(await index.listChunkIds('docs')).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('集合还没有索引 → 空数组（不是 null，也不抛错）', async () => {
    expect(await indexer().listChunkIds('nope')).toEqual([]);
  });

  it('非法集合名仍然挡（路径穿越防护不能因为新方法绕过）', async () => {
    await expect(indexer().listChunkIds('../evil')).rejects.toThrow(LibsError);
  });
});

describe('稀疏 fan-out · listCollections（有哪些集合的索引 —— 无 collection 时靠它逐个查）', () => {
  it('两个集合都有索引 → 都列出来（字典序）', async () => {
    const index = indexer();
    await index.build('docs', CORPUS);
    await index.build('other', [sparse('x1', { alpha: 1 }, 1)]);

    expect(await index.listCollections()).toEqual(['docs', 'other']);
  });

  it('目录还不存在（一次都没摄取过）→ []，不抛错', async () => {
    expect(await indexer().listCollections()).toEqual([]);
  });

  it('只认合法集合名的 *.json：`.tmp` 中间文件 / 非法名字 / 非 json 都不算', async () => {
    const bm25Dir = join(tempDir(), 'bm25');
    const index = new BM25Indexer({ bm25Dir });
    await index.build('docs', CORPUS);
    writeFileSync(join(bm25Dir, 'docs.json.tmp'), '{}', 'utf8');
    writeFileSync(join(bm25Dir, 'has space.json'), '{}', 'utf8');
    writeFileSync(join(bm25Dir, '_leading.json'), '{}', 'utf8');
    writeFileSync(join(bm25Dir, 'notes.txt'), 'x', 'utf8');

    expect(await index.listCollections()).toEqual(['docs']);
  });
});
