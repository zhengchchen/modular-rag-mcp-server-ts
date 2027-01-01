/**
 * C9 · SparseEncoder（DEV_SPEC C9 / 行 2550-2556）
 *
 * 它算的是 **BM25 需要的原料**，不是最终分数：
 *   - `terms[term]` = **词频 tf**（出现次数，**不归一化** —— BM25 的长度归一化是
 *     用 `doc_length / avgdl` 在打分时做的，提前归一化就把公式弄坏了）；
 *   - `doc_length` = 该 chunk 的 token 总数（BM25 的 |d|）。
 * 至于 df / N / avgdl / IDF，**只有看完整语料才知道** → 那是 C11 BM25Indexer 的活。
 *
 * 分词口径复用 `core/tokenizer`（与 C6 高频词、课 4 的 BM25 查询同一份），
 * 并且这里允许注入分词器 —— 单测用「按空格切」把 tf 断言钉死，不让 ICU 的分词结果
 * 影响数值断言。
 */
import { describe, expect, it } from 'vitest';

import { tokenize } from '@/core/tokenizer';
import { SparseEncoder } from '@/ingestion/embedding/sparse_encoder';

import { makeChunks } from '../fixtures/chunk';

/** 单测用：按空格切 + 小写（把「怎么切」和「怎么统计」两件事解耦） */
const whitespace = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token !== '');

function encoder(): SparseEncoder {
  return new SparseEncoder({ tokenize: whitespace });
}

describe('C9 · SparseEncoder（词频统计）', () => {
  it('tf = 该词出现次数；sum(tf) === doc_length', () => {
    const [encoding] = encoder().encode(makeChunks(['a b a c a']));

    expect(encoding?.vector.terms).toEqual({ a: 3, b: 1, c: 1 });
    expect(encoding?.vector.doc_length).toBe(5);
  });

  it('terms 的键顺序按首次出现（稳定 → 落盘 JSON 可 diff）', () => {
    const [encoding] = encoder().encode(makeChunks(['beta alpha beta']));

    expect(Object.keys(encoding?.vector.terms ?? {})).toEqual(['beta', 'alpha']);
  });

  it('chunk_id 与输入一一对应、顺序不变', () => {
    const chunks = makeChunks(['a b', 'c d e', 'f']);

    const encodings = encoder().encode(chunks);

    expect(encodings.map((item) => item.chunk_id)).toEqual(chunks.map((chunk) => chunk.id));
  });

  it('空输入 → []', () => {
    expect(encoder().encode([])).toEqual([]);
  });

  it('空文本 → { terms: {}, doc_length: 0 }（明确行为，不抛错）', () => {
    const [encoding] = encoder().encode(makeChunks(['']));

    expect(encoding?.vector).toEqual({ terms: {}, doc_length: 0 });
  });

  it('空白串 → 空统计；纯标点走默认分词器同样为空（标点不是词）', () => {
    const [blank] = encoder().encode(makeChunks(['   \n\t ']));
    expect(blank?.vector).toEqual({ terms: {}, doc_length: 0 });

    // 注意：注入的分词器（按空格切）不认标点，所以这条必须用**默认**分词器验
    const [punct] = new SparseEncoder().encode(makeChunks(['!!! ??? ——']));
    expect(punct?.vector).toEqual({ terms: {}, doc_length: 0 });
  });

  it('默认分词器：中文正常成词，`[IMAGE: id]` 与纯数字不进词表', () => {
    const [encoding] = new SparseEncoder().encode(
      makeChunks(['知识库检索[IMAGE: 3f2a1b_a1_0]系统 MCP 2026']),
    );
    const terms = Object.keys(encoding?.vector.terms ?? {});

    expect(terms.length).toBeGreaterThan(0);
    expect(terms).not.toContain('image');
    expect(terms).not.toContain('2026');
    expect(terms.some((term) => term.includes('3f2a1b'))).toBe(false);
    expect(terms).toContain('mcp');
  });

  it('doc_length 与 core/tokenizer 的口径一致（同一份规则，不是两套）', () => {
    const text = '向量数据库检索 MCP Server 支持混合检索';
    const [encoding] = new SparseEncoder().encode(makeChunks([text]));

    expect(encoding?.vector.doc_length).toBe(tokenize(text).length);
  });

  it('大小写归并到同一个词（MCP / mcp 必须统计到一起）', () => {
    const [encoding] = new SparseEncoder().encode(makeChunks(['MCP mcp Mcp']));

    expect(encoding?.vector.terms).toEqual({ mcp: 3 });
  });

  it('确定性：同一文本编码两次结果完全相同', () => {
    const chunks = makeChunks(['知识库检索 与 向量检索']);

    expect(new SparseEncoder().encode(chunks)).toEqual(new SparseEncoder().encode(chunks));
  });

  it('不改动入参 chunk', () => {
    const chunks = makeChunks(['a b']);
    const snapshot = JSON.stringify(chunks);

    encoder().encode(chunks);

    expect(JSON.stringify(chunks)).toBe(snapshot);
  });

  it('产出的形状就是 C11 BM25Indexer 能直接吃的（chunk_id + terms + doc_length）', () => {
    const [encoding] = encoder().encode(makeChunks(['a a b']));

    expect(encoding).toEqual({
      chunk_id: expect.any(String),
      vector: { terms: { a: 2, b: 1 }, doc_length: 3 },
    });
  });
});
