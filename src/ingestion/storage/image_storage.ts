/**
 * C13 · ImageStorage（DEV_SPEC C13 / 行 2609-2632）
 *
 * 分工（已确认的决定）：**图片字节由 C3 loader 写盘** —— `PdfLoader` 已经把图写到
 * `images_dir/{collection}/{image_id}.png` 并把路径塞进 `ImageRef.path`。
 * C13 只负责**登记**：`image_index` 表记 `image_id → 路径 / 集合 / 文档 hash / 页号`，
 * 供课 4 用「chunk 文本里的 `[IMAGE: id]` 占位符 → 找到磁盘上的图」这一跳。
 *
 * 为什么表结构照 spec 原样抄（连列名都不改）：
 *   - 它是**契约**而不是实现细节，课 4 / Dashboard 会直接查这张表；
 *   - `idx_collection`（按集合批量查）与 `idx_doc_hash`（重摄取时清孤儿）都是热路径。
 *
 * 两个工程决定：
 *  1. **复用 `openSqlite`**（课 3 C2 的封装）：父目录自动建 + WAL + busy_timeout。
 *     spec 要求「并发安全（WAL）」—— 不是「在我这儿设一下 PRAGMA」就算，
 *     测试用**另一条连接**读 `PRAGMA journal_mode` 来证明。
 *  2. **单类，不抽抽象层**：C2 的 `FileIntegrityChecker` 有抽象是因为 spec 明说
 *     「后续可换 Redis/PostgreSQL」；C13 没有这个诉求，先按 YAGNI 写死 SQLite。
 *
 * 幂等：`INSERT ... ON CONFLICT(image_id) DO UPDATE`（重摄取同一份文件时覆盖路径/页号，
 * `created_at` 保留首次登记时间 —— 想知道「这张图什么时候第一次进来的」还有得看）。
 */
import type { DatabaseSync } from 'node:sqlite';

import type { Settings } from '@/core/settings';
import { DEFAULT_INGESTION_PATHS } from '@/core/settings';
import type { ImageRef } from '@/core/types';
import { assertCollectionName } from '@/ingestion/storage/collection_name';
import { LibsError } from '@/libs/errors';
import { openSqlite } from '@/libs/sqlite';

/** 一行 image_index（列名 = 字段名，方便直接映射） */
export interface ImageIndexRow {
  image_id: string;
  file_path: string;
  collection: string | null;
  doc_hash: string | null;
  page_num: number | null;
  created_at: string;
}

export interface SQLiteImageStorageOptions {
  /** 对应 `settings.ingestion.paths.image_db`（`:memory:` 可用于测试） */
  readonly dbPath: string;
  /** 对应 `settings.ingestion.paths.images_dir`，只用于 `pathFor` 的目录约定 */
  readonly imagesDir: string;
}

export interface RegisterImageOptions {
  /** 该图片所属文档的内容 hash（C2 算的那个）；用于重摄取清理 */
  readonly docHash?: string;
}

const CREATE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS image_index (
  image_id   TEXT PRIMARY KEY,
  file_path  TEXT NOT NULL,
  collection TEXT,
  doc_hash   TEXT,
  page_num   INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_collection ON image_index(collection);
CREATE INDEX IF NOT EXISTS idx_doc_hash ON image_index(doc_hash);`;

const UPSERT_SQL = `
INSERT INTO image_index (image_id, file_path, collection, doc_hash, page_num)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(image_id) DO UPDATE SET
  file_path  = excluded.file_path,
  collection = excluded.collection,
  doc_hash   = excluded.doc_hash,
  page_num   = excluded.page_num`;

const SELECT_COLUMNS = 'image_id, file_path, collection, doc_hash, page_num, created_at';

export class SQLiteImageStorage {
  private readonly imagesDir: string;
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(options: SQLiteImageStorageOptions) {
    this.imagesDir = options.imagesDir;
    this.db = openSqlite(options.dbPath); // 目录按需创建 + WAL + busy_timeout
    this.db.exec(CREATE_SCHEMA_SQL);
  }

  /** 目录约定：`{images_dir}/{collection}/{image_id}.png`（与 C3 loader 写盘的路径一致） */
  pathFor(collection: string, imageId: string): string {
    const name = assertCollectionName(collection);
    assertImageId(imageId);
    return `${this.imagesDir.replace(/\/+$/, '')}/${name}/${imageId}.png`;
  }

  /**
   * 登记一批图片（幂等：同 image_id 覆盖）。
   * 文件字节不在这里写 —— 那是 C3 loader 已经做完的事；这里只记「它在哪」。
   */
  async register(
    collection: string,
    images: readonly ImageRef[],
    options: RegisterImageOptions = {},
  ): Promise<number> {
    const name = assertCollectionName(collection);
    if (images.length === 0) {
      return 0;
    }
    const docHash = options.docHash ?? null;
    const statement = this.db.prepare(UPSERT_SQL);

    // 一个文档的图片要么全登记、要么全不登记（半截的索引比没有更难查）
    this.db.exec('BEGIN');
    try {
      for (const image of images) {
        assertImageId(image.id);
        statement.run(
          image.id,
          image.path,
          name,
          docHash,
          pageNumOf(image),
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return images.length;
  }

  async findById(imageId: string): Promise<ImageIndexRow | null> {
    const row = this.db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM image_index WHERE image_id = ?`)
      .get(imageId) as ImageIndexRow | undefined;
    return row ?? null;
  }

  /** 按集合批量取（`idx_collection` 命中）；顺序按 image_id 固定，方便断言与 diff */
  async listByCollection(collection: string): Promise<ImageIndexRow[]> {
    return this.db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM image_index WHERE collection = ? ORDER BY image_id`)
      .all(collection) as unknown as ImageIndexRow[];
  }

  /** 删掉某文档的所有图片映射（重摄取时清孤儿）；@returns 删除条数 */
  async deleteByDocHash(docHash: string): Promise<number> {
    const result = this.db.prepare('DELETE FROM image_index WHERE doc_hash = ?').run(docHash);
    return Number(result.changes);
  }

  /** 关连接（幂等：进程退出 / 测试 afterAll 里可能被调两次） */
  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.db.close();
  }
}

/** 生产入口：按 `settings.ingestion.paths` 装配（image_db + images_dir） */
export function createImageStorage(cfg: Settings['ingestion']): SQLiteImageStorage {
  return new SQLiteImageStorage({
    dbPath: cfg.paths?.image_db ?? DEFAULT_INGESTION_PATHS.image_db,
    imagesDir: cfg.paths?.images_dir ?? DEFAULT_INGESTION_PATHS.images_dir,
  });
}

/** 页号：`ImageRef.page` 优先，其次 `position.page`；都没有就是 null（不编造 0） */
function pageNumOf(image: ImageRef): number | null {
  if (image.page !== undefined) {
    return image.page;
  }
  const fromPosition = image.position?.['page'];
  return typeof fromPosition === 'number' ? fromPosition : null;
}

function assertImageId(imageId: string): void {
  if (imageId.trim() === '') {
    throw new LibsError('image_id 不能为空：它是 image_index 的主键');
  }
}
