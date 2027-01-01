/**
 * C8 · DenseEncoder（DEV_SPEC C8 / 行 2542-2548）
 *
 * 职责很小：**chunk 文本 → 向量，并把 chunk_id 贴回结果上**。
 * 为什么不让 pipeline 直接调 Embedding：这一层挡三类事故（都很难查）：
 *  1. **条数不等**：返回 2 条向量配 3 个 chunk → 后面按 index 对齐时全串位；
 *  2. **维度漂移**：库里已有 1024 维，这次来 768 维（课 2 实测 LanceDB 会**静默补 null**）；
 *  3. **噪声进向量**：`[IMAGE: 3f2a1b_a1_0]` 这类占位符被当语义内容，稀释真正的文本。
 *
 * 送进 embedding 前的文本清洗（`embeddingTextOf`）：
 *   剔除占位符 → 折叠空白 → trim；**全空时用 chunk.id 兜底**
 *   （embedding API 普遍不接受空串，而且空串向量会把一堆无关内容聚成一团）。
 *
 * 说明：`encode` 是**批量**签名（一次调用一批），分批由 C10 BatchProcessor 做 ——
 * 编码器不关心 batch_size，只管「这一批我全算对」。
 */
import { stripImagePlaceholders, type Chunk } from '@/core/types';
import type { BaseEmbedding } from '@/libs/embedding/base_embedding';
import { LibsError } from '@/libs/errors';

/** 一条稠密编码结果：chunk 身份 + 向量（顺序与输入一一对应） */
export interface DenseEncoding {
  readonly chunk_id: string;
  readonly vector: number[];
}

export interface DenseEncoderOptions {
  readonly embedding: BaseEmbedding;
}

export class DenseEncoder {
  readonly embedding: BaseEmbedding;

  constructor(options: DenseEncoderOptions) {
    this.embedding = options.embedding;
  }

  /** 当前用的 provider（日志 / trace 用） */
  get provider(): string {
    return this.embedding.provider;
  }

  /**
   * 批量编码：`chunks` → 等长、同序的 `DenseEncoding[]`。
   * @throws LibsError 条数不符 / 向量为空 / 维度与声明不符（都是「宁可停也别错位」的错误）
   */
  async encode(chunks: readonly Chunk[]): Promise<DenseEncoding[]> {
    if (chunks.length === 0) {
      return []; // 空输入短路：不打无意义请求（与 BaseEmbedding 的契约一致）
    }

    const vectors = await this.embedding.embed(chunks.map(embeddingTextOf));

    if (vectors.length !== chunks.length) {
      throw new LibsError(
        `DenseEncoder：embedding 返回 ${vectors.length} 条向量，但输入是 ${chunks.length} 个 chunk；` +
          '条数必须一致，否则向量与 chunk 会错位',
      );
    }

    const declared = this.embedding.dimensions;
    const expected = vectors[0]?.length ?? 0;
    for (const [index, vector] of vectors.entries()) {
      if (vector.length === 0) {
        throw new LibsError(`DenseEncoder：第 ${index} 条向量为空（chunk_id=${chunks[index]?.id ?? '?'}）`);
      }
      if (declared !== undefined && vector.length !== declared) {
        throw new LibsError(
          `DenseEncoder：向量维度不一致 —— embedding 声明 ${declared} 维，` +
            `第 ${index} 条实际 ${vector.length} 维（chunk_id=${chunks[index]?.id ?? '?'}）`,
        );
      }
      if (vector.length !== expected) {
        throw new LibsError(
          `DenseEncoder：同批向量维度不一致 —— 第 0 条 ${expected} 维，第 ${index} 条 ${vector.length} 维`,
        );
      }
    }

    return chunks.map((chunk, index) => ({ chunk_id: chunk.id, vector: vectors[index] ?? [] }));
  }
}

/**
 * 这个 chunk 该拿什么文本去向量化。
 * 剔除占位符 + 折叠空白；全空时用 chunk.id（确定性、非空、彼此可区分）。
 */
export function embeddingTextOf(chunk: Chunk): string {
  const cleaned = stripImagePlaceholders(chunk.text).replace(/\s+/g, ' ').trim();
  return cleaned === '' ? chunk.id : cleaned;
}
