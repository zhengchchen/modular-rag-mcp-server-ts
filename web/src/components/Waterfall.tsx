/**
 * 课 8 · 瀑布图（纯展示组件）
 *
 * 为什么手写而不是引图表库：图就是「一行一个绝对定位的色块」，
 * `left%` / `width%` 由 `lib/trace.ts` 的纯函数算好（有单测）。
 * 引一个 chart 库要 300KB+，而这里要表达的东西只要 40 行 CSS。
 *
 * 视觉约定：
 *  - `depth` 决定缩进（父子 span 一眼看出层级）；
 *  - 出错的阶段标红（`error` 在 trace 里是有的，别藏起来）。
 */
import { Empty, Tooltip } from 'antd';
import type { ReactElement } from 'react';

import { formatDuration, waterfallLayout, type StageLike } from '../lib/trace';

interface WaterfallProps {
  readonly stages: readonly StageLike[];
  readonly totalMs?: number | null;
}

export function Waterfall({ stages, totalMs }: WaterfallProps): ReactElement {
  const rows = waterfallLayout(stages, totalMs);
  if (rows.length === 0) {
    return <Empty description="这次运行没有阶段记录" />;
  }

  return (
    <div className="waterfall">
      {rows.map((row, index) => (
        <div className="waterfall-row" key={`${row.stage}-${index}`}>
          <div className="waterfall-label" style={{ paddingLeft: `${row.depth * 14}px` }}>
            <Tooltip title={row.error === undefined ? undefined : row.error}>
              <span className={row.error === undefined ? '' : 'waterfall-error'}>
                {row.error === undefined ? row.stage : `${row.stage} ⚠`}
              </span>
            </Tooltip>
          </div>
          <div className="waterfall-track">
            <div
              className={row.error === undefined ? 'waterfall-bar' : 'waterfall-bar waterfall-bar-error'}
              style={{ left: `${row.left_pct}%`, width: `${row.width_pct}%` }}
            />
          </div>
          <div className="waterfall-duration">{formatDuration(row.duration_ms)}</div>
        </div>
      ))}
    </div>
  );
}
