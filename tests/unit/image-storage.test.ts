/**
 * C13 · ImageStorage（DEV_SPEC C13 / 行 2609-2632）
 *
 * 分工（已确认的决定）：**字节由 C3 loader 写盘**（`PdfLoader` 把图片写到
 * `images_dir/{collection}/{id}.png`），C13 只管**登记**：`image_index` 表记录
 * `image_id → 文件路径 / 集合 / 文档 hash / 页号`，供课 4 「命中 chunk 里的
 * `[IMAGE: id]` 占位符 → 找到图片文件」使用。
 *
 * spec 的表结构原样落地（不自己改名），两个索引也建（`idx_collection` /
 * `idx_doc_hash`）：按集合批量查、按文档清孤儿都是高频路径。
 *
 * 复用 `openSqlite`（课 3 C2 的封装）：父目录自动建 + **WAL** + busy_timeout。
 * 测试用独立连接读 `PRAGMA journal_mode` 断言 WAL 真的生效 —— 不「设了就以为生效」。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { DEFAULT_IMAGE_CAPTIONING, DEFAULT_INGESTION_PATHS } from '@/core/settings';
import type { ImageRef } from '@/core/types';
import {
  SQLiteImageStorage,
  createImageStorage,
  type SQLiteImageStorageOptions,
} from '@/ingestion/storage/image_storage';
import { LibsError } from '@/libs/errors';
import { openSqlite, sqliteJournalMode } from '@/libs/sqlite';

const dirs: string[] = [];
const opened: SQLiteImageStorage[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-image-test-'));
  dirs.push(dir);
  return dir;
}

/** 默认用 `:memory:`（快）；要验持久化 / WAL 的用例显式传文件路径 */
function storage(options: Partial<SQLiteImageStorageOptions> = {}): SQLiteImageStorage {
  const instance = new SQLiteImageStorage({
    dbPath: options.dbPath ?? ':memory:',
    imagesDir: options.imagesDir ?? './data/images',
  });
  opened.push(instance);
  return instance;
}

/** 造一个 ImageRef（C1 的形状） */
function imageRef(id: string, options: { page?: number; path?: string } = {}): ImageRef {
  return {
    id,
    path: options.path ?? `./data/images/docs/${id}.png`,
    ...(options.page !== undefined ? { page: options.page } : {}),
    text_offset: 10,
    text_length: `[IMAGE: ${id}]`.length,
  };
}

afterAll(() => {
  for (const instance of opened) {
    instance.close();
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('C13 · 登记与查询', () => {
  it('register 后 findById 返回路径 / 集合 / 文档 hash / 页号', async () => {
    const images = storage();

    const count = await images.register('docs', [imageRef('abc_0_0', { page: 0 })], {
      docHash: 'hash-a',
    });
    const row = await images.findById('abc_0_0');

    expect(count).toBe(1);
    expect(row?.image_id).toBe('abc_0_0');
    expect(row?.file_path).toBe('./data/images/docs/abc_0_0.png');
    expect(row?.collection).toBe('docs');
    expect(row?.doc_hash).toBe('hash-a');
    expect(row?.page_num).toBe(0);
    expect(row?.created_at).toBeTruthy(); // 由 SQLite 的 DEFAULT CURRENT_TIMESTAMP 填
  });

  it('listByCollection 只返回该集合（两个集合互不干扰）', async () => {
    const images = storage();
    await images.register('docs', [imageRef('a_0_0'), imageRef('a_0_1')]);
    await images.register('slides', [imageRef('b_0_0')]);

    const docs = await images.listByCollection('docs');
    const slides = await images.listByCollection('slides');

    expect(docs.map((row) => row.image_id).sort()).toEqual(['a_0_0', 'a_0_1']);
    expect(slides.map((row) => row.image_id)).toEqual(['b_0_0']);
  });

  it('幂等：同 image_id 再登记（换了 path）→ 仍是一行，path 取新值', async () => {
    const images = storage();
    await images.register('docs', [imageRef('a_0_0', { path: './old.png' })]);

    await images.register('docs', [imageRef('a_0_0', { path: './new.png' })]);

    const rows = await images.listByCollection('docs');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.file_path).toBe('./new.png');
  });

  it('page 缺失时 page_num 是 null（不编造 0）', async () => {
    const images = storage();
    await images.register('docs', [imageRef('a_0_0')]);

    expect((await images.findById('a_0_0'))?.page_num).toBeNull();
  });

  it('page 只写在 position 里时也能取到（PDF 的 ImageRef 两个地方都可能给）', async () => {
    const images = storage();
    const ref: ImageRef = {
      ...imageRef('a_0_0'),
      position: { page: 2, index_in_page: 0 },
    };

    await images.register('docs', [ref]);

    expect((await images.findById('a_0_0'))?.page_num).toBe(2);
  });

  it('查不到的 image_id → null', async () => {
    expect(await storage().findById('不存在')).toBeNull();
  });

  it('deleteByDocHash 只删该文档的映射，并返回删除条数', async () => {
    const images = storage();
    await images.register('docs', [imageRef('a_0_0'), imageRef('a_0_1')], { docHash: 'hash-a' });
    await images.register('docs', [imageRef('b_0_0')], { docHash: 'hash-b' });

    const deleted = await images.deleteByDocHash('hash-a');

    expect(deleted).toBe(2);
    expect(await images.listByCollection('docs')).toHaveLength(1);
    expect(await images.findById('b_0_0')).not.toBeNull();
  });

  it('register 空数组 → 0，不写任何行', async () => {
    const images = storage();

    expect(await images.register('docs', [])).toBe(0);
    expect(await images.listByCollection('docs')).toEqual([]);
  });
});

describe('C13 · 表结构、WAL 与持久化', () => {
  it('建了 image_index 表 + idx_collection / idx_doc_hash 两个索引（spec SQL 原样）', async () => {
    const dbPath = join(tempDir(), 'db', 'image_index.db');
    const images = new SQLiteImageStorage({ dbPath, imagesDir: './data/images' });
    opened.push(images);

    const db = openSqlite(dbPath); // 独立连接读 schema：不信「建了表」的自述
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as { name: string }[];
      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all() as { name: string }[];

      expect(tables.map((row) => row.name)).toContain('image_index');
      expect(indexes.map((row) => row.name)).toEqual(
        expect.arrayContaining(['idx_collection', 'idx_doc_hash']),
      );
    } finally {
      db.close();
    }
  });

  it('WAL 真的生效（按文件读 PRAGMA，而不是「设了就以为生效」）', () => {
    const dbPath = join(tempDir(), 'db', 'image_index.db');
    const images = new SQLiteImageStorage({ dbPath, imagesDir: './data/images' });
    opened.push(images);

    const probe = openSqlite(dbPath);
    try {
      expect(sqliteJournalMode(probe)).toBe('wal');
    } finally {
      probe.close();
    }
  });

  it('持久化：换一个实例（同文件）还查得到', async () => {
    const dbPath = join(tempDir(), 'db', 'image_index.db');
    const first = new SQLiteImageStorage({ dbPath, imagesDir: './data/images' });
    opened.push(first);
    await first.register('docs', [imageRef('a_0_0', { page: 1 })]);
    first.close();

    const second = new SQLiteImageStorage({ dbPath, imagesDir: './data/images' });
    opened.push(second);

    expect((await second.findById('a_0_0'))?.page_num).toBe(1);
  });

  it('父目录不存在时自动创建（不预建 data/db）', () => {
    const dbPath = join(tempDir(), 'deep', 'nested', 'image_index.db');
    const images = new SQLiteImageStorage({ dbPath, imagesDir: './data/images' });
    opened.push(images);

    const probe = openSqlite(dbPath);
    try {
      const row = probe
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'image_index'")
        .get() as { name?: string } | undefined;
      expect(row?.name).toBe('image_index');
    } finally {
      probe.close();
    }
  });
});

describe('C13 · 路径约定与参数校验', () => {
  it('pathFor = {images_dir}/{collection}/{image_id}.png', () => {
    const images = storage({ imagesDir: './data/images' });

    expect(images.pathFor('docs', 'abc_0_0')).toBe('./data/images/docs/abc_0_0.png');
  });

  it('非法 collection 名（路径穿越 / 分隔符）→ LibsError', () => {
    const images = storage();

    expect(() => images.pathFor('../etc', 'a')).toThrow(LibsError);
    expect(() => images.pathFor('a/b', 'a')).toThrow(LibsError);
  });

  it('空 image_id / 空 collection → LibsError（不让空主键进库）', async () => {
    const images = storage();

    await expect(images.register('docs', [imageRef('  ')])).rejects.toThrow(LibsError);
    await expect(images.register('', [imageRef('a_0_0')])).rejects.toThrow(LibsError);
  });

  it('createImageStorage 按 settings.ingestion.paths 装配（image_db + images_dir）', async () => {
    const dir = tempDir();
    const dbPath = join(dir, 'db', 'image_index.db');
    const imagesDir = join(dir, 'images');
    const images = createImageStorage({
      chunk_size: 100,
      chunk_overlap: 10,
      splitter: 'recursive',
      batch_size: 100,
      chunk_refiner: { use_llm: false },
      metadata_enricher: { use_llm: false },
      image_captioning: DEFAULT_IMAGE_CAPTIONING,
      paths: { ...DEFAULT_INGESTION_PATHS, image_db: dbPath, images_dir: imagesDir },
    });
    opened.push(images);

    await images.register('docs', [imageRef('a_0_0')]);

    expect(images.pathFor('docs', 'a_0_0')).toBe(join(imagesDir, 'docs', 'a_0_0.png'));
    expect(await images.findById('a_0_0')).not.toBeNull();
  });

  it('close() 幂等（重复关不抛），关掉之后再用会报错（证明真的关了）', async () => {
    const images = storage();
    await images.register('docs', [imageRef('a_0_0')]);

    images.close();
    expect(() => images.close()).not.toThrow();
    await expect(images.findById('a_0_0')).rejects.toThrow();
  });
});
