/**
 * 页面 4 · Ingestion 追踪（DEV_SPEC 3.4.5 / G5）
 *
 * 列表（`trace_type=ingestion`，新的在前）+ 单次详情：**阶段耗时瀑布图** + 各阶段 data（chunk 数、批数、跳过的原因…）。
 * 数据来自 `TraceService`（读 `logs/traces.jsonl`）—— 也就是说这一页看的是**真实跑过的东西**，不是造出来的。
 */
import { Card, Descriptions, Empty, Tag } from 'antd';
import type { ReactElement } from 'react';

import { TraceExplorer } from '../components/TraceExplorer';
import { formatDuration } from '../lib/trace';
import type { TraceDict } from '../types';

export function IngestionTracesPage(): ReactElement {
  return (
    <TraceExplorer
      type="ingestion"
      searchPlaceholder="按文件路径 / 集合搜索"
      renderDetail={(trace) => <IngestionDetail trace={trace} />}
    />
  );
}

function IngestionDetail({ trace }: { readonly trace: TraceDict }): ReactElement {
  const meta = trace.meta ?? {};
  return (
    <>
      <Descriptions size="small" column={2} bordered>
        <Descriptions.Item label="文件">{String(meta['file_path'] ?? '—')}</Descriptions.Item>
        <Descriptions.Item label="集合">{String(meta['collection'] ?? '—')}</Descriptions.Item>
        <Descriptions.Item label="总耗时">{formatDuration(trace.total_elapsed_ms)}</Descriptions.Item>
        <Descriptions.Item label="阶段数">{trace.stages.length}</Descriptions.Item>
      </Descriptions>

      {trace.stages.length === 0 ? (
        <Empty description="没有阶段记录" />
      ) : (
        trace.stages.map((stage, index) => (
          <Card
            key={`${stage.stage}-${index}`}
            size="small"
            className="section-card"
            title={
              <>
                {stage.stage}{' '}
                {stage.error === undefined ? (
                  <Tag color="blue">{formatDuration(stage.duration_ms)}</Tag>
                ) : (
                  <Tag color="red">失败：{stage.error}</Tag>
                )}
              </>
            }
          >
            {stage.data === undefined ? (
              <Tag>（无附加数据）</Tag>
            ) : (
              <pre className="meta-json">{JSON.stringify(stage.data, null, 2)}</pre>
            )}
          </Card>
        ))
      )}
    </>
  );
}
