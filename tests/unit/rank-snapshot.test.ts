/**
 * 课 8 · 排名快照（Dashboard「Query 追踪」页的画图数据）
 *
 * 为什么需要它：课 6 的 stage data 只有**计数**（`candidates` / `id_count` / `filtered`），
 * 页面上「Dense vs Sparse 并列对比」「Rerank 前后排名变化」需要的是**顺序 + 分数**。
 *
 * 三条约定：
 *  1. **截断**：最多 `MAX_RANK_SNAPSHOT`（10）条 —— trace 是 append-only 的 jsonl，全量塞进去
 *     会让一行涨到几百 KB（课 6 已把「文件一直长」记为已知上限，不能再放大它）；
 *  2. **保序**：快照的顺序就是排名顺序（不能排序、不能去重）；
 *  3. 分数保留 6 位小数（`1.0000000000000002` 这种浮点尾巴对画图没意义，对体积有害）。
 */
import { describe, expect, it } from 'vitest';

import { MAX_RANK_SNAPSHOT, rankSnapshot } from '@/core/trace/rank_snapshot';

function rows(count: number): Array<{ chunk_id: string; score: number }> {
  return Array.from({ length: count }, (_, index) => ({
    chunk_id: `c${index + 1}`,
    score: 1 - index * 0.01,
  }));
}

describe('课 8 · rankSnapshot', () => {
  it('保序：输出顺序就是排名顺序（chunk_id + score 都在）', () => {
    const snapshot = rankSnapshot([
      { chunk_id: 'b', score: 0.9 },
      { chunk_id: 'a', score: 0.8 },
      { chunk_id: 'c', score: 0.7 },
    ]);

    expect(snapshot).toEqual([
      { chunk_id: 'b', score: 0.9 },
      { chunk_id: 'a', score: 0.8 },
      { chunk_id: 'c', score: 0.7 },
    ]);
  });

  it(`截断到 ${MAX_RANK_SNAPSHOT} 条（多出来的直接丢，不报错）`, () => {
    const snapshot = rankSnapshot(rows(25));

    expect(snapshot).toHaveLength(MAX_RANK_SNAPSHOT);
    expect(snapshot[0]?.chunk_id).toBe('c1');
    expect(snapshot.at(-1)?.chunk_id).toBe(`c${MAX_RANK_SNAPSHOT}`);
  });

  it('limit 可覆盖（传 0 → 空数组：真的「一条都不记」）', () => {
    expect(rankSnapshot(rows(3), 2).map((item) => item.chunk_id)).toEqual(['c1', 'c2']);
    expect(rankSnapshot(rows(3), 0)).toEqual([]);
  });

  it('空输入 → []（不报错）', () => {
    expect(rankSnapshot([])).toEqual([]);
  });

  it('分数保留 6 位小数（浮点尾巴不进 jsonl）', () => {
    const [item] = rankSnapshot([{ chunk_id: 'a', score: 0.1 + 0.2 }]);

    expect(item?.score).toBe(0.3);
  });

  it('只取 chunk_id 与 score，不把正文 / metadata 抄进 trace（体积）', () => {
    const [item] = rankSnapshot([
      { chunk_id: 'a', score: 1, text: '很长的正文'.repeat(100), metadata: { k: 'v' } } as never,
    ]);

    expect(Object.keys(item ?? {}).sort()).toEqual(['chunk_id', 'score']);
  });
});
