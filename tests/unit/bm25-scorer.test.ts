/**
 * 课 4 · D3 BM25 打分（纯函数）
 *
 * **一个已决定的取舍（AGENTS.md ADR）**：打分用 **Lucene 恒正版 IDF**
 *   `idf = ln(1 + (N − df + 0.5) / (df + 0.5))`
 * 而不是 C11 索引里存的 spec 原式 `ln((N − df + 0.5) / (df + 0.5))`（`df > N/2` 时为负 →
 * 小语料里几乎全负，排序会反常）。
 * 为什么不改索引：索引格式是课 3 的契约（有测试钉住确切数值），而**打分**才是
 * 「怎么用这些数」的地方 —— 改打分零成本，改索引要动课 3 的测试与已有数据。
 * 代价：索引里那个 `idf` 字段从此**弃用**（打分只用 `df` 与语料的 `doc_count`）。
 *
 * 打分公式（Okapi BM25，完全展开，没有任何「魔法」）：
 *   score = idf * (tf * (k1 + 1)) / (tf + k1 * (1 − b + b * dl / avgdl))
 *   其中 tf = 词在该 chunk 出现次数，dl = chunk 长度，avgdl = 平均长度，
 *   k1 = 词频饱和（默认 1.2），b = 长度归一化强度（默认 0.75）。
 *
 * 前端的类比：`tf * (k1+1) / (tf + k1*(...))` 就是**一个饱和曲线** —— 像
 * `Math.min(tf, cap)` 但平滑：出现 1 次到 2 次收益明显，100 次到 101 次几乎没收益。
 * 为什么必须饱和：否则「某个词出现 50 次」的 chunk 会把所有真正相关的都压下去（关键词堆砌）。
 */
import { describe, expect, it } from 'vitest';

import { bm25Idf, bm25Score } from '@/core/query_engine/bm25_scorer';

describe('课 4 · D3 bm25Idf（Lucene 恒正版）', () => {
  it('高频词（df > N/2）时 IDF 仍然为正 —— 这就是换 Lucene 版的唯一理由', () => {
    // N=4, df=3 → 原式 ln((4-3+0.5)/(3+0.5)) = ln(0.4286) = -0.847（负！）
    expect(bm25Idf(4, 3)).toBeGreaterThan(0);
    expect(bm25Idf(4, 3)).toBeCloseTo(Math.log(1 + 1.5 / 3.5), 10); // ≈ 0.35667
  });

  it('df = N（每个 chunk 都有这个词）→ 正但不为零（原式会是很大的负数）', () => {
    expect(bm25Idf(4, 4)).toBeCloseTo(Math.log(1 + 0.5 / 4.5), 10); // ≈ 0.10536
  });

  it('词越稀有 → IDF 越大（区分度就来自这里）', () => {
    const rare = bm25Idf(100, 1);
    const common = bm25Idf(100, 90);
    expect(rare).toBeGreaterThan(common);
    expect(common).toBeGreaterThan(0);
  });

  it('空语料（N=0）→ 0，不产生 NaN / Infinity', () => {
    expect(bm25Idf(0, 0)).toBe(0);
  });
});

describe('课 4 · D3 bm25Score（tf 饱和 + 长度归一）', () => {
  /** 基准：N=4、df=3、tf=1、dl=avgdl=10、k1=1.2、b=0.75 → 分数恰好等于 idf */
  const base = {
    tf: 1,
    docLength: 10,
    df: 3,
    docCount: 4,
    avgDocLength: 10,
    k1: 1.2,
    b: 0.75,
  } as const;

  it('tf=1 且长度恰好等于平均长度时，分数 = idf（饱和曲线此时系数为 1）', () => {
    expect(bm25Score(base)).toBeCloseTo(bm25Idf(4, 3), 10);
  });

  it('tf 翻倍不会让分数翻倍（饱和：这是 BM25 与「词频线性打分」的本质差别）', () => {
    const once = bm25Score(base);
    const twice = bm25Score({ ...base, tf: 2 });

    expect(twice).toBeGreaterThan(once);
    expect(twice).toBeLessThan(once * 2);
    // 手算：(2 * 2.2) / (2 + 1.2) = 1.375 倍
    expect(twice / once).toBeCloseTo(1.375, 10);
  });

  it('同样 tf，长 chunk 分数更低（长度归一化生效）', () => {
    const short = bm25Score(base);
    const long = bm25Score({ ...base, docLength: 20 });

    expect(long).toBeLessThan(short);
    // 手算：短 = idf * 2.2/2.2，长 = idf * 2.2/(1 + 1.2*(0.25 + 0.75*2)) = idf * 2.2/3.1
    expect(long / short).toBeCloseTo(2.2 / 3.1, 10);
  });

  it('b = 0 时长度完全不参与（长、短 chunk 同分）', () => {
    const short = bm25Score({ ...base, b: 0 });
    const long = bm25Score({ ...base, docLength: 100, b: 0 });

    expect(long).toBeCloseTo(short, 12);
  });

  it('k1 越大，tf 的增益衰减得越慢（k1=2 时 tf=2 的相对收益高于 k1=1.2）', () => {
    const small = bm25Score({ ...base, tf: 2, k1: 1.2 }) / bm25Score({ ...base, k1: 1.2 });
    const large = bm25Score({ ...base, tf: 2, k1: 2 }) / bm25Score({ ...base, k1: 2 });

    expect(large).toBeGreaterThan(small);
  });

  it('df = 0 / tf = 0 → 0 分（未出现过的词不该得分，也不该是 NaN）', () => {
    expect(bm25Score({ ...base, df: 0 })).toBe(0);
    expect(bm25Score({ ...base, tf: 0 })).toBe(0);
  });

  it('avgDocLength = 0（空语料）→ 0，不做除零', () => {
    const score = bm25Score({ ...base, avgDocLength: 0 });

    expect(Number.isFinite(score)).toBe(true);
    expect(score).toBe(0);
  });
});
