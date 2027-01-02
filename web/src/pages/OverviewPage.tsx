/**
 * 页面 1 · 系统总览（DEV_SPEC 3.4.5）
 *
 * 三块内容：**可插拔组件配置卡片**（读 `settings`）+ **数据资产**（各集合文档/chunk/图片数）
 * + **系统健康**（各类 trace 条数与最近一次写入时间）。
 * 「配置卡」的数据来自 `describeConfig()` —— 它按白名单取值，所以这里**拿不到 api_key**（只能看到「已配置/未配置」）。
 */
import { Alert, Card, Col, Descriptions, Empty, Row, Spin, Statistic, Table, Tag } from 'antd';
import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';

import { api } from '../api';
import type { CollectionStats, OverviewResponse } from '../types';

export function OverviewPage(): ReactElement {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .overview()
      .then(setData)
      .catch((caught: Error) => setError(caught.message));
  }, []);

  if (error !== null) {
    return <Alert type="error" showIcon message="总览加载失败" description={error} />;
  }
  if (data === null) {
    return <Spin tip="加载中" />;
  }

  const { config, trace_stats: stats } = data;

  return (
    <>
      <Row gutter={[16, 16]}>
        {config.components.map((card) => (
          <Col xs={24} sm={12} xl={8} key={card.key}>
            <Card size="small" title={card.title} extra={<Tag color="blue">{card.provider}</Tag>}>
              {card.model === undefined ? null : (
                <div className="component-model" title={card.model}>
                  {card.model}
                </div>
              )}
              <Descriptions size="small" column={1} colon={false}>
                {card.details.map((detail) => (
                  <Descriptions.Item key={detail.label} label={detail.label}>
                    {detail.value}
                  </Descriptions.Item>
                ))}
              </Descriptions>
            </Card>
          </Col>
        ))}
      </Row>

      <Card size="small" title="数据资产" className="section-card">
        {data.collections.length === 0 ? (
          <Empty description="还没有摄取过任何文档（先跑 pnpm ingest，或在「Ingestion 管理」里触发一次）" />
        ) : (
          <Table<CollectionStats>
            size="small"
            rowKey="collection"
            pagination={false}
            dataSource={data.collections}
            columns={[
              { title: '集合', dataIndex: 'collection' },
              { title: '文档数', dataIndex: 'document_count', width: 110 },
              { title: 'chunk 数', dataIndex: 'chunk_count', width: 110 },
              { title: '图片数', dataIndex: 'image_count', width: 110 },
              { title: '最近更新', dataIndex: 'last_updated_at', width: 220 },
            ]}
          />
        )}
      </Card>

      <Row gutter={[16, 16]} className="section-card">
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="摄取 trace" value={stats.counts['ingestion'] ?? 0} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="查询 trace" value={stats.counts['query'] ?? 0} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="评估 trace" value={stats.counts['evaluation'] ?? 0} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title="坏行（已跳过）" value={stats.skipped_lines} />
          </Card>
        </Col>
      </Row>

      <Card size="small" title="运行环境" className="section-card">
        <Descriptions size="small" column={2} bordered>
          <Descriptions.Item label="向量库">
            {config.vector_store.backend} / {config.vector_store.collection_name}
          </Descriptions.Item>
          <Descriptions.Item label="落盘目录">
            {config.vector_store.persist_directory}
          </Descriptions.Item>
          <Descriptions.Item label="融合算法">
            {config.retrieval.fusion_algorithm}（k={config.retrieval.rrf_k}，dense_top_k=
            {config.retrieval.dense_top_k}，sparse_top_k={config.retrieval.sparse_top_k}）
          </Descriptions.Item>
          <Descriptions.Item label="BM25 超参">
            k1={config.retrieval.k1} / b={config.retrieval.b}
          </Descriptions.Item>
          <Descriptions.Item label="Trace">
            {config.observability.trace_enabled ? '已开启' : '已关闭'}（
            {config.observability.trace_file}，最近写入 {stats.last_created_at ?? '—'}）
          </Descriptions.Item>
          <Descriptions.Item label="日志级别">{config.observability.log_level}</Descriptions.Item>
          <Descriptions.Item label="图片描述">
            {config.ingestion.image_captioning_enabled ? '已开启' : '未开启'}
          </Descriptions.Item>
          <Descriptions.Item label="图片 / BM25 目录">
            {config.ingestion.paths['images_dir']} / {config.ingestion.paths['bm25_dir']}
          </Descriptions.Item>
        </Descriptions>
      </Card>
    </>
  );
}
