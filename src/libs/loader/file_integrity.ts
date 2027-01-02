/**
 * C2 · 文件完整性检查（DEV_SPEC C2 / 行 2369-2387）
 *
 * 解决什么问题：**同一份文件重复摄取**。
 * 文件内容算 SHA256 当「身份证」：处理成功过就跳过（省钱省时间），失败过**不跳过**
 * （否则一次偶发失败会把这份文件永久拉黑）。
 *
 * 三个设计决定：
 *  1. **抽象类 + 默认 SQLite 实现**：spec 要求「默认 SQLite，后续可换 Redis/PostgreSQL」。
 *     接口全部写成 async —— 因为将来接 Redis/PG 是网络 I/O，现在用同步签名的话
 *     换实现要改所有调用方（这是抽象层最容易踩的坑）。
 *  2. **`computeSha256` 放基类**（纯函数，与存储无关）：换后端不用重写；
 *     子类只管「怎么记住状态」（同 BaseEmbedding.embedOne 的思路）。
 *  3. **幂等键是 `(file_hash, collection)` 而不是只有 hash**：spec 里只写了 hash，
 *     但那样「同一文件进两个集合」时第二个集合会被误判成『已处理』而跳过 ——
 *     集合是检索边界，必须进主键。
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';

import { LibsError } from '@/libs/errors';
import { openSqlite } from '@/libs/sqlite';

export type IngestionStatus = 'success' | 'failed';

/** 一行摄取历史（字段名与 DB 列一致，方便直接映射） */
export interface IngestionHistoryRecord {
  file_hash: string;
  collection: string;
  file_path: string;
  status: IngestionStatus;
  error_msg: string | null;
  chunk_count: number | null;
  updated_at: string;
}

export interface IntegrityCheckerOptions {
  /** SQLite 文件路径（相对路径按进程 cwd 解析） */
  dbPath: string;
  /** 方法不显式传 collection 时用它 */
  defaultCollection?: string;
}

/**
 * 一个集合的聚合统计（`listCollectionStats()` 的行形状；E4 `list_collections` 的数据源）
 *
 * 口径：`document_count` **只数 success**（失败的文件不算文档），`chunk_count` 是这些文件的
 * 片段数之和 —— 「失败过的文件」在列表里看不见，但它仍然可重试。
 */
export interface CollectionStatsRow {
  collection: string;
  document_count: number;
  chunk_count: number;
  /** 最近一次摄取时间（ISO 字符串） */
  last_updated_at: string;
}

export interface MarkSuccessOptions {
  collection?: string;
  /** 产出的 chunk 数，排障时能看到「这次到底切出多少」 */
  chunkCount?: number;
}

export interface MarkFailedOptions {
  collection?: string;
  filePath?: string;
}

export const DEFAULT_HISTORY_COLLECTION = 'default';

/** 抽象接口：只规定「问什么 / 记什么」，不规定存哪里 */
export abstract class FileIntegrityChecker {
  /** 方法不传 collection 时使用 */
  abstract readonly defaultCollection: string;

  /**
   * 计算文件内容的 SHA256（共享实现：与存储后端无关）。
   * 读不到文件就抛 LibsError（附原始 cause），消息里带路径方便定位。
   */
  async computeSha256(path: string): Promise<string> {
    let content: Buffer;
    try {
      content = await readFile(path);
    } catch (cause) {
      throw new LibsError(`无法读取文件以计算 SHA256：${path}`, { cause });
    }
    return createHash('sha256').update(content).digest('hex');
  }

  /** 这份内容在当前集合里是否已经成功处理过 → 可以跳过 */
  abstract shouldSkip(fileHash: string, collection?: string): Promise<boolean>;

  /** 标记成功（幂等：同一 (hash, collection) 覆盖写） */
  abstract markSuccess(
    fileHash: string,
    filePath: string,
    options?: MarkSuccessOptions,
  ): Promise<void>;

  /** 标记失败（记下 error 供排障；shouldSkip 仍为 false 以便重试） */
  abstract markFailed(
    fileHash: string,
    errorMsg: string,
    options?: MarkFailedOptions,
  ): Promise<void>;

  /** 读取历史（不存在返回 null；测试与 CLI 排障用） */
  abstract getHistory(
    fileHash: string,
    collection?: string,
  ): Promise<IngestionHistoryRecord | null>;

  /** 关连接（进程退出 / 测试 afterAll 调用） */
  abstract close(): void;
}

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS ingestion_history (
  file_hash   TEXT    NOT NULL,
  collection  TEXT    NOT NULL,
  file_path   TEXT    NOT NULL,
  status      TEXT    NOT NULL CHECK (status IN ('success', 'failed')),
  error_msg   TEXT,
  chunk_count INTEGER,
  updated_at  TEXT    NOT NULL,
  PRIMARY KEY (file_hash, collection)
)`;

const UPSERT_SQL = `
INSERT INTO ingestion_history
  (file_hash, collection, file_path, status, error_msg, chunk_count, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(file_hash, collection) DO UPDATE SET
  file_path  = excluded.file_path,
  status     = excluded.status,
  error_msg  = excluded.error_msg,
  chunk_count = excluded.chunk_count,
  updated_at = excluded.updated_at`;

const SELECT_SQL = `
SELECT file_hash, collection, file_path, status, error_msg, chunk_count, updated_at
FROM ingestion_history
WHERE file_hash = ? AND collection = ?`;

/** 集合聚合：`CASE WHEN` 而不是 `FILTER (WHERE …)` —— 后者要 SQLite ≥ 3.30，写通用点更安全 */
const COLLECTION_STATS_SQL = `
SELECT collection,
       SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS document_count,
       SUM(CASE WHEN status = 'success' THEN COALESCE(chunk_count, 0) ELSE 0 END) AS chunk_count,
       MAX(updated_at) AS last_updated_at
FROM ingestion_history
GROUP BY collection
ORDER BY collection`;

/**
 * 按 doc_id 查历史：**doc_id 就是 `sha256(文件)[:16]`**（C3 loader 契约，也是 chunk id 的前缀），
 * 而表里存的是完整 64 位 hash → 用 `substr` 比前 16 位。
 */
const HISTORY_BY_DOC_ID_SQL = `
SELECT file_hash, collection, file_path, status, error_msg, chunk_count, updated_at
FROM ingestion_history
WHERE substr(file_hash, 1, 16) = ?
ORDER BY updated_at DESC, collection ASC`;

/**
 * 课 8 · 文档列表（Dashboard「数据浏览器」）：按最近处理时间倒序。
 * 与 `COLLECTION_STATS_SQL` 的区别：那个是**集合级聚合**，这个是**文档级明细**。
 */
const LIST_DOCUMENTS_SQL = `
SELECT file_hash, collection, file_path, status, error_msg, chunk_count, updated_at
FROM ingestion_history
ORDER BY updated_at DESC, file_path ASC`;

const LIST_DOCUMENTS_BY_COLLECTION_SQL = `
SELECT file_hash, collection, file_path, status, error_msg, chunk_count, updated_at
FROM ingestion_history
WHERE collection = ?
ORDER BY updated_at DESC, file_path ASC`;

/** 课 8 · 删除记录（DocumentManager 协调删除的第 4 步；doc_id = file_hash 前 16 位） */
const DELETE_BY_DOC_ID_SQL = `DELETE FROM ingestion_history WHERE substr(file_hash, 1, 16) = ?`;
const DELETE_BY_DOC_ID_AND_COLLECTION_SQL = `DELETE FROM ingestion_history WHERE substr(file_hash, 1, 16) = ? AND collection = ?`;

/** 默认实现：SQLite（WAL）。表在构造时按需建好 */
export class SQLiteIntegrityChecker extends FileIntegrityChecker {
  readonly defaultCollection: string;
  private readonly db: DatabaseSync;

  constructor(options: IntegrityCheckerOptions) {
    super();
    this.defaultCollection = options.defaultCollection ?? DEFAULT_HISTORY_COLLECTION;
    this.db = openSqlite(options.dbPath);
    this.db.exec(CREATE_TABLE_SQL);
  }

  override async shouldSkip(fileHash: string, collection?: string): Promise<boolean> {
    const record = await this.getHistory(fileHash, collection);
    return record?.status === 'success';
  }

  override async markSuccess(
    fileHash: string,
    filePath: string,
    options: MarkSuccessOptions = {},
  ): Promise<void> {
    this.upsert({
      fileHash,
      collection: options.collection ?? this.defaultCollection,
      filePath,
      status: 'success',
      errorMsg: null,
      chunkCount: options.chunkCount ?? null,
    });
  }

  override async markFailed(
    fileHash: string,
    errorMsg: string,
    options: MarkFailedOptions = {},
  ): Promise<void> {
    this.upsert({
      fileHash,
      collection: options.collection ?? this.defaultCollection,
      filePath: options.filePath ?? '',
      status: 'failed',
      errorMsg,
      chunkCount: null, // 失败就没有 chunk 数可记，清掉旧值免得误导
    });
  }

  override async getHistory(
    fileHash: string,
    collection?: string,
  ): Promise<IngestionHistoryRecord | null> {
    const row = this.db
      .prepare(SELECT_SQL)
      .get(fileHash, collection ?? this.defaultCollection) as
      | IngestionHistoryRecord
      | undefined;
    return row ?? null;
  }

  override close(): void {
    this.db.close();
  }

  /**
   * 按集合聚合（E4 `list_collections` 的数据源）。
   *
   * 为什么放这里而不是在工具里直接写 SQL：**SQL 只留一处**（表结构、口径、连接都在这个类），
   * 工具层只负责把行变成 Markdown / structuredContent。将来换成 Redis/PG 实现时，
   * 调用方（MCP 工具）一行都不用改。
   */
  async listCollectionStats(): Promise<CollectionStatsRow[]> {
    return this.db.prepare(COLLECTION_STATS_SQL).all() as unknown as CollectionStatsRow[];
  }

  /**
   * 按 doc_id（= `sha256(文件)[:16]`）查该文件的摄取历史，最近的在前面。
   *
   * 同一份文件进了多个集合会有多行（幂等键是 `(file_hash, collection)`）——
   * 所以返回**数组**而不是单行，由调用方决定取哪条（E5 取最近的一条）。
   */
  async listHistoryByDocId(docId: string): Promise<IngestionHistoryRecord[]> {
    return this.db.prepare(HISTORY_BY_DOC_ID_SQL).all(docId) as unknown as IngestionHistoryRecord[];
  }

  /**
   * 课 8 · 文档级列表（Dashboard「数据浏览器」/ DocumentManager.listDocuments）。
   * `doc_id` 不在这里拼：它是 `file_hash` 的前 16 位，由调用方（DocumentManager）算 ——
   * 本方法只管把行原样交出去。
   */
  async listDocuments(collection?: string): Promise<IngestionHistoryRecord[]> {
    if (collection === undefined) {
      return this.db.prepare(LIST_DOCUMENTS_SQL).all() as unknown as IngestionHistoryRecord[];
    }
    return this.db
      .prepare(LIST_DOCUMENTS_BY_COLLECTION_SQL)
      .all(collection) as unknown as IngestionHistoryRecord[];
  }

  /**
   * 课 8 · 删掉某文档的处理记录（按 `doc_id` = `substr(file_hash,1,16)`，可选限定集合）。
   * @returns 实际删除条数（0 = 本来就没有）—— DocumentManager 的 DeleteResult 直接用它
   *
   * 为什么按前 16 位删而不是传完整 hash：Dashboard 手里只有 `doc_id`（列表页/URL 里的那个），
   * 与 `listHistoryByDocId` 同一套口径，避免「列表用 doc_id、删除用 file_hash」两套键。
   */
  async removeRecord(docId: string, collection?: string): Promise<number> {
    const result =
      collection === undefined
        ? this.db.prepare(DELETE_BY_DOC_ID_SQL).run(docId)
        : this.db.prepare(DELETE_BY_DOC_ID_AND_COLLECTION_SQL).run(docId, collection);
    return Number(result.changes);
  }

  private upsert(input: {
    fileHash: string;
    collection: string;
    filePath: string;
    status: IngestionStatus;
    errorMsg: string | null;
    chunkCount: number | null;
  }): void {
    this.db
      .prepare(UPSERT_SQL)
      .run(
        input.fileHash,
        input.collection,
        input.filePath,
        input.status,
        input.errorMsg,
        input.chunkCount,
        new Date().toISOString(),
      );
  }
}
