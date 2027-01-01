/**
 * 课 4 · D3 · BM25 打分纯函数（DEV_SPEC D3，行 2698-2720）
 *
 * 为什么单独一个文件、且**只收数字**（不收 Chunk / 不收 Bm25Index）：
 *  1. 打分是整条检索链路里唯一「算错了不会报错、只会静默排错序」的地方 —— 把它做成
 *     无副作用的纯函数，才能用手算的确切数值把公式钉死（`bm25-scorer.test.ts`）。
 *  2. 不依赖任何 IO 类型 → 换个索引实现（比如将来 BM25 换成别的实现）打分逻辑原样复用。
 *
 * ## 一个已决定的取舍：**Lucene 恒正版 IDF**（AGENTS.md ADR）
 *
 *   idf = ln(1 + (N − df + 0.5) / (df + 0.5))
 *
 * C11 索引里存的是 spec 原式 `ln((N − df + 0.5) / (df + 0.5))`，它在 `df > N/2` 时是**负数** ——
 * 小语料里几乎所有高频词都会负分，意味着「含这个词的 chunk 反而被扣分」，排序会反常。
 * Lucene 版恒正，语义也更对：**词越稀有 → 分越高**，但不会为负。
 *
 * 为什么不直接改索引里的 `idf` 字段：索引格式是课 3 的契约（有测试钉住确切数值），
 * 而「怎么用这些数」才属于打分。改打分零成本、零数据迁移；代价是索引里那个 `idf`
 * 从此**弃用**（打分只用 `df` 与语料的 `doc_count`）。
 *
 * ## 公式（Okapi BM25，完全展开）
 *
 *   score = idf * (tf * (k1 + 1)) / (tf + k1 * (1 − b + b * dl / avgdl))
 *
 * 前端类比：中间那一项是**饱和曲线**（类似 `Math.min`，但平滑）——
 * 词出现 1 次到 2 次收益明显，100 次到 101 次几乎没有。没有饱和，
 * 「关键词堆砌的 chunk」会把真正相关的挤下去。`b` 管长度：长 chunk 天然占便宜，
 * `b=0.75` 让长度按 75% 参与惩罚。
 */

/** 词频饱和系数（经典 Okapi 取值 1.2~2.0） */
export const DEFAULT_BM25_K1 = 1.2;
/** 长度归一化强度：0 = 不归一，1 = 完全归一 */
export const DEFAULT_BM25_B = 0.75;

/**
 * IDF（Lucene 恒正版）。
 * @param docCount 语料里的 chunk 总数（N）
 * @param df 含该词的 chunk 数
 */
export function bm25Idf(docCount: number, df: number): number {
  if (docCount <= 0 || df <= 0) {
    return 0; // 空语料 / 未出现的词：0 分，且不做 0/0
  }
  return Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
}

export interface Bm25ScoreInput {
  /** 该词在这个 chunk 里出现几次 */
  readonly tf: number;
  /** 这个 chunk 的 token 数（dl） */
  readonly docLength: number;
  /** 含该词的 chunk 数（df） */
  readonly df: number;
  /** 语料里的 chunk 总数（N） */
  readonly docCount: number;
  /** 语料平均 chunk 长度（avgdl） */
  readonly avgDocLength: number;
  /** 默认 `DEFAULT_BM25_K1` */
  readonly k1?: number;
  /** 默认 `DEFAULT_BM25_B` */
  readonly b?: number;
}

/**
 * 单个 (词, chunk) 的 BM25 分数。
 * 退化输入（tf=0 / df=0 / 空语料 / avgdl=0）一律返回 0，绝不出 NaN ——
 * `NaN` 混进排序里会让整份结果顺序随机，是最难查的「偶发」bug。
 */
export function bm25Score(input: Bm25ScoreInput): number {
  const { tf, docLength, df, docCount, avgDocLength } = input;
  const k1 = input.k1 ?? DEFAULT_BM25_K1;
  const b = input.b ?? DEFAULT_BM25_B;

  if (tf <= 0 || df <= 0 || docCount <= 0 || avgDocLength <= 0) {
    return 0;
  }

  const idf = bm25Idf(docCount, df);
  const lengthNorm = 1 - b + (b * docLength) / avgDocLength;

  return (idf * (tf * (k1 + 1))) / (tf + k1 * lengthNorm);
}
