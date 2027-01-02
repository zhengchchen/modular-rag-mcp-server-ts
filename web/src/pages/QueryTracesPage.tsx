/**
 * 页面 5 · Query 追踪（DEV_SPEC 3.4.5 / G6）
 *
 * 三块对比（都靠课 8 切片 2 补的**排名快照** —— 只有耗时没有顺序的话这页没东西可看）：
 *  1. **Dense vs Sparse**：`dense.query.top` 与 `sparse.score.top` 并排（各自的量纲，别混着比分数）；
 *  2. **Rerank 前后**：`fusion.top`（before）vs `rerank.rank.after`（after）→ 升降 / 新进 / 掉出；
 *  3. 回退时（`rerank.rank` 有 error）明确标出来：那次的「最终顺序」其实是融合顺序。
 *
 * 补丁（这一版新增）：
 *  - 快照里只有 `chunk_id`（课 8 契约：正文不进 append-only 的 jsonl）→ 用
 *    `GET /api/chunks/resolve?ids=…` **一次**反查出文件名，表格里显示 `file_path`；
 *  - 点 `chunk_id` → 右侧抽屉看**所在文档**的详情（与数据浏览器同一个组件），
 *    并高亮 / 滚到本次命中的那一块。
 */
import { Alert, Card, Col, Descriptions, Empty, Row, Table, Tag, Typography } from 'antd';
import type { ReactElement } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { api } from '../api';
import { DocumentDetailDrawer } from '../components/DocumentDetailDrawer';
import { RankDiffTable } from '../components/RankDiffTable';
import { TraceExplorer } from '../components/TraceExplorer';
import { docIdOfChunkId, sparseEmptyText } from '../lib/trace';
import type { ChunkRef, DocumentDetail, TraceDict, TraceStage } from '../types';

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

/**
 * `chunk_id` 列表 → `Map<chunk_id, ChunkRef>`（**一条 trace 只发一次请求**）。
 *
 * 三个决定：
 *  1. key 用「去重排序后的 id 串」→ 同一 trace 重渲染不重复请求，切 trace 才重查；
 *  2. **失败静默降级成空 Map**：反查挂了只是文件名显示「未知来源」，不能把整页 trace 打崩；
 *  3. 卸载 / 切 trace 时用 cancelled 丢掉迟到的响应（同 jobStore 的 generation 守卫思路）。
 */
function useChunkRefs(ids: readonly string[]): Map<string, ChunkRef> {
  const [refs, setRefs] = useState<Map<string, ChunkRef>>(new Map());
  const key = useMemo(() => [...new Set(ids)].sort().join(','), [ids]);

  useEffect(() => {
    if (key === '') {
      setRefs(new Map());
      return;
    }
    let cancelled = false;
    api
      .resolveChunks(key.split(','))
      .then((rows) => {
        if (!cancelled) {
          setRefs(new Map(rows.map((row) => [row.chunk_id, row])));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRefs(new Map());
        }
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  return refs;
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

  // 三段快照里的 chunk_id 一次性反查文件名（去重在 hook 里做）
  const allIds = useMemo(
    () => [...dense, ...sparse, ...fusion, ...after].map((item) => item.chunk_id),
    [dense, sparse, fusion, after],
  );
  const refs = useChunkRefs(allIds);

  // 抽屉：detail 为 null = 关着；highlightChunkId = 本次命中的那一块
  const [detail, setDetail] = useState<DocumentDetail | null>(null);
  const [highlightChunkId, setHighlightChunkId] = useState<string | undefined>(undefined);
  const [detailError, setDetailError] = useState<string | null>(null);

  const openDocument = useCallback(
    (chunkId: string) => {
      setDetailError(null);
      // 反查结果优先（带 collection：同一个文件被多个集合装过时才不会取错）
      const ref = refs.get(chunkId);
      const docId = ref === undefined || ref.doc_id === '' ? docIdOfChunkId(chunkId) : ref.doc_id;
      if (docId === null) {
        setDetailError(`chunk_id 不合契约（应是「16 位 hex 的 doc_id + _ + 序号 + _ + 哈希」），查不到来源文档：${chunkId}`);
        return;
      }
      api
        .documentDetail(docId, ref?.collection ?? undefined)
        .then((loaded) => {
          setDetail(loaded);
          setHighlightChunkId(chunkId);
        })
        .catch((caught: Error) => setDetailError(caught.message));
    },
    [refs],
  );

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

      {detailError === null ? null : (
        <Alert
          className="section-card"
          type="error"
          showIcon
          message="打不开文档详情"
          description={detailError}
        />
      )}

      <Row gutter={[16, 16]} className="section-card">
        <Col xs={24} lg={12}>
          <Card size="small" title={`Dense 召回（${dense.length}）`}>
            <SnapshotTable items={dense} refs={refs} onSelect={openDocument} />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title={`Sparse / BM25 召回（${sparse.length}）`}>
            <SnapshotTable
              items={sparse}
              refs={refs}
              onSelect={openDocument}
              emptyText={sparseEmpty}
              hint={sparseHint}
            />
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
          <RankDiffTable
            before={fusion.map((item) => item.chunk_id)}
            after={after.map((item) => item.chunk_id)}
            fileOf={(chunkId) => refs.get(chunkId)?.file_path ?? null}
            onSelect={openDocument}
          />
        )}
      </Card>

      <DocumentDetailDrawer
        detail={detail}
        highlightChunkId={highlightChunkId}
        onClose={() => setDetail(null)}
      />
    </>
  );
}

function SnapshotTable({
  items,
  refs,
  onSelect,
  emptyText,
  hint,
}: {
  readonly items: readonly SnapshotItem[];
  readonly refs: ReadonlyMap<string, ChunkRef>;
  readonly onSelect: (chunkId: string) => void;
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
          {
            title: '文件',
            dataIndex: 'chunk_id',
            ellipsis: true,
            render: (chunkId: string) => {
              const file = refs.get(chunkId)?.file_path ?? null;
              return file === null ? (
                <Typography.Text type="secondary">未知来源</Typography.Text>
              ) : (
                <span title={file}>{file}</span>
              );
            },
          },
          {
            title: 'chunk_id',
            dataIndex: 'chunk_id',
            ellipsis: true,
            render: (value: string) => (
              <Typography.Link title="查看所在文档的详情（右侧抽屉）" onClick={() => onSelect(value)}>
                {value}
              </Typography.Link>
            ),
          },
          {
            title: '分数',
            dataIndex: 'score',
            width: 96,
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
