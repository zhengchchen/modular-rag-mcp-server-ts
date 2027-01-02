/**
 * 页面 6 · 评估面板（DEV_SPEC 3.4.5 / H4）
 *
 * 与 `pnpm evaluate` 走**同一个函数**（`runEvaluation`）：起任务 → 轮询 → 指标表 + 阈值判定 + 逐样本明细；
 * 下面还有**历史趋势**（读 `trace_type=evaluation` 的 trace meta 里的 `metrics` —— 课 8 切片 2 起才有）。
 */
import { Alert, App, Button, Card, Form, Input, Progress, Space, Switch, Table, Tag, Typography } from 'antd';
import type { ReactElement } from 'react';
import { useCallback, useEffect, useState } from 'react';

import { api } from '../api';
import { progressPercent, useJob } from '../lib/useJob';
import type { EvalHistoryRow } from '../types';

interface MetricRow {
  readonly metric: string;
  readonly value: number;
}

interface EvalResult {
  readonly trace_id: string;
  readonly duration_ms: number;
  readonly verdict: { readonly passed: boolean } | null;
  readonly reports: readonly { readonly backend: string; readonly metrics: readonly MetricRow[] }[];
  readonly per_query: readonly { readonly query: string; readonly matchedRank: number | null }[];
}

/** job.result 是 `unknown` → 这里窄化一次；形状不对就当没有结果 */
function asEvalResult(value: unknown): EvalResult | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  return Array.isArray((value as Record<string, unknown>)['reports']) ? (value as EvalResult) : null;
}

export function EvaluationPage(): ReactElement {
  const { message } = App.useApp();
  const { job, error: jobError, start } = useJob();
  const [collection, setCollection] = useState('');
  const [testSetPath, setTestSetPath] = useState('');
  const [useRerank, setUseRerank] = useState(true);
  const [history, setHistory] = useState<EvalHistoryRow[]>([]);

  const reloadHistory = useCallback(async () => {
    try {
      setHistory(await api.evalHistory());
    } catch {
      setHistory([]);
    }
  }, []);

  useEffect(() => {
    void reloadHistory();
  }, [reloadHistory]);

  useEffect(() => {
    if (job?.status === 'succeeded') {
      void reloadHistory();
      void message.success('评估完成');
    }
  }, [job?.status, job?.id, reloadHistory, message]);

  const result = asEvalResult(job?.result);

  return (
    <>
      <Card size="small" title="运行评估" className="section-card">
        <Form
          layout="inline"
          onFinish={() => {
            void start(() =>
              api.startEvaluate({
                ...(collection.trim() === '' ? {} : { collection: collection.trim() }),
                ...(testSetPath.trim() === '' ? {} : { testSetPath: testSetPath.trim() }),
                useRerank,
                gate: true,
              }),
            );
          }}
        >
          <Form.Item label="集合">
            <Input
              placeholder="golden"
              value={collection}
              onChange={(event) => setCollection(event.target.value)}
              style={{ width: 150 }}
            />
          </Form.Item>
          <Form.Item label="golden set">
            <Input
              placeholder="（默认 tests/fixtures/golden_test_set.json）"
              value={testSetPath}
              onChange={(event) => setTestSetPath(event.target.value)}
              style={{ width: 300 }}
            />
          </Form.Item>
          <Form.Item label="走精排">
            <Switch checked={useRerank} onChange={setUseRerank} />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" loading={job?.status === 'running'}>
              开始评估
            </Button>
          </Form.Item>
        </Form>

        {job === null ? null : (
          <div className="section-card">
            <Progress
              percent={progressPercent(job)}
              status={job.status === 'failed' ? 'exception' : job.status === 'succeeded' ? 'success' : 'active'}
            />
            <Space wrap>
              <Tag color={job.status === 'failed' ? 'red' : job.status === 'succeeded' ? 'green' : 'blue'}>
                {job.status}
              </Tag>
              {job.error === undefined ? null : <span>{job.error}</span>}
            </Space>
          </div>
        )}
        {jobError === null ? null : <Alert type="error" showIcon message="任务失败" description={jobError} />}
      </Card>
      {result === null ? null : (
        <Card size="small" title="本次结果" className="section-card">
          <Space wrap className="section-card">
            <Tag color={result.verdict === null ? 'default' : result.verdict.passed ? 'green' : 'red'}>
              {result.verdict === null ? '未做阈值判定' : result.verdict.passed ? '阈值通过' : '阈值未通过'}
            </Tag>
            <Typography.Text type="secondary">
              耗时 {(result.duration_ms / 1000).toFixed(2)} s · trace {result.trace_id}
            </Typography.Text>
          </Space>
          <Table<{ metric: string; value: number }>
            size="small"
            pagination={false}
            rowKey="metric"
            dataSource={result.reports.flatMap((report) =>
              report.metrics.map((metric) => ({
                metric: `${report.backend}.${metric.metric}`,
                value: metric.value,
              })),
            )}
            columns={[
              { title: '指标', dataIndex: 'metric' },
              { title: '值', dataIndex: 'value', width: 140, render: (value: number) => value.toFixed(4) },
            ]}
          />
          <Table<{ query: string; matchedRank: number | null }>
            className="section-card"
            size="small"
            pagination={{ pageSize: 10 }}
            rowKey="query"
            dataSource={[...result.per_query]}
            columns={[
              { title: '样本问句', dataIndex: 'query', ellipsis: true },
              {
                title: '首个命中排名',
                dataIndex: 'matchedRank',
                width: 140,
                render: (value: number | null) => (value === null ? <Tag color="red">未命中</Tag> : value),
              },
            ]}
          />
        </Card>
      )}

      <Card size="small" title={`历史趋势（最近 ${history.length} 次）`} className="section-card">
        <Table<EvalHistoryRow>
          size="small"
          rowKey="trace_id"
          pagination={{ pageSize: 10 }}
          dataSource={history}
          columns={[
            { title: '时间', dataIndex: 'created_at', width: 220 },
            { title: 'hit_rate', width: 110, render: (_: unknown, row: EvalHistoryRow) => metricOf(row, 'hit_rate') },
            { title: 'mrr', width: 110, render: (_: unknown, row: EvalHistoryRow) => metricOf(row, 'mrr') },
            { title: 'ndcg', width: 110, render: (_: unknown, row: EvalHistoryRow) => metricOf(row, 'ndcg') },
            {
              title: '集合 / 精排',
              render: (_: unknown, row: EvalHistoryRow) =>
                `${String(row.meta?.['collection'] ?? '—')} · ${row.meta?.['use_rerank'] === true ? 'rerank' : 'no-rerank'}`,
            },
            { title: 'trace_id', dataIndex: 'trace_id', ellipsis: true },
          ]}
        />
      </Card>
    </>
  );
}

/** 从 trace meta 里取一个指标值（没有就显示「—」，不编 0） */
function metricOf(row: EvalHistoryRow, name: string): string {
  const metrics = row.meta?.['metrics'];
  if (typeof metrics !== 'object' || metrics === null) {
    return '—';
  }
  const value = (metrics as Record<string, unknown>)[name];
  return typeof value === 'number' ? value.toFixed(4) : '—';
}
