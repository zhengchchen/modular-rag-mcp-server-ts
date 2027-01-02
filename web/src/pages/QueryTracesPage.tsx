/**
 * 页面 5 · Query 追踪（DEV_SPEC 3.4.5 / G6）
 *
 * 三块对比（都靠课 8 切片 2 补的**排名快照** —— 只有耗时没有顺序的话这页没东西可看）：
 *  1. **Dense vs Sparse**：`dense.query.top` 与 `sparse.score.top` 并排（各自的量纲，别混着比分数）；
 *  2. **Rerank 前后**：`fusion.top`（before）vs `rerank.rank.after`（after）→ 升降 / 新进 / 掉出；
 *  3. 回退时（`rerank.rank` 有 error）明确标出来：那次的「最终顺序」其实是融合顺序。
 */
import { Alert, Card, Col, Descriptions, Empty, Row, Table, Tag, Typography } from 'antd';
import type { ReactElement } from 'react';

import { RankDiffTable } from '../components/RankDiffTable';
import { TraceExplorer } from '../components/TraceExplorer';
import { sparseEmptyText } from '../lib/trace';
import type { TraceDict, TraceStage } from '../types';

interface SnapshotItem {
  readonly chunk_id: string;
  readonly score: number;
}

/** 从 stage.data.top（或 before/after）里安全读快照 */
function readSnapshot(stage: TraceStage | undefined, key: string): SnapshotItem[] {
  const raw = stage?.data?.[key];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((item) => {
    if (typeof item !== 'object' || item === null) {
      return [];
    }
    const record = item as Record<string, unknown>;
    return typeof record['chunk_id'] === 'string' && typeof record['score'] === 'number'
      ? [{ chunk_id: record['chunk_id'], score: record['score'] }]
      : [];
  });
}

function stageOf(trace: TraceDict, name: string): TraceStage | undefined {
  return trace.stages.find((stage) => stage.stage === name);
}

export function QueryTracesPage(): ReactElement {
  return (
    <TraceExplorer
      type="query"
      searchPlaceholder="按问句 / trace_id 搜索"
      renderDetail={(trace) => <QueryDetail trace={trace} />}
    />
  );
}

function QueryDetail({ trace }: { readonly trace: TraceDict }): ReactElement {
  const meta = trace.meta ?? {};
  const dense = readSnapshot(stageOf(trace, 'dense.query'), 'top');
  const sparseStage = stageOf(trace, 'sparse.score');
  const sparse = readSnapshot(sparseStage, 'top');
  const fusion = readSnapshot(stageOf(trace, 'fusion'), 'top');
  const rerankStage = stageOf(trace, 'rerank.rank');
  const after = readSnapshot(rerankStage, 'after');

  // 这一路空着时**为什么**空（`sparse.skip` 段的 reason）—— 不再是一句「没有召回」打发
  const sparseSkipReason = stageOf(trace, 'sparse.skip')?.data?.['reason'];
  const sparseEmpty = sparseEmptyText(
    typeof sparseSkipReason === 'string' ? sparseSkipReason : undefined,
  );
  // 不限集合时是跨集合「名次合并」出来的分（≠ BM25 分，别跟 dense 分数比大小）
  const sparseHint =
    sparseStage?.data?.['merged_by'] === 'rrf-rank'
      ? `跨 ${String(sparseStage.data?.['collection_count'] ?? '?')} 个集合按名次合并（RRF，k=${String(sparseStage.data?.['rrf_k'] ?? '?')}）→ 这里的分数不是 BM25 分，不能与 Dense 分数比大小`
      : undefined;

  return (
    <>
      <Descriptions size="small" column={2} bordered>
        <Descriptions.Item label="问句">{String(meta['query'] ?? '—')}</Descriptions.Item>
        <Descriptions.Item label="集合">{String(meta['collection'] ?? '（不限）')}</Descriptions.Item>
        <Descriptions.Item label="top_k">{String(meta['top_k'] ?? '—')}</Descriptions.Item>
        <Descriptions.Item label="精排后端">{String(meta['rerank_backend'] ?? '—')}</Descriptions.Item>
      </Descriptions>

      {meta['fallback'] === true ? (
        <Alert
          className="section-card"
          type="warning"
          showIcon
          message="这次精排回退了"
          description="顺序来自融合结果，不是 rerank 后端给的 —— 结果可信度要打折扣看"
        />
      ) : null}

      <Row gutter={[16, 16]} className="section-card">
        <Col xs={24} lg={12}>
          <Card size="small" title={`Dense 召回（${dense.length}）`}>
            <SnapshotTable items={dense} />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title={`Sparse / BM25 召回（${sparse.length}）`}>
            <SnapshotTable items={sparse} emptyText={sparseEmpty} hint={sparseHint} />
          </Card>
        </Col>
      </Row>

      <Card size="small" title="Rerank 前后排名变化" className="section-card">
        {rerankStage?.error === undefined ? null : (
          <Alert type="warning" showIcon message={`精排失败：${rerankStage.error}`} className="section-card" />
        )}
        {fusion.length === 0 && after.length === 0 ? (
          <Empty description="没有排名快照（这条 trace 早于课 8）" />
        ) : (
          <RankDiffTable before={fusion.map((item) => item.chunk_id)} after={after.map((item) => item.chunk_id)} />
        )}
      </Card>
    </>
  );
}

function SnapshotTable({
  items,
  emptyText,
  hint,
}: {
  readonly items: readonly SnapshotItem[];
  readonly emptyText?: string;
  readonly hint?: string | undefined;
}): ReactElement {
  if (items.length === 0) {
    return <Empty description={emptyText ?? '这一路没有召回（或没有排名快照）'} />;
  }
  return (
    <>
      <Table<SnapshotItem>
        size="small"
        pagination={false}
        rowKey="chunk_id"
        dataSource={[...items]}
        columns={[
          { title: '#', width: 46, render: (_: unknown, __: SnapshotItem, index: number) => index + 1 },
          { title: 'chunk_id', dataIndex: 'chunk_id', ellipsis: true },
          {
            title: '分数',
            dataIndex: 'score',
            width: 110,
            render: (value: number) => (
              <Tag color="geekblue">{Number.isInteger(value) ? value : value.toFixed(4)}</Tag>
            ),
          },
        ]}
      />
      {hint === undefined ? null : (
        <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
          {hint}
        </Typography.Paragraph>
      )}
    </>
  );
}
