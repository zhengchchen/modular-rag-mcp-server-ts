/**
 * 课 8 · 长任务轮询的 React 胶水（`POST` 起任务 → 轮询 `GET /api/jobs/:id`）
 *
 * **切片 11 起，状态不再放在组件里**：真正的轮询归 `jobStore`（模块单例），
 * 这里只是 `useSyncExternalStore` 的薄包装。于是「切路由」= 组件卸载，
 * 但 store 的定时器还在跑，回来时进度条原样接着（用户报的 bug 就修在这）。
 *
 * 两个页面各订阅自己的 kind：`useJob('ingest')` / `useJob('evaluation')` —— 互不串台。
 */
import { useCallback, useSyncExternalStore } from 'react';

import { api } from '../api';
import type { JobSnapshot } from '../types';
import { createJobStore, type JobKind, type JobStates, type JobStore } from './jobStore';

/** 生产用单例：轮询走 `api.job`，job_id 记在 sessionStorage（刷新也能接上） */
export const jobStore: JobStore = createJobStore({
  fetchJob: (jobId) => api.job(jobId),
  ...(typeof globalThis.sessionStorage === 'undefined'
    ? {}
    : { storage: globalThis.sessionStorage }),
});

// 页面（重新）加载：把上次没跑完的任务接上。
// 只在浏览器里跑 —— node 单测 import 本文件时不会发请求。
if (typeof window !== 'undefined') {
  void jobStore.resume();
}

export interface UseJob {
  readonly job: JobSnapshot | null;
  readonly error: string | null;
  /** 传「起任务的请求」进来，拿到 job_id 后开始轮询，直到不再 running */
  readonly start: (launch: () => Promise<{ job_id: string }>) => Promise<void>;
  readonly reset: () => void;
}

export function useJob(kind: JobKind): UseJob {
  const slot = useSyncExternalStore(jobStore.subscribe, () => jobStore.getSnapshot()[kind]);
  const start = useCallback(
    (launch: () => Promise<{ job_id: string }>): Promise<void> => jobStore.start(kind, launch),
    [kind],
  );
  const reset = useCallback((): void => jobStore.reset(kind), [kind]);

  return { job: slot.job, error: slot.error, start, reset };
}

/** 头部指示器用：两个 kind 都看（在别的页面也能知道后台在忙什么） */
export function useJobStates(): JobStates {
  return useSyncExternalStore(jobStore.subscribe, jobStore.getSnapshot);
}

/** 进度百分比（阶段内 current/total；没有事件时 0） */
export function progressPercent(job: JobSnapshot | null): number {
  const last = job?.progress.at(-1);
  if (last === undefined || last.total <= 0) {
    return job?.status === 'succeeded' ? 100 : 0;
  }
  return Math.min(100, Math.round((last.current / last.total) * 100));
}
