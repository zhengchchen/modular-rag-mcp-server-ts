/**
 * 课 8 · 切片 11 · 长任务状态跨路由不丢（`web/src/lib/jobStore.ts`）
 *
 * 原来的 bug：`useJob()` 把 job 存在**组件自己的 useState** 里，切到别的路由 →
 * 组件卸载 → 状态没了、轮询也停了 → 回来进度条是空的。
 *
 * 修法：把「谁在轮询、现在跑到哪」搬到**模块级 store**（跟组件生命周期解耦），
 * 组件只订阅它（`useSyncExternalStore`）。附带两个好处：
 *  - 页面刷新也能接上还在跑的任务（job_id 存 sessionStorage）；
 *  - 任务完成时不管用户在哪个页面都能提示（头部指示器负责 toast）。
 *
 * 这里测的是 store 本身（node 环境 + 假定时器，不需要浏览器）。
 */
import { describe, expect, it, vi } from 'vitest';

import { createJobStore, jobStorageKey } from '../../web/src/lib/jobStore';
import type { JobSnapshot } from '../../web/src/types';

function snapshot(overrides: Partial<JobSnapshot> = {}): JobSnapshot {
  return {
    id: 'job-1',
    kind: 'ingest',
    status: 'running',
    created_at: '2027-01-02T00:00:00.000Z',
    finished_at: null,
    progress: [],
    ...overrides,
  };
}

/** 内存版 sessionStorage（接口只用得到这三个方法） */
function memoryStorage(initial: Record<string, string> = {}): {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
  readonly dump: () => Record<string, string>;
} {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    dump: () => Object.fromEntries(map),
  };
}

describe('课 8 · 切片 11 · jobStore 基本流程', () => {
  it('start 后 job 进 store（立刻拉一次），并按间隔继续轮询', async () => {
    vi.useFakeTimers();
    const fetchJob = vi.fn(async () => snapshot());
    const store = createJobStore({ fetchJob, intervalMs: 100 });

    await store.start('ingest', async () => ({ job_id: 'job-1' }));
    expect(store.getSnapshot().ingest.job?.id).toBe('job-1');
    expect(fetchJob).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(250);
    expect(fetchJob).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('状态变成 succeeded → 停止轮询（不再空转）', async () => {
    vi.useFakeTimers();
    let call = 0;
    const fetchJob = vi.fn(async () => {
      call += 1;
      return call < 2
        ? snapshot()
        : snapshot({ status: 'succeeded', finished_at: '2027-01-02T00:00:01.000Z' });
    });
    const store = createJobStore({ fetchJob, intervalMs: 100 });

    await store.start('ingest', async () => ({ job_id: 'job-1' }));
    await vi.advanceTimersByTimeAsync(100);
    expect(store.getSnapshot().ingest.job?.status).toBe('succeeded');

    await vi.advanceTimersByTimeAsync(500);
    expect(fetchJob).toHaveBeenCalledTimes(2); // 停住了
    vi.useRealTimers();
  });

  it('fetchJob 抛错 → error 有值且停止轮询；launch 抛错 → 不开始轮询', async () => {
    vi.useFakeTimers();
    const failing = createJobStore({
      fetchJob: async () => {
        throw new Error('接口 500');
      },
      intervalMs: 100,
    });

    await failing.start('ingest', async () => ({ job_id: 'job-1' }));
    expect(failing.getSnapshot().ingest.error).toBe('接口 500');

    await vi.advanceTimersByTimeAsync(300);
    expect(failing.getSnapshot().ingest.error).toBe('接口 500');

    const fetchJob = vi.fn(async () => snapshot());
    const broken = createJobStore({ fetchJob, intervalMs: 100 });
    await broken.start('ingest', async () => {
      throw new Error('起任务就失败');
    });
    expect(broken.getSnapshot().ingest.error).toBe('起任务就失败');
    await vi.advanceTimersByTimeAsync(300);
    expect(fetchJob).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('课 8 · 切片 11 · jobStore 引用稳定（useSyncExternalStore 的前提）', () => {
  it('没变化时 getSnapshot() 返回同一个对象；一个 kind 变化不影响另一个 kind 的引用', async () => {
    const store = createJobStore({ fetchJob: async () => snapshot({ status: 'succeeded' }) });
    const before = store.getSnapshot();

    expect(store.getSnapshot()).toBe(before);

    await store.start('ingest', async () => ({ job_id: 'job-1' }));
    const after = store.getSnapshot();

    expect(after).not.toBe(before);
    expect(after.evaluation).toBe(before.evaluation); // 评估页不会白重渲染
  });

  it('状态变化会通知订阅者；取消订阅后不再收到', async () => {
    const store = createJobStore({ fetchJob: async () => snapshot({ status: 'succeeded' }) });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    await store.start('ingest', async () => ({ job_id: 'job-1' }));
    expect(listener).toHaveBeenCalled();

    unsubscribe();
    const calls = listener.mock.calls.length;
    store.reset('ingest');
    expect(listener.mock.calls.length).toBe(calls);
  });
});

describe('课 8 · 切片 11 · jobStore 竞态与清理', () => {
  it('重新起任务后，旧任务迟到的响应不会覆盖新状态（generation 守卫）', async () => {
    let release: ((value: JobSnapshot) => void) | undefined;
    const slow = new Promise<JobSnapshot>((resolve) => {
      release = resolve;
    });
    // 按 **jobId** 区分（不是按调用次序）：job-1 的响应故意挂着，job-2 立刻返回
    const store = createJobStore({
      fetchJob: (jobId) =>
        jobId === 'job-1' ? slow : Promise.resolve(snapshot({ id: 'job-2' })),
      intervalMs: 100,
    });

    const firstStart = store.start('ingest', async () => ({ job_id: 'job-1' }));
    // 一个宏任务：确保 start#1 已经走到 refresh（fetch job-1 已发出、挂在 slow 上）
    await new Promise((resolve) => setTimeout(resolve, 0));
    await store.start('ingest', async () => ({ job_id: 'job-2' }));
    expect(store.getSnapshot().ingest.job?.id).toBe('job-2');

    release?.(snapshot({ id: 'job-1', status: 'succeeded' }));
    await firstStart;

    expect(store.getSnapshot().ingest.job?.id).toBe('job-2'); // 没被旧响应覆盖
    store.reset('ingest');
  });

  it('旧任务还在 launch 阶段就被新任务顶掉 → 旧任务根本不会去 fetch（不浪费请求）', async () => {
    const fetchJob = vi.fn(async (jobId: string) => snapshot({ id: jobId }));
    const store = createJobStore({ fetchJob });

    const firstStart = store.start('ingest', async () => ({ job_id: 'job-1' }));
    await store.start('ingest', async () => ({ job_id: 'job-2' }));
    await firstStart;

    expect(fetchJob.mock.calls.map(([jobId]) => jobId)).toEqual(['job-2']);
    store.reset('ingest');
  });

  it('reset 清状态 + 清定时器 + 删掉 sessionStorage 里的 job_id', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const fetchJob = vi.fn(async () => snapshot());
    const store = createJobStore({ fetchJob, storage, intervalMs: 100 });

    await store.start('ingest', async () => ({ job_id: 'job-1' }));
    expect(storage.dump()[jobStorageKey('ingest')]).toBe('job-1');

    store.reset('ingest');
    expect(store.getSnapshot().ingest).toEqual({ job: null, error: null });
    expect(storage.dump()[jobStorageKey('ingest')]).toBeUndefined();

    const calls = fetchJob.mock.calls.length;
    await vi.advanceTimersByTimeAsync(400);
    expect(fetchJob.mock.calls.length).toBe(calls);
    vi.useRealTimers();
  });
});

describe('课 8 · 切片 11 · jobStore 刷新后恢复（sessionStorage）', () => {
  it('storage 里的任务还在跑 → 自动接上（不用重新点按钮）', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage({ [jobStorageKey('ingest')]: 'job-7' });
    const fetchJob = vi.fn(async () => snapshot({ id: 'job-7' }));
    const store = createJobStore({ fetchJob, storage, intervalMs: 100 });

    await store.resume();
    expect(store.getSnapshot().ingest.job?.id).toBe('job-7');

    await vi.advanceTimersByTimeAsync(200);
    expect(fetchJob.mock.calls.length).toBeGreaterThan(1); // 接着轮询
    store.reset('ingest');
    vi.useRealTimers();
  });

  it('任务早就结束了 → 不显示陈旧结果，直接把 key 清掉', async () => {
    const storage = memoryStorage({ [jobStorageKey('ingest')]: 'job-7' });
    const store = createJobStore({
      fetchJob: async () => snapshot({ id: 'job-7', status: 'succeeded' }),
      storage,
    });

    await store.resume();

    expect(store.getSnapshot().ingest.job).toBeNull();
    expect(storage.dump()[jobStorageKey('ingest')]).toBeUndefined();
  });

  it('服务端已经没这个 job（重启过）→ 静默清掉，不报错吓人', async () => {
    const storage = memoryStorage({ [jobStorageKey('evaluation')]: 'job-9' });
    const store = createJobStore({
      fetchJob: async () => {
        throw new Error('没有这个任务');
      },
      storage,
    });

    await store.resume();

    expect(store.getSnapshot().evaluation).toEqual({ job: null, error: null });
    expect(storage.dump()[jobStorageKey('evaluation')]).toBeUndefined();
  });

  it('没有 storage（比如 node 环境）也能正常跑', async () => {
    const store = createJobStore({ fetchJob: async () => snapshot({ status: 'succeeded' }) });

    await store.resume();
    await store.start('ingest', async () => ({ job_id: 'job-1' }));

    expect(store.getSnapshot().ingest.job?.id).toBe('job-1');
  });
});

