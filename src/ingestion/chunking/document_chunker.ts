/**
 * C4 · DocumentChunker（DEV_SPEC C4 / 行 2412-2443）
 *
 * 职责边界（spec 明确划的）：
 *  - `libs.splitter`：纯文本工具，`string → string[]`，只看字符，不懂业务对象；
 *  - `DocumentChunker`：业务适配器，`Document → Chunk[]`，负责「切完之后要变成什么」。
 *
 * 6 个增值职责：
 *  1. **Chunk ID**：`{doc_id}_{index:04d}_{sha256(text) 前 8 位}` —— 确定性（同输入同 id，
 *     才能做幂等 upsert）、唯一（同文档内 index 不同则 id 必不同）。
 *  2. **元数据继承**：Document.metadata 深拷贝进每个 chunk（改 chunk 不污染文档）。
 *  3. **chunk_index**：从 0 开始，排序 / 定位用。
 *  4. **source_ref**：指向父 Document.id，溯源。
 *  5. **图片按需分发**：只把「这个 chunk 真正引用的」ImageRef 放进 `chunk.metadata.images`
 *     （外加 `image_refs` id 列表）。**不能整体继承文档级 images**：否则每个 chunk 都声称
 *     自己带着全文档的图，C7 ImageCaptioner 就分不清「这张图在哪一段」了；
 *     也不能丢弃，否则 C7 拿不到落盘路径（path）。
 *  6. **类型转换**：产出必须能过 `parseChunk`（zod）—— 所以这里直接 parse 一遍再返回。
 *
 * 两个容易踩的细节（都有测试钉住）：
 *  - **offset 定位**：chunk 是原文片段，所以用 `indexOf` 往后找；但 `chunk_overlap > 0` 时
 *    下一块的开头落在上一块的尾巴里（cursor 之前），所以搜索窗口要按 `splitter.chunkOverlap`
 *    回退。找不到（splitter 做了改写 / 分词）时不抛错 —— 文本照旧返回，offset 退化成
 *    空区间 `[cursor, cursor]`，并 warn 一条（契约仍合法，不静默丢数据）。
 *  - **图片的 text_offset 仍是「文档级」坐标**：分发的是同一个 ImageRef 的拷贝，
 *    不重算偏移；要定位就把 doc.text 拿出来切。
 */
import { createHash } from 'node:crypto';

import type { Settings } from '@/core/settings';
import { extractImageIds, parseChunk, type Chunk, type Document, type ImageRef } from '@/core/types';
import type { BaseSplitter } from '@/libs/splitter/base_splitter';
import { createSplitter } from '@/libs/splitter/splitter_factory';
import { getLogger } from '@/observability/logger';

/** 切分相关的配置段（chunk_size / chunk_overlap / splitter 都住在 ingestion 段里） */
type ChunkingSettings = Settings['ingestion'];

/**
 * 依赖注入：chunker 只吃一个 `BaseSplitter`。
 * 为什么不是 `constructor(settings: Settings)`（spec 的 Python 写法）：
 * 与课 2 的工厂约定一致 —— 真实 splitter 的构造是 async（工厂要查表），
 * 而「选哪个 splitter」是工厂的活。生产入口是下面的 `createDocumentChunker(cfg)`，
 * 测试直接塞 FakeSplitter，不必拼一份完整 Settings。
 */
export interface DocumentChunkerOptions {
  splitter: BaseSplitter;
}

export class DocumentChunker {
  private readonly splitter: BaseSplitter;
  private readonly logger = getLogger();

  constructor(options: DocumentChunkerOptions) {
    this.splitter = options.splitter;
  }

  /**
   * 完整流程：切分 → 逐块造 Chunk（id / metadata / offset / source_ref）→ zod 校验。
   * 空文档（或 splitter 返回 []）→ `[]`。
   */
  async splitDocument(document: Document): Promise<Chunk[]> {
    const pieces = await this.splitter.splitText(document.text);
    if (pieces.length === 0) {
      return [];
    }

    const chunks: Chunk[] = [];
    let cursor = 0;

    for (const [index, piece] of pieces.entries()) {
      const located = this.locate(document.text, piece, cursor);
      if (located === null) {
        this.logger.warn('chunk 片段在原文里找不到，offset 退化为空区间', {
          doc_id: document.id,
          chunk_index: index,
        });
      }

      const startOffset = located ?? cursor;
      const endOffset = located === null ? cursor : located + piece.length;

      chunks.push(
        parseChunk({
          id: this.generateChunkId(document.id, index, piece),
          text: piece,
          metadata: this.inheritMetadata(document, index, piece),
          start_offset: startOffset,
          end_offset: endOffset,
          source_ref: document.id,
        }),
      );

      cursor = endOffset;
    }

    return chunks;
  }

  /** `{doc_id}_{index:04d}_{hash8}`：hash8 = sha256(text) 前 8 位十六进制 */
  generateChunkId(docId: string, index: number, text: string): string {
    const hash8 = createHash('sha256').update(text).digest('hex').slice(0, 8);
    return `${docId}_${String(index).padStart(4, '0')}_${hash8}`;
  }

  /**
   * 元数据继承 + 图片按需分发。
   * `chunkText` 是必需的入参：不发散就不发图（要扫 `[IMAGE: id]` 才知道这块带了哪张图）。
   */
  inheritMetadata(
    document: Document,
    chunkIndex: number,
    chunkText: string,
  ): Record<string, unknown> {
    // 深拷贝：metadata 是 JSON 形状（loader 产出），structuredClone 够用；
    // 不深拷贝的话 chunk 之间、chunk 与 document 之间会共享同一个对象引用。
    const inherited = structuredClone(document.metadata) as Record<string, unknown>;
    // ⚠️ 文档级 images 先摘掉，后面只按占位符补回本块真正引用的子集
    delete inherited['images'];
    delete inherited['image_refs'];

    const metadata: Record<string, unknown> = { ...inherited, chunk_index: chunkIndex };

    const ids = extractImageIds(chunkText);
    if (ids.length === 0) {
      return metadata; // 无占位符：images / image_refs 都不存在（不是空数组）
    }

    const docImages = document.metadata.images ?? [];
    const byId = new Map<string, ImageRef>(docImages.map((image) => [image.id, image]));
    const imageRefs: string[] = [];
    const images: ImageRef[] = [];

    for (const id of ids) {
      if (imageRefs.includes(id)) {
        continue; // 同一张图在块里出现多次 → 只记一次
      }
      const ref = byId.get(id);
      if (ref === undefined) {
        this.logger.warn('chunk 的图片占位符没有对应的 ImageRef，已忽略', {
          image_id: id,
          chunk_index: chunkIndex,
        });
        continue;
      }
      imageRefs.push(id);
      images.push(structuredClone(ref));
    }

    metadata['images'] = images;
    metadata['image_refs'] = imageRefs;
    return metadata;
  }

  /**
   * 在原文里定位片段起点。
   * 回退窗口 = `splitter.chunkOverlap`（overlap 让下一块从上一块的尾巴开始）。
   * 找不到返回 null（调用方降级）。
   */
  private locate(text: string, piece: string, cursor: number): number | null {
    const from = Math.max(0, cursor - this.splitter.chunkOverlap);
    const afterCursor = text.indexOf(piece, from);
    if (afterCursor !== -1) {
      return afterCursor;
    }
    // 兜底：片段出现在 cursor 之前（非重叠型 splitter 的乱序 / 重复文本）→ 全文档再找一次
    const anywhere = text.indexOf(piece);
    return anywhere === -1 ? null : anywhere;
  }
}

/**
 * 生产入口：按 `settings.ingestion`（chunk_size / chunk_overlap / splitter）造 chunker。
 * 配置了未实现的策略（如 semantic）→ `createSplitter` 抛 UnsupportedProviderError。
 */
export async function createDocumentChunker(cfg: ChunkingSettings): Promise<DocumentChunker> {
  const splitter = await createSplitter(cfg);
  return new DocumentChunker({ splitter });
}
