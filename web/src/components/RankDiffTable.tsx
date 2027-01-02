/**
 * 课 8 · Rerank 前后排名对比表（纯展示组件）
 *
 * 数据来自 trace 里的 `fusion.top`（before）与 `rerank.rank.after`（after）——
 * 这两个字段是课 8 切片 2 补的「排名快照」；没有它们这页只能看到耗时，看不到「谁被捞上来了」。
 */
import { Empty, Table, Tag } from 'antd';
import type { ReactElement } from 'react';

import { rankDiff, type RankDiffRow } from '../lib/trace';

interface RankDiffTableProps {
  readonly before: readonly string[];
  readonly after: readonly string[];
}

const MOVEMENT: Record<RankDiffRow['movement'], { color: string; text: string }> = {
  up: { color: 'green', text: '↑ 上升' },
  down: { color: 'red', text: '↓ 下降' },
  same: { color: 'default', text: '= 不变' },
  new: { color: 'blue', text: '＋ 新进' },
  gone: { color: 'orange', text: '－ 掉出' },
};

export function RankDiffTable({ before, after }: RankDiffTableProps): ReactElement {
  const rows = rankDiff(before, after);
  if (rows.length === 0) {
    return <Empty description="没有排名快照（这条 trace 早于课 8，或两条路都空）" />;
  }

  return (
    <Table<RankDiffRow>
      size="small"
      pagination={false}
      rowKey="chunk_id"
      dataSource={rows}
      columns={[
        {
          title: 'chunk_id',
          dataIndex: 'chunk_id',
          ellipsis: true,
        },
        { title: '融合排名', dataIndex: 'before', width: 100, render: (value: number | null) => value ?? '—' },
        { title: '精排排名', dataIndex: 'after', width: 100, render: (value: number | null) => value ?? '—' },
        {
          title: '变化',
          dataIndex: 'delta',
          width: 100,
          render: (_: unknown, row) => (row.delta === null ? '—' : row.delta > 0 ? `+${row.delta}` : String(row.delta)),
        },
        {
          title: '结论',
          dataIndex: 'movement',
          width: 110,
          render: (movement: RankDiffRow['movement']) => (
            <Tag color={MOVEMENT[movement].color}>{MOVEMENT[movement].text}</Tag>
          ),
        },
      ]}
    />
  );
}
