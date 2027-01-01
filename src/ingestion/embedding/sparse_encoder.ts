/**
 * C9 · SparseEncoder（DEV_SPEC C9 / 行 2550-2556）
 *
 * 它产出的是 **BM25 的原料**，不是分数：
 *   - `terms[term]` = **词频 tf**（原始出现次数，**不做任何归一化** ——
 *     BM25 的长度归一化是打分时用 `doc_length / avgdl` 做的，提前归一化就把公式弄坏了）；
 *   - `doc_length` = token 总数（BM25 的 |d|）。
 *
 * 为什么 df / IDF / avgdl 不在这里算：它们要**看完整语料**才知道
 *（`N` 是语料里的文档数，`df` 是「有多少文档含这个词」）。
 * 编码期一次只看得到一块 chunk，硬算只能得到错的数 → 那是 C11 BM25Indexer 的活。
 *
 * 分词器可注入：单测用「按空格切」把 tf 断言钉死（不让 ICU 的切分结果影响数值断言），
 * 生产用 `core/tokenizer`（与 C6 高频词、课 4 查询端同一份口径）。
 *
 * 空文本的明确行为：`{ terms: {}, doc_length: 0 }` —— 不抛错。
 * （这样的 chunk 能进向量库、能出现在检索结果里，只是在 BM25 侧永远得 0 分。）
 */
import { tokenize } from '@/core/tokenizer';
import type { Chunk, SparseVector } from '@/core/types';

/** 一条稀疏编码结果：chunk 身份 + {terms, doc_length} */
export interface SparseEncoding {
  readonly chunk_id: string;
  readonly vector: SparseVector;
}

export interface SparseEncoderOptions {
  /** 分词器（默认 core/tokenizer）；返回的词项会被当成「已经规范化好的」 */
  readonly tokenize?: (text: string) => string[];
}

export class SparseEncoder {
  private readonly tokenizer: (text: string) => string[];

  constructor(options: SparseEncoderOptions = {}) {
    const injected = options.tokenize;
    this.tokenizer = injected ?? ((text: string) => tokenize(text));
  }

  /** 批量编码：`chunks` → 等长、同序的 `SparseEncoding[]`（纯计算，无 IO） */
  encode(chunks: readonly Chunk[]): SparseEncoding[] {
    return chunks.map((chunk) => ({
      chunk_id: chunk.id,
      vector: sparseVectorOf(chunk.text, this.tokenizer),
    }));
  }
}

/** `terms` 用 Map 计数再转对象：避免 `__proto__` / `constructor` 这种词踩原型链 */
function sparseVectorOf(text: string, tokenizer: (text: string) => string[]): SparseVector {
  const tokens = tokenizer(text);
  const counts = new Map<string, number>();

  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }

  return {
    // Map 保插入顺序 → terms 的键顺序 = 首次出现顺序（落盘 JSON 可 diff）
    terms: Object.fromEntries(counts),
    doc_length: tokens.length,
  };
}
