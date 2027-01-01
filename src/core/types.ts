/**
 * C1 · 核心数据模型（DEV_SPEC C1 / 行 2344-2367）
 *
 * 这是全项目最底层的一份契约：Ingestion（课 3）产出它们，Retrieval（课 4）、
 * Trace（课 5）、Evaluation（课 6）消费它们。所以这里只放「形状」和「形状校验」，
 * 不放任何业务逻辑（切分 / 编码 / 存储都在各自的层里）。
 *
 * 三个设计决定：
 *  1. **字段名沿用 spec 的 snake_case**（`start_offset` / `doc_hash` / `text_length`）。
 *     课 2 已经定过这个调子：同一个概念不出现两个名字。函数名仍用 camelCase。
 *  2. **zod schema 是单一来源**：逻辑里的 `Document` 就是 `z.infer<typeof DocumentSchema>`，
 *     不会出现「类型定义一套、校验规则另一套」的不一致（同 settings.ts 的做法）。
 *  3. **图片靠「占位符 + metadata 索引」两张皮配合**：
 *     - 文本里插 `[IMAGE: {id}]`，检索命中的 chunk 里能看见「这里有张图」；
 *     - metadata.images 记录图片**在原文里的位置**（text_offset / text_length）与落盘路径。
 *     为什么不把图片塞进 text：Dense/Sparse 编码只吃字符串，图片二进制进不去，
 *     而 Vision 描述（课 3 C7）恰恰要先把图找到才能生成。
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// 1. 图片占位符规范（spec C1：`[IMAGE: {id}]`）
//
// 为什么集中在这里：C3 写占位符、C4 按占位符把图片「分发」到 chunk、
// C7 按占位符找回图片生成描述、C9 分词要把它剔除 —— 四处共用一份正则，
// 任何一处改了格式其余三处自动跟上。
// ---------------------------------------------------------------------------

export const IMAGE_PLACEHOLDER_RE = /\[IMAGE: ([^\]\s]+)\]/g;

/** 生成占位符：`[IMAGE: a1b2_1_1]` */
export function imagePlaceholder(imageId: string): string {
  return `[IMAGE: ${imageId}]`;
}

/**
 * 按出现顺序取出文本里的所有图片 id。
 * 用 `matchAll` 而不是自己维护 `lastIndex`：matchAll 内部复制正则，
 * 不会污染共享的 `IMAGE_PLACEHOLDER_RE`（带 g 的正则被复用时的经典坑）。
 */
export function extractImageIds(text: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(IMAGE_PLACEHOLDER_RE)) {
    const id = match[1];
    if (id !== undefined) {
      ids.push(id);
    }
  }
  return ids;
}

/** 抹掉占位符、保留正文（Sparse 编码不想把 "IMAGE" 当词索引） */
export function stripImagePlaceholders(text: string): string {
  return text.replace(IMAGE_PLACEHOLDER_RE, ' ');
}

// ---------------------------------------------------------------------------
// 2. ImageRef / Document
// ---------------------------------------------------------------------------

export const ImageRefSchema = z.object({
  /** `{doc_hash[:12]}_{page}_{seq}` */
  id: z.string().min(1),
  /** 落盘路径（C13 ImageStorage 决定，相对仓库根：data/images/{collection}/{id}.png） */
  path: z.string().min(1),
  /** 页号，从 0 开始（非 PDF 来源可省） */
  page: z.number().int().nonnegative().optional(),
  /** 占位符在 Document.text 里的起始字符位置 */
  text_offset: z.number().int().nonnegative(),
  /** 占位符长度 = imagePlaceholder(id).length */
  text_length: z.number().int().positive(),
  /** 定位补充信息：PDF 里拿不到坐标，就给「第几页第几张」+ 像素尺寸 */
  position: z.record(z.string(), z.unknown()).optional(),
});
export type ImageRef = z.infer<typeof ImageRefSchema>;

/**
 * `source_path` 必填，其余可选，`catchall` 允许增量扩展
 * （spec：可扩展字段如 tags / language，不能被校验削掉）。
 */
export const DocumentMetadataSchema = z
  .object({
    source_path: z.string().min(1),
    doc_type: z.string().optional(),
    title: z.string().optional(),
    doc_hash: z.string().optional(),
    page_count: z.number().int().nonnegative().optional(),
    images: z.array(ImageRefSchema).optional(),
  })
  .catchall(z.unknown());
export type DocumentMetadata = z.infer<typeof DocumentMetadataSchema>;

export const DocumentSchema = z.object({
  /** = doc_hash 前缀（C4 拼 chunk id 用），确定性：同文件同 id */
  id: z.string().min(1),
  text: z.string(),
  metadata: DocumentMetadataSchema,
});
export type Document = z.infer<typeof DocumentSchema>;

// ---------------------------------------------------------------------------
// 3. Chunk / ChunkRecord
// ---------------------------------------------------------------------------

/**
 * 稀疏向量：词 → 词频 + 文档长度。
 * 为什么把 `doc_length` 一起带上：BM25 的长度归一化要它，而 Corpus 级的
 * df / avgdl 只有 C11 BM25Indexer 在 build 时才知道 → 编码期能给的只有这两个数。
 */
export const SparseVectorSchema = z.object({
  terms: z.record(z.string(), z.number()),
  doc_length: z.number().int().nonnegative(),
});
export type SparseVector = z.infer<typeof SparseVectorSchema>;

export const ChunkSchema = z
  .object({
    /** `{doc_id}_{index:04d}_{hash8}`（C4 生成，幂等 upsert 的主键） */
    id: z.string().min(1),
    text: z.string(),
    /** 继承 Document.metadata + chunk_index + images / image_refs + 增值字段 */
    metadata: z.record(z.string(), z.unknown()),
    /** 该 chunk 在「原文档 text」里的起止字符位置 */
    start_offset: z.number().int().nonnegative(),
    end_offset: z.number().int().nonnegative(),
    /** 父文档 id（溯源用；从 Document 切出来时填） */
    source_ref: z.string().min(1).optional(),
  })
  .superRefine((chunk, ctx) => {
    if (chunk.end_offset < chunk.start_offset) {
      ctx.addIssue({
        code: 'custom',
        path: ['end_offset'],
        message: `end_offset(${chunk.end_offset}) 不能小于 start_offset(${chunk.start_offset})`,
      });
    }
  });
export type Chunk = z.infer<typeof ChunkSchema>;

export const ChunkRecordSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  /** C8 DenseEncoder 的产出（维度 = embedding 模型维度） */
  dense_vector: z.array(z.number()).optional(),
  /** C9 SparseEncoder 的产出 */
  sparse_vector: SparseVectorSchema.optional(),
});
export type ChunkRecord = z.infer<typeof ChunkRecordSchema>;

// ---------------------------------------------------------------------------
// 4. RetrievalResult（课 4 D2：检索链路的**统一输出形状**）
//
// 为什么四条路（dense / sparse / fusion / rerank）必须共用一个形状：
//  上层（MCP 工具、CLI、评估）只想问「给我 top-k」，不该关心命中是向量库给的
//  还是倒排表给的。字段名沿用 spec D2 的四个：chunk_id / score / text / metadata。
// 为什么 metadata 是 `record(string, unknown)` 而不是扁平的标量：
//  vector store 那份已经**压平**了（C12：非标量变 `{key}_json`），但 D3 sparse 从
//  向量库 `getByIds` 拿回来的也是压平版 —— 所以这里统一收「原样带出」，不在这里还原。
// ---------------------------------------------------------------------------

export const RetrievalResultSchema = z.object({
  /** 命中的 chunk id（与向量库 / BM25 索引里的 id 一致，可用于反查原文） */
  chunk_id: z.string().min(1),
  /** 分数：各路自己的量纲（dense 是 cosine 相似度，sparse 是 BM25，fusion 是 RRF） */
  score: z.number(),
  /** chunk 正文（含 `[IMAGE: id]` 占位符与图片描述）—— 检索命中就是把它还给用户 */
  text: z.string(),
  /** 附加信息（source_path / title / collection / tags_json ...） */
  metadata: z.record(z.string(), z.unknown()),
});
export type RetrievalResult = z.infer<typeof RetrievalResultSchema>;

// ---------------------------------------------------------------------------
// 5. 校验入口（loader / chunker 产出后过一遍，别让错形状流到下游）
// ---------------------------------------------------------------------------

export function parseDocument(raw: unknown): Document {
  return DocumentSchema.parse(raw);
}

export function parseChunk(raw: unknown): Chunk {
  return ChunkSchema.parse(raw);
}

export function parseChunkRecord(raw: unknown): ChunkRecord {
  return ChunkRecordSchema.parse(raw);
}

/** 检索结果校验入口（D2 起每个检索器产出前过一遍） */
export function parseRetrievalResult(raw: unknown): RetrievalResult {
  return RetrievalResultSchema.parse(raw);
}
