/**
 * C2 · 文件完整性检查（SHA256 幂等）+ node:sqlite 封装（DEV_SPEC C2 / 行 2369-2387）
 *
 * 这一层解决的是**重复摄取**：同一个文件跑第二次，不该再花 embedding 的钱。
 * 三件事被钉死：
 *  1. 同一个文件 hash 稳定（否则幂等永远不命中）；
 *  2. success 才跳过，failed 不跳过（失败要能重试，不能被自己挡住）；
 *  3. 幂等键是 `(file_hash, collection)` —— 同一文件进两个集合不能互相顶掉。
 *
 * 全部用 `os.tmpdir()` 的临时库：不写仓库的 `data/`。
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import { SQLiteIntegrityChecker } from '@/libs/loader/file_integrity';
import { openSqlite, sqliteJournalMode } from '@/libs/sqlite';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-integrity-test-'));
  dirs.push(dir);
  return dir;
}

/** 造一个样本文件，返回路径 */
function writeSample(dir: string, name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content, 'utf8');
  return path;
}

/** 每个用例一套独立的库与文件 */
function setup(): { dir: string; checker: SQLiteIntegrityChecker; dbPath: string } {
  const dir = tempDir();
  const dbPath = join(dir, 'db', 'ingestion_history.db'); // 故意多一层不存在的目录
  const checker = new SQLiteIntegrityChecker({ dbPath, defaultCollection: 'test_collection' });
  return { dir, checker, dbPath };
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('C2 · node:sqlite 封装（openSqlite）', () => {
  it('父目录不存在时自动创建（不预建 data/db）', () => {
    const dbPath = join(tempDir(), 'nested', 'deeper', 'history.db');

    const db = openSqlite(dbPath);
    db.close();

    expect(() => rmSync(dbPath)).not.toThrow(); // 文件真的在
  });

  it('打开即启用 WAL（spec 验收：支持并发写入）', () => {
    const db = openSqlite(join(tempDir(), 'wal.db'));

    expect(sqliteJournalMode(db)).toBe('wal');
    db.close();
  });
});

describe('C2 · computeSha256', () => {
  it('同一文件多次计算一致，且与 node:crypto 手算一致', async () => {
    const { checker, dir } = setup();
    const path = writeSample(dir, 'a.md', '苹果富含维生素和膳食纤维。');
    const expected = createHash('sha256').update('苹果富含维生素和膳食纤维。').digest('hex');

    const first = await checker.computeSha256(path);
    const second = await checker.computeSha256(path);

    expect(first).toBe(second);
    expect(first).toBe(expected);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });

  it('内容不同 → hash 不同（幂等键靠内容，不靠文件名）', async () => {
    const { checker, dir } = setup();
    const a = writeSample(dir, 'a.md', '版本一');
    const b = writeSample(dir, 'b.md', '版本二');

    expect(await checker.computeSha256(a)).not.toBe(await checker.computeSha256(b));
  });

  it('文件不存在 → LibsError，消息里带路径（人能照着修）', async () => {
    const { checker, dir } = setup();

    await expect(checker.computeSha256(join(dir, 'missing.md'))).rejects.toThrow(LibsError);
    await expect(checker.computeSha256(join(dir, 'missing.md'))).rejects.toThrow(/missing\.md/);
  });
});

describe('C2 · shouldSkip / markSuccess / markFailed', () => {
  it('没处理过的 hash → 不跳过', async () => {
    const { checker } = setup();

    expect(await checker.shouldSkip('f'.repeat(64))).toBe(false);
  });

  it('markSuccess 后 shouldSkip=true，历史里能读回 status / chunk_count / file_path', async () => {
    const { checker, dir } = setup();
    const path = writeSample(dir, 'a.md', '内容');
    const hash = await checker.computeSha256(path);

    await checker.markSuccess(hash, path, { chunkCount: 7 });

    expect(await checker.shouldSkip(hash)).toBe(true);
    const record = await checker.getHistory(hash);
    expect(record?.status).toBe('success');
    expect(record?.chunk_count).toBe(7);
    expect(record?.file_path).toBe(path);
    expect(record?.collection).toBe('test_collection');
    expect(record?.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('markFailed 后 shouldSkip 仍为 false（失败必须能重试），且 error_msg 留痕', async () => {
    const { checker, dir } = setup();
    const path = writeSample(dir, 'a.md', '内容');
    const hash = await checker.computeSha256(path);

    await checker.markFailed(hash, 'unpdf 解析失败', { filePath: path });

    expect(await checker.shouldSkip(hash)).toBe(false);
    const record = await checker.getHistory(hash);
    expect(record?.status).toBe('failed');
    expect(record?.error_msg).toContain('unpdf 解析失败');
  });

  it('失败后再成功 → 同一条记录被覆盖成 success，error_msg 清空（不新增行）', async () => {
    const { checker, dir } = setup();
    const path = writeSample(dir, 'a.md', '内容');
    const hash = await checker.computeSha256(path);

    await checker.markFailed(hash, '第一次挂了', { filePath: path });
    await checker.markSuccess(hash, path, { chunkCount: 2 });

    const record = await checker.getHistory(hash);
    expect(record?.status).toBe('success');
    expect(record?.error_msg).toBeNull();
    expect(record?.chunk_count).toBe(2);
  });

  it('重复 markSuccess 幂等（不报错，还是一条记录）', async () => {
    const { checker, dir } = setup();
    const path = writeSample(dir, 'a.md', '内容');
    const hash = await checker.computeSha256(path);

    await checker.markSuccess(hash, path, { chunkCount: 1 });
    await checker.markSuccess(hash, path, { chunkCount: 1 });

    const record = await checker.getHistory(hash);
    expect(record?.status).toBe('success');
    expect(record?.chunk_count).toBe(1);
  });

  it('不同 collection 互不影响（同一文件进两个集合不该被顶掉）', async () => {
    const { checker, dir } = setup();
    const path = writeSample(dir, 'a.md', '内容');
    const hash = await checker.computeSha256(path);

    await checker.markSuccess(hash, path, { chunkCount: 3, collection: 'col_a' });

    expect(await checker.shouldSkip(hash, 'col_a')).toBe(true);
    expect(await checker.shouldSkip(hash, 'col_b')).toBe(false);
    expect(await checker.shouldSkip(hash)).toBe(false); // 默认集合是 test_collection
  });

  it('DB 自动创建在指定路径，且重连后历史还在（落盘，不是内存）', async () => {
    const { checker, dir, dbPath } = setup();
    const path = writeSample(dir, 'a.md', '内容');
    const hash = await checker.computeSha256(path);
    await checker.markSuccess(hash, path);
    checker.close();

    const reopened = new SQLiteIntegrityChecker({ dbPath, defaultCollection: 'test_collection' });
    expect(await reopened.shouldSkip(hash)).toBe(true);
    reopened.close();
  });
});

describe('C2 · 抽象基类的共享实现', () => {
  it('computeSha256 定义在基类（换 Redis/PostgreSQL 时不用各写一遍）', () => {
    const { checker } = setup();

    // 往上两层才是 FileIntegrityChecker.prototype，方法在那一层上
    const basePrototype = Object.getPrototypeOf(Object.getPrototypeOf(checker)) as object;
    expect(Object.getOwnPropertyNames(basePrototype)).toContain('computeSha256');
  });
});
