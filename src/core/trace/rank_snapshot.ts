/**
 * 课 8 · 排名快照（Dashboard「Query 追踪」页的画图数据）
 *
 * 为什么单独一个模块：四处都要它（dense / sparse / fusion / rerank），而且**截断规则
 * 与取整规则必须是同一份** —— 否则一半阶段记 20 条、一半记 10 条，页面上两栏对不齐。
 *
 * 三条约定：
 *  1. **截断到 10 条**：trace 是 append-only 的 jsonl，课 6 已把「文件一直长」记为已知上限；
 *     把全量候选（dense_top_k=20 × 2 路）塞进去等于把上限放大 4 倍；
 *  2. **保序**：快照顺序即排名顺序（排序 / 去重都是调用方的事，这里一律不动）；
 *  3. 只留 `chunk_id` + `score`（round 6 位）：正文与 metadata 绝不进 trace。
 */
export interface RankSnapshotItem {
  readonly chunk_id: string;
  readonly score: number;
}

/** 每个阶段最多记几条（dense / sparse / fusion / rerank 共用这一个数） */
export const MAX_RANK_SNAPSHOT = 10;

/** 取前 `limit` 条做成快照（空输入 → `[]`；`limit = 0` → 一条都不记） */
export function rankSnapshot(
  results: readonly { readonly chunk_id: string; readonly score: number }[],
  limit: number = MAX_RANK_SNAPSHOT,
): RankSnapshotItem[] {
  return results.slice(0, Math.max(0, limit)).map((result) => ({
    chunk_id: result.chunk_id,
    score: roundScore(result.score),
  }));
}

/** 6 位小数够画图、够人读；`0.30000000000000004` 这种浮点尾巴只会让 jsonl 变胖 */
function roundScore(score: number): number {
  return Number.isFinite(score) ? Number(score.toFixed(6)) : 0;
}
