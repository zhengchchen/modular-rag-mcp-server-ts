/**
 * C5 · BaseTransform 抽象基类（DEV_SPEC C5 / 行 2460）
 *
 * Transform = 对 `Chunk[]` 的「原地增强」：去噪（C5）、补元数据（C6）、
 * 图片描述（C7）都是同一形状 —— 吃一批 chunk，吐**同样数量、同样顺序**的一批 chunk。
 * 所以有三条共享契约放在基类里（各实现不用重复写）：
 *
 *  1. **数量 / 顺序不变**：transform 不改 chunk 的 id / offset / chunk_index。
 *     为什么：id 是幂等 upsert 的主键，offset 是回原文的坐标；变换改文本可以，
 *     改身份不行 —— 否则重跑一次摄取就会多出一套记录。
 *  2. **不改调用方的对象**：一律 `copyChunk()` 之后在副本上改（structuredClone + zod 校验）。
 *  3. **单块失败不影响其他块**：`transformEach()` 这个模板方法把 try/catch 包好，
 *     失败的块保留原文 + warn 一条 + trace 记 `{name}.fallback`。
 *     这条是 spec 的硬要求（C5 验收最后一条），也是「摄取不能因为一条脏数据整批失败」的体现。
 */
import type { TraceContext } from '@/core/trace/trace_context';
import { parseChunk, type Chunk } from '@/core/types';
import { getLogger, type Logger } from '@/observability/logger';

export abstract class BaseTransform {
  /** 变换名：'chunk_refiner' | 'metadata_enricher' | 'image_captioner'（trace 里的阶段前缀） */
  abstract readonly name: string;

  protected readonly logger: Logger = getLogger();

  /** 变换入口：输入输出 chunk 数量与顺序必须一致 */
  abstract transform(chunks: readonly Chunk[], trace: TraceContext): Promise<Chunk[]>;

  /** 空输入短路（统一在这里判断，免得每个实现各写一遍） */
  protected isEmpty(chunks: readonly Chunk[]): boolean {
    return chunks.length === 0;
  }

  /**
   * 复制一个 chunk 再改。
   * 两步都必要：structuredClone 避免与入参共享引用（metadata 里的数组/对象是引用类型），
   * parseChunk 保证「改完之后形状仍然合法」—— zod 是唯一事实来源，别让脏数据流到下游。
   */
  copyChunk(chunk: Chunk): Chunk {
    return parseChunk(structuredClone(chunk));
  }

  /**
   * 模板方法：逐块处理 + 单块异常隔离。
   * 子类只写「怎么改这一块」，失败保原文 / 记日志 / 记 trace 都由这里统一负责。
   */
  protected async transformEach(
    chunks: readonly Chunk[],
    trace: TraceContext,
    handle: (chunk: Chunk) => Promise<Chunk> | Chunk,
  ): Promise<Chunk[]> {
    const results: Chunk[] = [];
    let failed = 0;

    for (const chunk of chunks) {
      try {
        results.push(await handle(chunk));
      } catch (error) {
        failed += 1;
        this.logger.warn(`${this.name} 处理单个 chunk 失败，保留原文`, {
          chunk_id: chunk.id,
          error: error instanceof Error ? error.message : String(error),
        });
        results.push(this.copyChunk(chunk));
      }
    }

    if (failed > 0) {
      trace.recordStage(`${this.name}.fallback`, { data: { failed_chunks: failed } });
    }
    return results;
  }
}
