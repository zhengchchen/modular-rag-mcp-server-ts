/**
 * 课 8 · 切片 11 · 长任务状态**跨路由不丢**（模块级 store）
 *
 * ## 为什么要有这一层
 * 原来的 `useJob()` 把 job 存在组件自己的 `useState` 里 → 切到别的路由页面组件卸载 →
 * **状态没了、轮询也停了**，回来一看进度条是空的（用户报的 bug）。
 * 根因是「任务的生命周期」≠「组件的生命周期」：一个摄取任务可能跑 30s，
 * 这期间用户完全可能去看 Query 追踪再回来。
 *
 * ## 做法
 * 把「谁在轮询、现在跑到哪」搬到**模块单例**（跟 React 生命周期解耦），组件只订阅：
 * `useSyncExternalStore(jobStore.subscribe, () => jobStore.getSnapshot()[kind])`。
 * 不引 zustand/redux —— 需求只有「一个可变的 job 快照 + 通知」，40 行足够。
 *
 * 两个附带好处：
 *  - `sessionStorage` 记住 job_id → **刷新页面**也能接上还在跑的任务（服务端 job 表在内存里，只要服务没重启就在）；
 *  - 任务完成时可以在任意页面提示（头部指示器负责 toast）。
 *
 * ## 两个坑（都有测试钉住）
 *  - `getSnapshot()` 必须**引用稳定**（否则 `useSyncExternalStore` 会死循环）；
 *  - 重新起任务后，旧任务**迟到的响应**不能覆盖新状态（generation 守卫）。
 */
import type { JobSnapshot } from '../types';

export type JobKind = JobSnapshot['kind'];

export interface JobSlot {
  readonly job: JobSnapshot | null;
  readonly error: string | null;
}

export type JobStates = Readonly<Record<JobKind, JobSlot>>;

/** 轮询间隔：和后端 `JobRegistry` 的进度上报节奏对齐（800ms 一轮，和课 8 切片 7 一致） */
export const DEFAULT_POLL_INTERVAL_MS = 800;

/** 存储 job_id 的 key（一个 kind 一个槽，摄取与评估互不干扰） */
export function jobStorageKey(kind: JobKind): string {
  return `rag.dashboard.job.${kind}`;
}

/** 只用得到这三个方法 → 方便测试注入内存版 */
export interface JobStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface JobStoreDeps {
  /** 通常是 `api.job(id)`；测试注入假的 */
  readonly fetchJob: (jobId: string) => Promise<JobSnapshot>;
  /** 通常是 `sessionStorage`；node 环境传 undefined */
  readonly storage?: JobStorage;
  readonly intervalMs?: number;
}

export interface JobStore {
  /** 稳定引用：只有真变了才会是新对象（`useSyncExternalStore` 的前提） */
  getSnapshot(): JobStates;
  subscribe(listener: () => void): () => void;
  /** 传「起任务的请求」，拿到 job_id 后开始轮询 */
  start(kind: JobKind, launch: () => Promise<{ job_id: string }>): Promise<void>;
  reset(kind: JobKind): void;
  /** 页面（重新）加载后调用：把上次没跑完的任务接上 */
  resume(): Promise<void>;
}

const KINDS: readonly JobKind[] = ['ingest', 'evaluation'];
const EMPTY_SLOT: JobSlot = { job: null, error: null };
const EMPTY_STATES: JobStates = { ingest: EMPTY_SLOT, evaluation: EMPTY_SLOT };

export function createJobStore(deps: JobStoreDeps): JobStore {
  const intervalMs = deps.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const storage = deps.storage;
  const listeners = new Set<() => void>();
  const timers = new Map<JobKind, ReturnType<typeof setTimeout>>();
  /** 每个 kind 的「第几次任务」——用来丢弃旧任务的迟到响应 */
  const generations = new Map<JobKind, number>();
  let states: JobStates = EMPTY_STATES;

  const generationOf = (kind: JobKind): number => generations.get(kind) ?? 0;

  const setSlot = (kind: JobKind, slot: JobSlot): void => {
    // 整个 record 换新对象，但**另一个 kind 的槽位保持原引用** → 另一个页面不会白重渲染
    states = { ...states, [kind]: slot };
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const bump = (kind: JobKind): number => {
    const next = generationOf(kind) + 1;
    generations.set(kind, next);
    return next;
  };

  const stopTimer = (kind: JobKind): void => {
    const timer = timers.get(kind);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(kind);
    }
  };

  const schedule = (kind: JobKind, jobId: string, generation: number): void => {
    timers.set(
      kind,
      setTimeout(() => void refresh(kind, jobId, generation), intervalMs),
    );
  };

  const refresh = async (kind: JobKind, jobId: string, generation: number): Promise<void> => {
    try {
      const snapshot = await deps.fetchJob(jobId);
      if (generationOf(kind) !== generation) {
        return; // 任务被换掉 / 被 reset 了 → 迟到的响应直接丢
      }
      setSlot(kind, { job: snapshot, error: null });
      if (snapshot.status === 'running') {
        schedule(kind, jobId, generation);
      }
    } catch (caught) {
      if (generationOf(kind) !== generation) {
        return;
      }
      setSlot(kind, { job: states[kind].job, error: (caught as Error).message });
    }
  };

  const start = async (
    kind: JobKind,
    launch: () => Promise<{ job_id: string }>,
  ): Promise<void> => {
    stopTimer(kind);
    const generation = bump(kind);
    setSlot(kind, EMPTY_SLOT);
    try {
      const { job_id: jobId } = await launch();
      if (generationOf(kind) !== generation) {
        return;
      }
      storage?.setItem(jobStorageKey(kind), jobId);
      await refresh(kind, jobId, generation);
    } catch (caught) {
      if (generationOf(kind) !== generation) {
        return;
      }
      setSlot(kind, { job: null, error: (caught as Error).message });
    }
  };

  const reset = (kind: JobKind): void => {
    stopTimer(kind);
    bump(kind);
    storage?.removeItem(jobStorageKey(kind));
    setSlot(kind, EMPTY_SLOT);
  };

  const resume = async (): Promise<void> => {
    if (storage === undefined) {
      return;
    }
    await Promise.all(
      KINDS.map(async (kind) => {
        const jobId = storage.getItem(jobStorageKey(kind));
        if (jobId === null || jobId === '') {
          return;
        }
        const generation = bump(kind);
        try {
          const snapshot = await deps.fetchJob(jobId);
          if (generationOf(kind) !== generation) {
            return;
          }
          if (snapshot.status !== 'running') {
            // 早跑完了 → 不显示陈旧结果（否则会弹一次假「摄取完成」）
            storage.removeItem(jobStorageKey(kind));
            return;
          }
          setSlot(kind, { job: snapshot, error: null });
          schedule(kind, jobId, generation);
        } catch {
          // 服务端重启过 → 这个 job 不存在了：静默清掉，不弹错误
          storage.removeItem(jobStorageKey(kind));
        }
      }),
    );
  };

  return {
    getSnapshot: () => states,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start,
    reset,
    resume,
  };
}
