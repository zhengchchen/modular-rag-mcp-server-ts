/**
 * 课 8 · TraceService（DEV_SPEC 3.4.5：Dashboard 页面 4/5 读 `logs/traces.jsonl`）
 *
 * 写侧是课 6 的 `appendJsonl`（**append-only**，一行一 trace），读侧就是它：
 * 「Ingestion 追踪」与「Query 追踪」两个页面 + 总览页的「系统健康」都从这里取数。
 *
 * 四条读侧约定（`tests/unit/trace-service.test.ts` 钉住）：
 *  1. **文件不存在 → 空列表、不抛**：第一次跑、或 `trace_enabled: false` 时它本来就不存在；
 *  2. **坏行跳过 + 计数**：jsonl 是半结构化日志（写盘中途被杀会留半截行；也可能被人手改坏），
 *     一行坏不能把整页打挂 —— 但要 `skipped_lines` 报出来，别让「丢了 3 条」变成静默事实；
 *  3. **新的在前**：append-only 天然是时间正序，列表页要倒序（`reverse` 而不是按 `created_at` 排序：
 *     同一次请求里写入顺序才可信，时钟回拨也不会乱）；
 *  4. `limit` 取**最新** N 条，`total` 仍是「符合过滤条件的总条数」（分页/提示「共 N 条」要用）。
 *
 * 为什么流式读（`readline`）而不是 `readFile` 一次读完：
 *  课 6 已把「traces.jsonl 会一直长」记为已知上限 —— 读侧不该给它再加一个内存上限。
 */
import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';

import type { TraceDict, TraceType } from '@/core/trace/trace_context';

export interface TraceServiceOptions {
  /** 就是 `settings.observability.trace_file`（本服务不自作主张找文件） */
  readonly traceFile: string;
}

export interface TraceListQuery {
  /** 只看某一类（`trace_type`） */
  readonly type?: TraceType;
  /** 最多返回几条（默认 50，取最新的） */
  readonly limit?: number;
  /** 关键词：匹配 `trace_id` / `meta.query` / `meta.file_path` / `meta.collection` */
  readonly query?: string;
}

export interface TraceListResult {
  readonly traces: readonly TraceDict[];
  /** 符合过滤条件的总条数（不受 limit 影响） */
  readonly total: number;
  readonly skipped_lines: number;
}

export interface TraceStats {
  readonly counts: Record<TraceType, number>;
  readonly total: number;
  readonly last_created_at: string | null;
  readonly skipped_lines: number;
}

export const DEFAULT_TRACE_LIMIT = 50;

const TRACE_TYPES: readonly TraceType[] = ['ingestion', 'query', 'evaluation'];

/**
 * 解析一行 → TraceDict；不像一条 trace 就返回 `null`（调用方记成坏行）。
 * 只做**结构存在性**校验（`trace_id` 是字符串、`trace_type` 认得、`stages` 是数组）——
 * 不做 zod 全量校验：这些是我们自己写的、且读侧要的是「别崩」而不是「严格审计」。
 */
export function parseTraceLine(line: string): TraceDict | null {
  const trimmed = line.trim();
  if (trimmed === '') {
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record['trace_id'] !== 'string' || record['trace_id'] === '') {
    return null;
  }
  if (!TRACE_TYPES.includes(record['trace_type'] as TraceType)) {
    return null;
  }
  if (!Array.isArray(record['stages'])) {
    return null;
  }
  return record as unknown as TraceDict;
}

export class TraceService {
  private readonly traceFile: string;

  constructor(options: TraceServiceOptions) {
    this.traceFile = options.traceFile;
  }

  /** 列表（新的在前，可过滤 + 截断） */
  async list(query: TraceListQuery = {}): Promise<TraceListResult> {
    const { rows, skipped } = await this.readAll();
    const keyword = query.query?.trim().toLowerCase() ?? '';
    const matched = rows.filter(
      (trace) =>
        (query.type === undefined || trace.trace_type === query.type) &&
        (keyword === '' || searchableOf(trace).includes(keyword)),
    );
    // 倒序：写盘顺序就是时间顺序（同一次请求里比 created_at 更可信）
    const newestFirst = [...matched].reverse();
    const limit = query.limit ?? DEFAULT_TRACE_LIMIT;
    return {
      traces: newestFirst.slice(0, Math.max(0, limit)),
      total: matched.length,
      skipped_lines: skipped,
    };
  }

  /** 单条（`trace_id` 精确匹配；找不到 → `null`） */
  async get(traceId: string): Promise<TraceDict | null> {
    const { rows } = await this.readAll();
    return rows.find((trace) => trace.trace_id === traceId) ?? null;
  }

  /** 总览页的「系统健康」：各类条数 + 最近一次写入时间 */
  async stats(): Promise<TraceStats> {
    const { rows, skipped } = await this.readAll();
    const counts: Record<TraceType, number> = { ingestion: 0, query: 0, evaluation: 0 };
    let lastCreatedAt: string | null = null;
    for (const trace of rows) {
      counts[trace.trace_type] += 1;
      if (typeof trace.created_at === 'string') {
        // 只比字符串（ISO8601 可字典序比较），不解析 Date：省一次解析，也不受时区影响
        if (lastCreatedAt === null || trace.created_at > lastCreatedAt) {
          lastCreatedAt = trace.created_at;
        }
      }
    }
    return { counts, total: rows.length, last_created_at: lastCreatedAt, skipped_lines: skipped };
  }

  // -------------------------------------------------------------------------

  /** 流式把整个文件读成 TraceDict[]（坏行只计数） */
  private async readAll(): Promise<{ rows: TraceDict[]; skipped: number }> {
    if (!existsSync(this.traceFile)) {
      return { rows: [], skipped: 0 };
    }
    const rows: TraceDict[] = [];
    let skipped = 0;
    const reader = createInterface({
      input: createReadStream(this.traceFile, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });
    for await (const line of reader) {
      const trace = parseTraceLine(line);
      if (trace === null) {
        if (line.trim() !== '') {
          skipped += 1;
        }
        continue;
      }
      rows.push(trace);
    }
    return { rows, skipped };
  }
}

/** 关键词匹配面：id + meta 里几个「人认得出这是哪次」的字段 */
function searchableOf(trace: TraceDict): string {
  const meta = trace.meta ?? {};
  return [trace.trace_id, meta['query'], meta['file_path'], meta['collection'], meta['test_set']]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase();
}

