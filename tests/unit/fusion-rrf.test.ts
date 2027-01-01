/**
 * 课 4 · D4 RRF 融合（DEV_SPEC D4 / 行 2722-2728）
 *
 * RRF（Reciprocal Rank Fusion）**只吃排名，不吃原始分数**：
 *   score(d) = Σ_lists 1 / (k + rank_i(d))        rank 从 1 开始数
 *
 * 为什么不能直接加权求和原始分数：dense 的 cosine ∈ [0,1]，BM25 只要求 > 0 没有上界
 * （分数随语料规模 / 查询词个数长大），两者**量纲不可比**：cosine 0.90 与 0.89 的差距，
 * 和 BM25 12.1 与 3.4 的差距，含义完全不同 —— 谁「权重大」就等于谁在拍脑袋。
 * RRF 把两路压成同一把尺子：**只看排第几**。实现里一个数字都不用除，只有 1/(k+rank)。
 *
 * 为什么 k=60：RRF 原论文的经验值。k 越大，头部几名的差距被压得越平（更保守）；
 * 为什么可配置：它是 `settings.retrieval.rrf_k`（切片 4.2 已落进配置）。
 *
 * 两处「确定性」约定（课 6 评估要可复现）：
 *  1. 同分按 `chunk_id` 升序（与 D3 SparseRetriever 同一个比较写法，不用 localeCompare）；
 *  2. 同一路里重复出现的 chunk_id **只按最好名次计一次**（重复项不追加分数）。
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_RRF_K, rrfFuse } from '@/core/query_engine/fusion';
import type { RetrievalResult } from '@/core/types';
import { LibsError } from '@/libs/errors';

/** 造一条检索结果：分数故意给成「随机值」，因为 RRF 根本不看它 */
function hit(chunk_id: string, score: number, text = `${chunk_id} 正文`): RetrievalResult {
  return { chunk_id, score, text, metadata: { collection: 'docs' } };
}

const ids = (results: readonly RetrievalResult[]): string[] => results.map((item) => item.chunk_id);

describe('课 4 · D4 RRF 融合', () => {
  it('单路输入：分数就是 1/(k+rank)，且顺序保持', () => {
    const fused = rrfFuse([[hit('a', 0.9), hit('b', 0.5), hit('c', 0.1)]]);

    expect(ids(fused)).toEqual(['a', 'b', 'c']);
    expect(fused[0]?.score).toBeCloseTo(1 / (DEFAULT_RRF_K + 1), 12);
    expect(fused[1]?.score).toBeCloseTo(1 / (DEFAULT_RRF_K + 2), 12);
    expect(fused[2]?.score).toBeCloseTo(1 / (DEFAULT_RRF_K + 3), 12);
  });

  it('k 可配置：k=1 时 rank1 = 1/2、rank2 = 1/3', () => {
    const fused = rrfFuse([[hit('a', 1), hit('b', 1)], [hit('b', 1)]], { k: 1 });

    // b 在两路都出现：dense rank2 → 1/3，sparse rank1 → 1/2
    expect(ids(fused)).toEqual(['b', 'a']);
    expect(fused[0]?.score).toBeCloseTo(1 / 2 + 1 / 3, 12);
    expect(fused[1]?.score).toBeCloseTo(1 / 2, 12);
  });

  it('两路都命中：分数是两路贡献相加（不是取最大、不是平均）', () => {
    const fused = rrfFuse([
      [hit('a', 0.9), hit('b', 0.8)], // a rank1、b rank2
      [hit('b', 9.1), hit('c', 3.2)], // b rank1、c rank2
    ]);

    expect(ids(fused)[0]).toBe('b'); // 1/61 + 1/62 最高
    expect(fused[0]?.score).toBeCloseTo(1 / 62 + 1 / 61, 12);
    expect(fused[1]?.score).toBeCloseTo(1 / 61, 12); // a 只在一路
    expect(fused[2]?.score).toBeCloseTo(1 / 62, 12); // c 只在一路
  });

  it('只在一路出现：只累加那一路，且排在双路命中之后', () => {
    const fused = rrfFuse([
      [hit('only_dense', 0.99), hit('both', 0.5)],
      [hit('both', 5)],
    ]);

    expect(ids(fused)).toEqual(['both', 'only_dense']);
  });

  it('同分时按 chunk_id 升序（两路互换了名次 → 分数相同）', () => {
    const fused = rrfFuse([
      [hit('b', 1), hit('a', 1)],
      [hit('a', 1), hit('b', 1)],
    ]);

    // a 与 b 都是 1/61 + 1/62 → 分数相同 → 靠 chunk_id 决定先后
    expect(fused[0]?.score).toBeCloseTo(fused[1]?.score ?? Number.NaN, 12);
    expect(ids(fused)).toEqual(['a', 'b']);
  });

  it('原始分数完全不参与计算：改分数不改顺序', () => {
    const small = rrfFuse([[hit('a', 0.1), hit('b', 0.09)], [hit('b', 0.2), hit('a', 0.19)]]);
    const huge = rrfFuse([[hit('a', 1e9), hit('b', 1)], [hit('b', 1e9), hit('a', 1)]]);

    expect(ids(small)).toEqual(ids(huge));
    expect(small.map((item) => item.score)).toEqual(huge.map((item) => item.score));
  });

  it('同一路里重复出现：只按最好名次计一次，但名次本身照常累进', () => {
    // dense: a 在第 1、2 位重复，b 在第 3 位 → b 的名次仍然是 3
    const fused = rrfFuse([[hit('a', 1), hit('a', 1), hit('b', 1)]]);

    expect(fused[0]?.score).toBeCloseTo(1 / (DEFAULT_RRF_K + 1), 12); // 不是 1/61 + 1/62
    expect(fused.find((item) => item.chunk_id === 'b')?.score).toBeCloseTo(
      1 / (DEFAULT_RRF_K + 3),
      12,
    );
  });

  it('text / metadata 取「先出现的那一路」（dense 优先于 sparse）', () => {
    const fused = rrfFuse([
      [hit('a', 0.9, 'dense 的正文')],
      [{ ...hit('a', 5, 'sparse 的正文'), metadata: { collection: 'other' } }],
    ]);

    expect(fused).toHaveLength(1);
    expect(fused[0]?.text).toBe('dense 的正文');
    expect(fused[0]?.metadata).toEqual({ collection: 'docs' });
  });

  it('不截断：条数 = 两路并集（top_k 是 D5 的事）', () => {
    const fused = rrfFuse([[hit('a', 1), hit('b', 1)], [hit('c', 1), hit('d', 1)]]);

    expect(fused).toHaveLength(4);
  });

  it('空输入一律返回空数组（没有路 / 每条路都空）', () => {
    expect(rrfFuse([])).toEqual([]);
    expect(rrfFuse([[], []])).toEqual([]);
  });

  it('k 非法（0 / 负数 / 小数）→ LibsError', () => {
    expect(() => rrfFuse([[hit('a', 1)]], { k: 0 })).toThrow(LibsError);
    expect(() => rrfFuse([[hit('a', 1)]], { k: -5 })).toThrow(LibsError);
    expect(() => rrfFuse([[hit('a', 1)]], { k: 1.5 })).toThrow(LibsError);
  });

  it('输出是合法 RetrievalResult（chunk_id / score / text / metadata 四件齐）', () => {
    const fused = rrfFuse([[hit('a', 0.9)]]);

    expect(Object.keys(fused[0] ?? {}).sort()).toEqual(['chunk_id', 'metadata', 'score', 'text']);
  });
});
