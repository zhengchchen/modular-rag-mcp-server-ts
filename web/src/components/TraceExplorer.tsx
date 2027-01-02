/**
 * 课 8 · Trace 列表 + 详情（页面 4/5 共用的骨架）
 *
 * 两个追踪页的差别只有「详情里画什么」，所以列表/搜索/选中这段只写一份：
 * `type` 决定读哪一类 trace（`trace_type`），`renderDetail` 决定选中之后画什么。
 */
import { Alert, Button, Card, Empty, Input, Space, Table, Tag, Typography } from 'antd';
import type { ReactElement } from 'react';
import { useCallback, useEffect, useState } from 'react';

import { api } from '../api';
import { formatDuration, traceTitleOf } from '../lib/trace';
import type { TraceDict } from '../types';
import { Waterfall } from './Waterfall';

export interface TraceExplorerProps {
  readonly type: 'ingestion' | 'query' | 'evaluation';
  readonly renderDetail: (trace: TraceDict) => ReactElement;
  readonly searchPlaceholder: string;
}

export function TraceExplorer({
  type,
  renderDetail,
  searchPlaceholder,
}: TraceExplorerProps): ReactElement {
  const [keyword, setKeyword] = useState('');
  const [traces, setTraces] = useState<TraceDict[]>([]);
  const [total, setTotal] = useState(0);
  const [skipped, setSkipped] = useState(0);
  const [selected, setSelected] = useState<TraceDict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async (q?: string) => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.traces({ type, limit: 50, q: q ?? '' });
      setTraces([...result.traces]);
      setTotal(result.total);
      setSkipped(result.skipped_lines);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setLoading(false);
    }
  }, [type]);

  useEffect(() => {
    void reload('');
  }, [reload]);

  return (
    <>
      <Card size="small" className="section-card">
        <Space wrap>
          <Input.Search
            allowClear
            placeholder={searchPlaceholder}
            style={{ width: 360 }}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onSearch={(value) => void reload(value)}
          />
          <Button onClick={() => void reload(keyword)} loading={loading}>
            刷新
          </Button>
          <Typography.Text type="secondary">
            共 {total} 条{skipped > 0 ? `（另有 ${skipped} 行坏数据已跳过）` : ''}
          </Typography.Text>
        </Space>
      </Card>

      {error === null ? null : <Alert type="error" showIcon message="加载失败" description={error} />}

      <Card size="small" className="section-card">
        {traces.length === 0 ? (
          <Empty description="还没有这一类 trace（跑一次 pnpm query / pnpm ingest 就会出现）" />
        ) : (
          <Table<TraceDict>
            size="small"
            rowKey="trace_id"
            dataSource={traces}
            loading={loading}
            pagination={{ pageSize: 10 }}
            onRow={(record) => ({ onClick: () => setSelected(record) })}
            columns={[
              { title: '是什么', dataIndex: 'trace_id', ellipsis: true, render: (_: unknown, row: TraceDict) => traceTitleOf(row) },
              { title: '时间', dataIndex: 'created_at', width: 220 },
              {
                title: '耗时',
                dataIndex: 'total_elapsed_ms',
                width: 110,
                render: (value: number | null) => formatDuration(value),
              },
              {
                title: '状态',
                width: 110,
                render: (_: unknown, row: TraceDict) =>
                  row.finished_at === null ? <Tag color="orange">未结束</Tag> : <Tag color="green">完成</Tag>,
              },
              {
                title: '阶段数',
                width: 90,
                render: (_: unknown, row: TraceDict) => row.stages.length,
              },
            ]}
          />
        )}
      </Card>

      {selected === null ? null : (
        <Card
          size="small"
          className="section-card"
          title={`详情 · ${traceTitleOf(selected)}`}
          extra={<Button size="small" onClick={() => setSelected(null)}>收起</Button>}
        >
          <Typography.Paragraph type="secondary" copyable={{ text: selected.trace_id }}>
            trace_id: {selected.trace_id}
          </Typography.Paragraph>
          <Typography.Title level={5}>耗时瀑布图</Typography.Title>
          <Waterfall stages={selected.stages} totalMs={selected.total_elapsed_ms} />
          <Typography.Title level={5} className="section-card">
            阶段详情
          </Typography.Title>
          {renderDetail(selected)}
        </Card>
      )}
    </>
  );
}
