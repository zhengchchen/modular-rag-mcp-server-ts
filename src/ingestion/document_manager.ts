/**
 * 课 8 · G2 DocumentManager（DEV_SPEC 3.1.1 L288~296 / G2 L2959~2978）
 *
 * Dashboard 的「数据浏览器」与「文档删除」共用的**跨存储门面**：
 *   listDocuments / getDocumentDetail / getCollectionStats 只读，
 *   deleteDocument 要协调 4 个存储：向量库 + BM25 + 图片索引 + 摄取历史。
 *
 * 三个刻意的取舍（都写进 ADR）：
 *  1. **不动 `BaseVectorStore` 契约**（同课 5 E5）：chunk 名册用 `BM25Indexer.listChunkIds`
 *     + `doc_id` 前缀（chunk id 契约 = `{doc_id}_{index:04d}_{hash8}`）→ 再 `deleteByIds`。
 *     代价：**没进 BM25 的 chunk 删不掉**（正文没有可索引词 → 没有 posting）。
 *  2. **删除不抛、返回部分成功**：4 个存储不是事务。半失败时页面上必须能说清
 *     「删了哪些 / 哪儿没删掉」—— 直接抛的话用户只看到 500，不知道要不要重试。
 *  3. **「没有可删的」与「该删却找不到」是两件事**：
 *     - 历史记录也没有、chunk 也没有 → `complete: true`（幂等的第二次删除）；
 *     - 历史还在、但 BM25 名册里一个 chunk id 都找不到 → `complete: false` + error
 *       （这是数据不一致，不能假装删成功）。
 */
import { assertCollectionName } from '@/ingestion/storage/collection_name';
import type { BM25Indexer } from '@/ingestion/storage/bm25_indexer';
import type { ImageIndexRow, SQLiteImageStorage } from '@/ingestion/storage/image_storage';
import type { IngestionHistoryRecord, SQLiteIntegrityChecker } from '@/libs/loader/file_integrity';
import type { BaseVectorStore } from '@/libs/vector_store/base_vector_store';
import { getLogger, type Logger } from '@/observability/logger';

/** 依赖用「结构化子集」声明：测试可以只实现用到的那几个方法 */
export interface DocumentManagerDeps {
  readonly integrity: Pick<
    SQLiteIntegrityChecker,
    'listDocuments' | 'listHistoryByDocId' | 'removeRecord' | 'listCollectionStats'
  >;
  readonly bm25Indexer: Pick<BM25Indexer, 'listChunkIds' | 'removeByChunkIds'>;
  readonly imageStorage: Pick<SQLiteImageStorage, 'listByCollection' | 'deleteByDocHash'>;
  readonly vectorStore: Pick<BaseVectorStore, 'getByIds' | 'deleteByIds'>;
  readonly logger?: Logger;
}

/** 文档列表项（`doc_id` = `file_hash` 前 16 位，与 chunk id 前缀、E5 的入参同一套键） */
export interface DocumentInfo {
  readonly doc_id: string;
  readonly file_hash: string;
  readonly file_path: string;
  readonly collection: string;
  readonly status: string;
  readonly chunk_count: number;
  readonly updated_at: string;
}

export interface DocumentChunk {
  readonly chunk_id: string;
  readonly text: string;
  readonly metadata: Record<string, unknown>;
}

export interface DocumentDetail {
  readonly info: DocumentInfo;
  readonly chunks: readonly DocumentChunk[];
  readonly images: readonly ImageIndexRow[];
}

export interface DeleteDocumentInput {
  readonly docId: string;
  readonly collection: string;
}

export interface DeleteResult {
  readonly doc_id: string;
  readonly collection: string;
  /** 从 BM25 名册里枚举到的 chunk id（删向量的依据） */
  readonly chunk_ids: readonly string[];
  readonly vector_deleted: number;
  /** BM25 不回报条数（`removeByChunkIds` 只回统计）→ 这里报「摘掉了几个 chunk id」 */
  readonly bm25_removed: number;
  readonly images_deleted: number;
  readonly history_removed: number;
  /** 每个失败存储的「谁 + 原因」；空 = 全部成功 */
  readonly errors: readonly string[];
  readonly complete: boolean;
}

export interface CollectionStats {
  readonly collection: string;
  readonly document_count: number;
  readonly chunk_count: number;
  readonly image_count: number;
  readonly last_updated_at: string | null;
}

/**
 * chunk 的「来源」信息（Dashboard 把 `chunk_id` 显示成文件名的**轻量**视图，不含正文）。
 *
 * `file_path: null` = 反查不到（历史被删 / 老数据 / chunk_id 不合契约）→ 页面显示「未知来源」，
 * **不编造**一个文件名。
 */
export interface ChunkRef {
  readonly chunk_id: string;
  /** chunk_id 的第一段（`chunk_id` 不合契约时为空串） */
  readonly doc_id: string;
  readonly file_path: string | null;
  readonly collection: string | null;
  /** chunk 在文档里的序号（`chunk_id` 中间那段；解析不出 → null） */
  readonly chunk_index: number | null;
}

/**
 * `{doc_id}_{index:04d}_{hash8}` → `{docId, index}`（课 3 C4 的 chunk id 契约）。
 * 不合契约 → `null`（调用方据此给「未知来源」，而不是把整串当 doc_id 去查）。
 */
export function parseChunkId(chunkId: string): { docId: string; index: number | null } | null {
  const parts = chunkId.split('_');
  const docId = parts[0] ?? '';
  if (!/^[0-9a-f]{16}$/.test(docId)) {
    return null;
  }
  const index = /^\d+$/.test(parts[1] ?? '') ? Number(parts[1]) : null;
  return { docId, index };
}

export class DocumentManager {
  private readonly integrity: DocumentManagerDeps['integrity'];
  private readonly bm25Indexer: DocumentManagerDeps['bm25Indexer'];
  private readonly imageStorage: DocumentManagerDeps['imageStorage'];
  private readonly vectorStore: DocumentManagerDeps['vectorStore'];
  private readonly logger: Logger;

  constructor(deps: DocumentManagerDeps) {
    this.integrity = deps.integrity;
    this.bm25Indexer = deps.bm25Indexer;
    this.imageStorage = deps.imageStorage;
    this.vectorStore = deps.vectorStore;
    this.logger = deps.logger ?? getLogger();
  }

  /** 已摄入文档列表（最近处理在前）；`collection` 不传 = 全部集合 */
  async listDocuments(options: { collection?: string } = {}): Promise<DocumentInfo[]> {
    const rows = await this.integrity.listDocuments(options.collection);
    return rows.map(toDocumentInfo);
  }

  /**
   * 单个文档的详情：历史 + 全部 chunk（正文 + metadata）+ 关联图片。
   * 找不到（没有任何历史记录）→ `null`（页面显示「没找到」，不编一个空文档）。
   */
  async getDocumentDetail(
    docId: string,
    options: { collection?: string } = {},
  ): Promise<DocumentDetail | null> {
    const record = (await this.integrity.listHistoryByDocId(docId)).find(
      (row) => options.collection === undefined || row.collection === options.collection,
    );
    if (record === undefined) {
      return null;
    }
    const chunkIds = await this.chunkIdsOf(docId, record.collection);
    const records = chunkIds.length === 0 ? [] : await this.vectorStore.getByIds(chunkIds);
    const images = (await this.imageStorage.listByCollection(record.collection)).filter((image) =>
      image.doc_hash?.startsWith(docId) === true,
    );
    return {
      info: toDocumentInfo(record),
      chunks: records.map((row) => ({
        chunk_id: row.id,
        text: row.text,
        metadata: row.metadata ?? {},
      })),
      images,
    };
  }

  /** 集合级统计（总览页）：文档数 / chunk 数 / 图片数 / 最近更新时间 */
  async getCollectionStats(collection?: string): Promise<CollectionStats[]> {
    const rows = await this.integrity.listCollectionStats();
    const stats: CollectionStats[] = [];
    for (const row of rows) {
      if (collection !== undefined && row.collection !== collection) {
        continue;
      }
      const images = await this.imageStorage.listByCollection(row.collection);
      stats.push({
        collection: row.collection,
        document_count: row.document_count,
        chunk_count: row.chunk_count,
        image_count: images.length,
        last_updated_at: row.last_updated_at,
      });
    }
    return stats;
  }

  /**
   * `chunk_id` → 来源文件名（**轻量反查**，不取正文）。
   *
   * 为什么需要它：trace 的排名快照（课 8 契约）只存 `chunk_id` + `score` ——
   * 正文与 metadata **绝不进** append-only 的 jsonl（那是文件一直变大的上限）。
   * 页面要显示「这条命中来自哪个文件」，只能拿 id 回来反查。
   *
   * 怎么反查：`chunk_id = {doc_id}_{index:04d}_{hash8}` → 第一段就是 doc_id →
   * 复用 `integrity.listHistoryByDocId`（`substr(file_hash,1,16)`）拿 `file_path` / `collection`。
   * **同一个 doc 只查一次**：一次检索的 10 条常常来自 2~3 篇文档。
   *
   * 反查不到（历史被删 / 老数据 / id 不合契约）→ `file_path: null`（页面显示「未知来源」）。
   * **不抛错**（列表里有几条查不到，不该让整页打不开）。
   */
  async resolveChunks(ids: readonly string[]): Promise<ChunkRef[]> {
    const historyByDoc = new Map<string, IngestionHistoryRecord[]>();
    const refs: ChunkRef[] = [];

    for (const chunkId of ids) {
      const parsed = parseChunkId(chunkId);
      if (parsed === null) {
        refs.push({
          chunk_id: chunkId,
          doc_id: '',
          file_path: null,
          collection: null,
          chunk_index: null,
        });
        continue;
      }

      let history = historyByDoc.get(parsed.docId);
      if (history === undefined) {
        history = await this.integrity.listHistoryByDocId(parsed.docId);
        historyByDoc.set(parsed.docId, history);
      }
      const record = history[0];
      refs.push({
        chunk_id: chunkId,
        doc_id: parsed.docId,
        file_path: record?.file_path ?? null,
        collection: record?.collection ?? null,
        chunk_index: parsed.index,
      });
    }

    return refs;
  }

  /**
   * 跨 4 个存储协调删除。**不抛**：每个存储独立 try/catch，失败进 `errors`，其余照删
   * （部分成功可重试）。
   */
  async deleteDocument(input: DeleteDocumentInput): Promise<DeleteResult> {
    const docId = input.docId.trim();
    const collection = assertCollectionName(input.collection);
    const errors: string[] = [];

    // 先看历史还在不在：决定「没有 chunk 可删」是幂等还是数据不一致
    const history = (await this.integrity.listHistoryByDocId(docId)).filter(
      (row) => row.collection === collection,
    );
    const chunkIds = await this.chunkIdsOf(docId, collection, errors);
    if (chunkIds.length === 0 && history.length > 0) {
      errors.push(
        `找不到该文档的 chunk（BM25 名册里没有 ${docId}_ 开头的 id）→ 向量库与 BM25 没有删`,
      );
    }

    let vectorDeleted = 0;
    let bm25Removed = 0;
    if (chunkIds.length > 0) {
      try {
        vectorDeleted = await this.vectorStore.deleteByIds(chunkIds);
      } catch (error) {
        errors.push(`向量库删除失败：${reasonOf(error)}`);
      }
      try {
        await this.bm25Indexer.removeByChunkIds(collection, chunkIds);
        bm25Removed = chunkIds.length;
      } catch (error) {
        errors.push(`BM25 索引删除失败：${reasonOf(error)}`);
      }
    }

    let imagesDeleted = 0;
    try {
      const images = await this.imageStorage.listByCollection(collection);
      const hashes = new Set(
        images
          .map((image) => image.doc_hash)
          .filter((hash): hash is string => hash !== null && hash.startsWith(docId)),
      );
      for (const hash of hashes) {
        imagesDeleted += await this.imageStorage.deleteByDocHash(hash);
      }
    } catch (error) {
      errors.push(`图片索引删除失败：${reasonOf(error)}`);
    }

    let historyRemoved = 0;
    try {
      historyRemoved = await this.integrity.removeRecord(docId, collection);
    } catch (error) {
      errors.push(`摄取历史删除失败：${reasonOf(error)}`);
    }

    const result: DeleteResult = {
      doc_id: docId,
      collection,
      chunk_ids: chunkIds,
      vector_deleted: vectorDeleted,
      bm25_removed: bm25Removed,
      images_deleted: imagesDeleted,
      history_removed: historyRemoved,
      errors,
      complete: errors.length === 0,
    };
    this.logger.info('文档删除完成', {
      doc_id: docId,
      collection,
      vector_deleted: vectorDeleted,
      bm25_removed: bm25Removed,
      images_deleted: imagesDeleted,
      history_removed: historyRemoved,
      complete: result.complete,
    });
    return result;
  }

  // -------------------------------------------------------------------------

  /** chunk id 名册 = BM25 postings 里以 `{docId}_` 开头的那些 */
  private async chunkIdsOf(docId: string, collection: string, errors: string[] = []): Promise<string[]> {
    try {
      const ids = await this.bm25Indexer.listChunkIds(collection);
      return ids.filter((id) => id.startsWith(`${docId}_`));
    } catch (error) {
      errors.push(`读取 BM25 名册失败：${reasonOf(error)}`);
      return [];
    }
  }
}

function toDocumentInfo(row: IngestionHistoryRecord): DocumentInfo {
  return {
    doc_id: row.file_hash.slice(0, 16),
    file_hash: row.file_hash,
    file_path: row.file_path,
    collection: row.collection,
    status: row.status,
    chunk_count: row.chunk_count ?? 0,
    updated_at: row.updated_at,
  };
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
