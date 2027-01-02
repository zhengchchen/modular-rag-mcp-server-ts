/**
 * 课 8 · 长任务轮询（`POST` 起任务 → 轮询 `GET /api/jobs/:id`）
 *
 * 为什么是轮询而不是 SSE：见 `src/dashboard/jobs.ts` 的说明 —— 轮询实现简单、断线无状态。
 * 这里把它包成一个 hook，两个页面（Ingestion 管理 / 评估面板）共用一份轮询逻辑。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '../api';
import type { JobSnapshot } from '../types';

const POLL_INTERVAL_MS = 800;

export interface UseJob {
  readonly job: JobSnapshot | null;
  readonly error: string | null;
  /** 传「起任务的请求」进来，拿到 job_id 后开始轮询，直到不再 running */
  readonly start: (launch: () => Promise<{ job_id: string }>) => Promise<void>;
  readonly reset: () => void;
}

export function useJob(): UseJob {
  const [job, setJob] = useState<JobSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const poll = useCallback((jobId: string) => {
    const tick = async (): Promise<void> => {
      try {
        const snapshot = await api.job(jobId);
        if (!aliveRef.current) {
          return;
        }
        setJob(snapshot);
        if (snapshot.status === 'running') {
          timerRef.current = setTimeout(() => void tick(), POLL_INTERVAL_MS);
        }
      } catch (caught) {
        if (aliveRef.current) {
          setError((caught as Error).message);
        }
      }
    };
    void tick();
  }, []);

  const start = useCallback(
    async (launch: () => Promise<{ job_id: string }>): Promise<void> => {
      setError(null);
      setJob(null);
      try {
        const { job_id: jobId } = await launch();
        poll(jobId);
      } catch (caught) {
        setError((caught as Error).message);
      }
    },
    [poll],
  );

  const reset = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    setJob(null);
    setError(null);
  }, []);

  return { job, error, start, reset };
}

/** 进度百分比（阶段内 current/total；没有事件时 0） */
export function progressPercent(job: JobSnapshot | null): number {
  const last = job?.progress.at(-1);
  if (last === undefined || last.total <= 0) {
    return job?.status === 'succeeded' ? 100 : 0;
  }
  return Math.min(100, Math.round((last.current / last.total) * 100));
}
