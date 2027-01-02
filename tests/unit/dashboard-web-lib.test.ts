/**
 * 课 8 · Dashboard 前端的纯函数（瀑布图布局 / Rerank 前后对比 / 格式化）
 *
 * 为什么这些要单测而不是「手点一下页面」：页面上的两个地方最容易**静默算错**——
 *  - 瀑布图：并行的 dense/sparse 画成首尾相接（等于没展示并行）；
 *  - Rerank 对比：名次升降算反（`after - before` 还是 `before - after`）。
 * 这两处错了页面照样能打开，只有断言能抓住。
 */
import { describe, expect, it } from 'vitest';

import {
  docIdOfChunkId,
  formatDuration,
  rankDiff,
  sparseEmptyText,
  traceTitleOf,
  waterfallLayout,
} from '../../web/src/lib/trace';

describe('课 8 · 前端 · waterfallLayout', () => {
  it('用 started_ms 定位：并行的两路左边界相同（不是首尾相接）', () => {
    const rows = waterfallLayout(
      [
        { stage: 'hybrid.recall', duration_ms: 300, started_ms: 0 },
        { stage: 'dense.query', duration_ms: 280, started_ms: 10 },
        { stage: 'sparse.score', duration_ms: 40, started_ms: 10 },
      ],
      400,
    );

    const dense = rows.find((row) => row.stage === 'dense.query');
    const sparse = rows.find((row) => row.stage === 'sparse.score');
    expect(dense?.left_pct).toBeCloseTo(2.5, 5); // 10 / 400
    expect(sparse?.left_pct).toBeCloseTo(2.5, 5);
    expect(sparse?.offset_ms).toBe(10);
  });

  it('没有 started_ms 的老 trace → 退化成累计偏移（不崩、不出现 NaN）', () => {
    const rows = waterfallLayout([
      { stage: 'load', duration_ms: 100 },
      { stage: 'split', duration_ms: 50 },
    ]);

    expect(rows.map((row) => row.offset_ms)).toEqual([0, 100]);
    expect(rows.every((row) => Number.isFinite(row.left_pct))).toBe(true);
  });

  it('0ms 的阶段也看得见（最小 0.6% 宽），且宽度不超过 100%', () => {
    const rows = waterfallLayout([{ stage: 'fusion', duration_ms: 0, started_ms: 0 }], 1000);

    expect(rows[0]?.width_pct).toBe(0.6);
    expect(rows.every((row) => row.width_pct <= 100 && row.left_pct <= 100)).toBe(true);
  });

  it('把 depth 与 error 带出来（页面要缩进 + 标红）', () => {
    const rows = waterfallLayout(
      [{ stage: 'rerank.rank', duration_ms: 5, started_ms: 0, depth: 1, error: '超时回退' }],
      10,
    );

    expect(rows[0]).toMatchObject({ depth: 1, error: '超时回退' });
  });

  it('空 stages → 空数组（不除零）', () => {
    expect(waterfallLayout([], 0)).toEqual([]);
  });
});

describe('课 8 · 前端 · rankDiff（Rerank 前后排名对比）', () => {
  it('名次上升是正数（第 4 名 → 第 1 名 = +3）', () => {
    const rows = rankDiff(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c']);

    expect(rows.find((row) => row.chunk_id === 'd')).toEqual({
      chunk_id: 'd',
      before: 4,
      after: 1,
      delta: 3,
      movement: 'up',
    });
  });

  it('名次下降是负数；没变是 same', () => {
    const rows = rankDiff(['a', 'b'], ['b', 'a']);

    expect(rows.find((row) => row.chunk_id === 'a')).toMatchObject({
      delta: -1,
      movement: 'down',
    });
    expect(rankDiff(['a'], ['a'])[0]).toMatchObject({ delta: 0, movement: 'same' });
  });

  it('只出现在 after 里 → new；只在 before 里 → gone（delta 为 null）', () => {
    const rows = rankDiff(['a'], ['b']);

    expect(rows.find((row) => row.chunk_id === 'b')).toMatchObject({
      before: null,
      after: 1,
      delta: null,
      movement: 'new',
    });
    expect(rows.find((row) => row.chunk_id === 'a')).toMatchObject({
      before: 1,
      after: null,
      delta: null,
      movement: 'gone',
    });
  });

  it('空 after（rerank 全挂）不会编出名次：全是 gone', () => {
    const rows = rankDiff(['a', 'b'], []);

    expect(rows.map((row) => row.movement)).toEqual(['gone', 'gone']);
    expect(rows.every((row) => row.after === null)).toBe(true);
  });
});

describe('课 8 · 前端 · 格式化与标题', () => {
  it('formatDuration：<1s 给 ms，否则给 s；空值给「—」', () => {
    expect(formatDuration(340)).toBe('340 ms');
    expect(formatDuration(1500)).toBe('1.50 s');
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(undefined)).toBe('—');
  });

  it('traceTitleOf：优先问句，其次文件路径，再退 trace_id', () => {
    expect(traceTitleOf({ trace_id: 't1', meta: { query: '混合检索怎么融合' } })).toBe(
      '混合检索怎么融合',
    );
    expect(traceTitleOf({ trace_id: 't2', meta: { file_path: 'docs/a.md' } })).toBe('docs/a.md');
    expect(traceTitleOf({ trace_id: 't3' })).toBe('t3');
    expect(traceTitleOf({ trace_id: 't4', meta: { query: '   ' } })).toBe('t4');
  });
});

describe('课 8 补丁 · 前端 · sparseEmptyText（稀疏路空态不再一句话打发）', () => {
  it('四种原因各有各的文案（能一眼看出该去修什么）', () => {
    const texts = [
      sparseEmptyText('no_keywords'),
      sparseEmptyText('no_index'),
      sparseEmptyText('no_match'),
      sparseEmptyText('no_store_record'),
    ];
    expect(new Set(texts).size).toBe(4);
    expect(sparseEmptyText('no_keywords')).toContain('没提取到关键词');
    expect(sparseEmptyText('no_index')).toContain('pnpm ingest');
    expect(sparseEmptyText('no_match')).toContain('没命中');
    expect(sparseEmptyText('no_store_record')).toContain('向量库');
  });

  it('没有 reason（老 trace / 未知取值）→ 退到原来的兜底文案，不显示 undefined', () => {
    expect(sparseEmptyText(undefined)).toContain('没有召回');
    expect(sparseEmptyText('something-new')).toContain('没有召回');
    expect(sparseEmptyText(undefined)).not.toContain('undefined');
  });
});

describe('课 8 补丁 · 前端 · docIdOfChunkId（反查挂了也能开详情）', () => {
  it('从 chunk_id 头 16 位 hex 取 doc_id', () => {
    expect(docIdOfChunkId('aaaa1111bbbb2222_0000_deadbeef')).toBe('aaaa1111bbbb2222');
    expect(docIdOfChunkId('0bbb1f4bec865856_0010_3cb85c9e')).toBe('0bbb1f4bec865856');
  });

  it('不合契约（长度不对 / 不是 hex / 空串）→ null，不拿整串去当 doc_id 查', () => {
    expect(docIdOfChunkId('c1')).toBeNull();
    expect(docIdOfChunkId('')).toBeNull();
    expect(docIdOfChunkId('ZZZZ1111bbbb2222_0000_deadbeef')).toBeNull();
    expect(docIdOfChunkId('aaaa1111bbbb222_0000_deadbeef')).toBeNull(); // 15 位
  });
});
