/**
 * 课 8 · 前端**纯函数**（瀑布图布局 / Rerank 前后对比 / 格式化）
 *
 * 为什么单独放一层：这些是页面里唯一「算错就看不出来」的地方（条画歪了、排名算反了），
 * 所以它们不碰 DOM、不碰 React —— 直接用 vitest 在 node 里单测（`tests/unit/dashboard-web-lib.test.ts`）。
 * 组件只负责把返回值画出来。
 */

/** trace 里一个 stage 的最小形状（与 `TraceStage` 对齐，但只声明页面用到的字段） */
export interface StageLike {
  readonly stage: string;
  readonly duration_ms: number;
  readonly started_ms?: number;
  readonly depth?: number;
  readonly span_id?: string;
  readonly parent_span_id?: string | null;
  readonly data?: Record<string, unknown>;
  readonly error?: string;
}

export interface WaterfallRow {
  readonly stage: string;
  readonly depth: number;
  readonly duration_ms: number;
  /** 相对 trace 起点的偏移（没给 started_ms 就用前面阶段累计，兜底） */
  readonly offset_ms: number;
  readonly left_pct: number;
  readonly width_pct: number;
  readonly error?: string;
}

/**
 * 阶段耗时 → 瀑布图行（百分比定位，宽度不够时给一个最小可见宽度）。
 *
 * `started_ms` 是课 6 F1 加的字段（`measure` 自动算）：**并行的两路**靠它才能在图上并排，
 * 只有 `duration_ms` 的话画出来是首尾相接的假象。老 trace（没有 started_ms）退化成累计偏移。
 */
export function waterfallLayout(
  stages: readonly StageLike[],
  totalMs?: number | null,
): WaterfallRow[] {
  const rows: Array<Omit<WaterfallRow, 'left_pct' | 'width_pct'>> = [];
  let cumulative = 0;
  for (const stage of stages) {
    const offset = stage.started_ms ?? cumulative;
    cumulative = Math.max(cumulative, offset + stage.duration_ms);
    rows.push({
      stage: stage.stage,
      depth: stage.depth ?? 0,
      duration_ms: stage.duration_ms,
      offset_ms: offset,
      ...(stage.error === undefined ? {} : { error: stage.error }),
    });
  }

  const span = Math.max(
    1,
    totalMs ?? 0,
    rows.reduce((max, row) => Math.max(max, row.offset_ms + row.duration_ms), 0),
  );

  return rows.map((row) => ({
    ...row,
    left_pct: clampPct((row.offset_ms / span) * 100),
    // 0ms 的阶段（同步操作）也要看得见一条细线，否则「这段到底跑没跑」看不出来
    width_pct: Math.max(0.6, clampPct((row.duration_ms / span) * 100)),
  }));
}

export type RankMovement = 'up' | 'down' | 'same' | 'new' | 'gone';

export interface RankDiffRow {
  readonly chunk_id: string;
  /** 1-based；不存在 → null */
  readonly before: number | null;
  readonly after: number | null;
  /** 正数 = 名次上升（比如第 4 名 → 第 1 名 = +3） */
  readonly delta: number | null;
  readonly movement: RankMovement;
}

/** Rerank 前后对比（排名跃升 / 下降 / 新进 / 掉出） */
export function rankDiff(
  before: readonly string[],
  after: readonly string[],
): RankDiffRow[] {
  const beforeRank = new Map(before.map((id, index) => [id, index + 1]));
  const afterRank = new Map(after.map((id, index) => [id, index + 1]));
  const ids = [...new Set([...after, ...before])];

  return ids.map((id) => {
    const beforePos = beforeRank.get(id) ?? null;
    const afterPos = afterRank.get(id) ?? null;
    const delta = beforePos !== null && afterPos !== null ? beforePos - afterPos : null;
    return {
      chunk_id: id,
      before: beforePos,
      after: afterPos,
      delta,
      movement: movementOf(beforePos, afterPos, delta),
    };
  });
}

function movementOf(
  before: number | null,
  after: number | null,
  delta: number | null,
): RankMovement {
  if (before === null && after !== null) {
    return 'new';
  }
  if (before !== null && after === null) {
    return 'gone';
  }
  if (delta === null || delta === 0) {
    return 'same';
  }
  return delta > 0 ? 'up' : 'down';
}

/** 耗时格式化：<1s 给 ms，否则给 s（保留两位） */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) {
    return '—';
  }
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

/** 列表页「这一条是什么」：优先问句 / 文件路径，再退到 trace_id */
export function traceTitleOf(trace: {
  readonly trace_id: string;
  readonly meta?: Record<string, unknown>;
}): string {
  const meta = trace.meta ?? {};
  for (const key of ['query', 'file_path', 'test_set'] as const) {
    const value = meta[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return value;
    }
  }
  return trace.trace_id;
}

/**
 * `chunk_id` → `doc_id`（课 3 C4 契约：`{doc_id}_{index:04d}_{hash8}`，doc_id 是 16 位 hex）。
 *
 * 什么时候用得上：`GET /api/chunks/resolve` 挂了 / 还没回来时，点 chunk_id 仍要能打开文档详情 ——
 * 兜底靠这个纯函数本地解析。不合契约 → `null`（调用方给可读提示，不拿整串去当 doc_id 查）。
 */
export function docIdOfChunkId(chunkId: string): string | null {
  const docId = chunkId.split('_')[0] ?? '';
  return /^[0-9a-f]{16}$/.test(docId) ? docId : null;
}

/**
 * Sparse 卡片空态文案：按 trace 里 `sparse.skip` 段的 `reason` 区分。
 *
 * 为什么不再用一句话打发：原来只有「这一路没有召回（或没有排名快照）」，
 * 分不清「没索引」「没提取到关键词」「关键词没命中」——
 * 「不限集合时稀疏路永远 0」这个真 bug 就是这么在页面上躺了很久。
 */
export function sparseEmptyText(reason: string | undefined): string {
  switch (reason) {
    case 'no_keywords':
      return '这次问句没提取到关键词（只保留长度 ≥2 的非数字词）→ 词面召回没有输入';
    case 'no_index':
      return '还没有 BM25 索引（先 pnpm ingest 建索引），或该集合没被摄取过';
    case 'no_match':
      return '索引读到了，但问句里的关键词在语料里一个都没命中';
    case 'no_store_record':
      return '倒排表命中了，但向量库里已经没有这些 chunk（可能刚被删除）';
    default:
      return '这一路没有召回（或没有排名快照）';
  }
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, value));
}
