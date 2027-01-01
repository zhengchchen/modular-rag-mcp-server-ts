/**
 * Chunk 工厂（测试夹具）
 *
 * C5 / C6 / C7 都是「吃 Chunk[] 吐 Chunk[]」的变换，测试里要反复造输入。
 * 这里只造**最小合法**的 Chunk（能过 zod 的 parseChunk），id / offset 按 index 推，
 * 想覆盖就传 options —— 不要在每个测试里手写 5 个字段。
 */
import { parseChunk, type Chunk } from '@/core/types';

export interface MakeChunkOptions {
  readonly id?: string;
  /** 附着在默认 metadata 之上的额外字段（同名覆盖） */
  readonly metadata?: Record<string, unknown>;
  readonly chunkIndex?: number;
  readonly sourceRef?: string;
}

export function makeChunk(text: string, options: MakeChunkOptions = {}): Chunk {
  const chunkIndex = options.chunkIndex ?? 0;
  return parseChunk({
    id: options.id ?? `doc1234_${String(chunkIndex).padStart(4, '0')}_aaaaaaaa`,
    text,
    metadata: {
      source_path: 'docs/sample.md',
      doc_type: 'markdown',
      title: 'sample',
      chunk_index: chunkIndex,
      ...options.metadata,
    },
    start_offset: 0,
    end_offset: text.length,
    source_ref: options.sourceRef ?? 'doc1234',
  });
}

/** 一批 chunk：第 i 块的 chunk_index / id 后缀都按 i，方便断言「顺序与 id 没乱」 */
export function makeChunks(texts: readonly string[]): Chunk[] {
  return texts.map((text, index) =>
    makeChunk(text, {
      chunkIndex: index,
      id: `doc1234_${String(index).padStart(4, '0')}_${String(index).repeat(8)}`,
    }),
  );
}
