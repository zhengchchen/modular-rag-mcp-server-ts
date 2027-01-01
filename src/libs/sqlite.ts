/**
 * SQLite 连接薄封装（课 3 的 C2 完整性历史 + C13 图片索引共用）
 *
 * 为什么用 Node 24 内置的 `node:sqlite` 而不是 spec 里的 `better-sqlite3`：
 *  - 零依赖、零原生编译（pnpm 10 默认拦截依赖的 build scripts，装 better-sqlite3
 *    还得 `pnpm approve-builds` 放行）；
 *  - API 与 better-sqlite3 同形（`prepare / run / get / all`），业务代码几乎不用改就能换回去。
 * 代价：`node:sqlite` 目前是实验性 API，stderr 会有一条 ExperimentalWarning
 * （不影响「stdout 只留 JSON-RPC」的约定）。
 *
 * 两件事集中在这里，避免每个用库的地方各写一遍：
 *  1. **父目录不存在就建**（spec 要求 `data/db/ingestion_history.db` 自动创建，
 *     而本仓库约定「不预建空目录」）；
 *  2. **WAL + busy_timeout**：WAL 允许读写并发（spec C2 验收「支持并发写入」），
 *     busy_timeout 让并发写入排队而不是立刻 SQLITE_BUSY。
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface OpenSqliteOptions {
  /** 父目录不存在时是否创建，默认 true（`:memory:` 自动跳过） */
  createDir?: boolean;
  /** 忙碌等待毫秒数，默认 5000 */
  busyTimeoutMs?: number;
}

/**
 * 打开（必要时创建）一个 SQLite 库并设置好 PRAGMA。
 * @param path 库文件路径；`':memory:'` 为内存库（测试用，无 WAL）
 */
export function openSqlite(path: string, options: OpenSqliteOptions = {}): DatabaseSync {
  const { createDir = true, busyTimeoutMs = 5000 } = options;

  if (path !== ':memory:' && createDir) {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);
  // 内存库不支持 WAL（PRAGMA 会返回 'memory'），不报错即可
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
  return db;
}

/** 读回当前 journal_mode（小写）。测试用它断言 WAL 真的生效，而不是「设了就以为生效」 */
export function sqliteJournalMode(db: DatabaseSync): string {
  const row = db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
  return (row?.journal_mode ?? '').toLowerCase();
}
