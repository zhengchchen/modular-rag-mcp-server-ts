/**
 * 课 8 · 切片 11 · 头部「后台任务」指示器
 *
 * 为什么要有它：长任务状态搬到 `jobStore` 之后，**用户在哪个页面都能看到它还在跑**——
 * 原来进度条只活在 Ingestion 管理页的组件里，切走就看不见了（用户报的 bug）。
 * 同时把「任务完成」的 toast 从页面挪到这里：页面没挂载时也应该收到提示。
 */
import { App, Button, Progress, Space, Tag, Typography } from 'antd';
import type { ReactElement } from 'react';
import { useEffect, useRef } from 'react';

import type { JobKind } from '../lib/jobStore';
import { progressPercent, useJobStates } from '../lib/useJob';
import type { JobSnapshot } from '../types';

const KINDS: readonly JobKind[] = ['ingest', 'evaluation'];

const KIND_LABEL: Readonly<Record<JobKind, string>> = {
  ingest: '摄取',
  evaluation: '评估',
};

export function JobIndicator({
  onOpen,
}: {
  /** 点「查看」→ 由 App 决定路由（这里不认识 PageKey，避免和 App 耦合） */
  readonly onOpen: (kind: JobKind) => void;
}): ReactElement | null {
  const { message } = App.useApp();
  const states = useJobStates();
  /** 已经提示过的 `${id}:${status}`：避免每次 store 通知都重复弹 */
  const notifiedRef = useRef<Partial<Record<JobKind, string>>>({});

  useEffect(() => {
    for (const kind of KINDS) {
      const job = states[kind].job;
      if (job === null || job.status === 'running') {
        continue;
      }
      const token = `${job.id}:${job.status}`;
      if (notifiedRef.current[kind] === token) {
        continue;
      }
      notifiedRef.current[kind] = token;
      if (job.status === 'succeeded') {
        void message.success(`${KIND_LABEL[kind]}完成`);
      } else {
        void message.error(`${KIND_LABEL[kind]}失败：${job.error ?? '未知原因'}`);
      }
    }
  }, [states, message]);

  const running: { readonly kind: JobKind; readonly job: JobSnapshot }[] = [];
  for (const kind of KINDS) {
    const job = states[kind].job;
    if (job !== null && job.status === 'running') {
      running.push({ kind, job });
    }
  }
  if (running.length === 0) {
    return null;
  }

  return (
    <Space className="app-job-indicator" wrap>
      {running.map(({ kind, job }) => {
        const last = job.progress.at(-1);
        return (
          <Space key={kind} size={6}>
            <Tag color="processing">{KIND_LABEL[kind]}</Tag>
            <Progress
              percent={progressPercent(job)}
              size="small"
              showInfo={false}
              style={{ width: 88, marginBottom: 0 }}
            />
            <Typography.Text type="secondary">
              {last === undefined ? '排队中' : `${last.stage} ${last.current}/${last.total}`}
            </Typography.Text>
            <Button size="small" type="link" onClick={() => onOpen(kind)}>
              查看
            </Button>
          </Space>
        );
      })}
    </Space>
  );
}
