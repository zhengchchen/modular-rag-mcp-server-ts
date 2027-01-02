/**
 * 课 8 · JobRegistry（长任务的「任务 + 轮询」机制）
 *
 * 为什么需要它：摄取（LLM 精炼 + 逐批 embedding）和评估（本地 7B 精排 11.6s/条）都是
 * **分钟级**操作，HTTP 请求不能挂着等。方案是「POST 起任务 → 立刻回 jobId → 前端轮询」：
 *  - 比 SSE / WebSocket 简单：断线重连不用处理，刷新页面照样能拿进度；
 *  - `on_progress`（F5）产出的事件直接 push 进 job，页面画进度条就是读它。
 *
 * 三条约定：
 *  1. **内存里的 Map**（进程重启丢历史）—— v1 够用，写进已知上限；
 *  2. 任务**只保留最近 N 个**（`MAX_JOBS`）：长期跑不涨内存；
 *  3. `start()` **不抛**：任务的失败写进 `status: 'failed'` + `error`（HTTP 层没人在等它）。
 */
import { randomUUID } from 'node:crypto';

export type JobKind = 'ingest' | 'evaluation';
export type JobStatus = 'running' | 'succeeded' | 'failed';

/** 进度事件（摄取用 F5 的 `{stage, current, total}`；评估用 `{stage: 'eval', ...}`） */
export interface JobProgressEvent {
  readonly stage: string;
  readonly current: number;
  readonly total: number;
  readonly at: string;
}

export interface JobSnapshot {
  readonly id: string;
  readonly kind: JobKind;
  readonly status: JobStatus;
  readonly created_at: string;
  readonly finished_at: string | null;
  readonly progress: readonly JobProgressEvent[];
  readonly result?: unknown;
  readonly error?: string;
}

/** 给任务体用的句柄：报进度 / 收结果 / 记失败 */
export interface JobHandle {
  readonly id: string;
  progress(event: { stage: string; current: number; total: number }): void;
}

export const MAX_JOBS = 50;

export class JobRegistry {
  private readonly jobs = new Map<string, MutableJob>();

  /**
   * 起一个后台任务（**返回初始快照，不等它跑完**）。
   * 任务体抛错 → 记 `failed`；成功 → 记 `succeeded` + result。
   */
  start(kind: JobKind, work: (handle: JobHandle) => Promise<unknown>): JobSnapshot {
    const job: MutableJob = {
      id: randomUUID(),
      kind,
      status: 'running',
      created_at: new Date().toISOString(),
      finished_at: null,
      progress: [],
    };
    this.jobs.set(job.id, job);
    this.prune();

    const handle: JobHandle = {
      id: job.id,
      progress: (event) => {
        job.progress.push({ ...event, at: new Date().toISOString() });
      },
    };

    // 故意不 await：这是「后台任务」，调用方拿 jobId 走人
    void work(handle).then(
      (result) => {
        job.result = result;
        job.status = 'succeeded';
        job.finished_at = new Date().toISOString();
      },
      (error: unknown) => {
        job.error = error instanceof Error ? error.message : String(error);
        job.status = 'failed';
        job.finished_at = new Date().toISOString();
      },
    );

    return snapshotOf(job);
  }

  get(id: string): JobSnapshot | null {
    const job = this.jobs.get(id);
    return job === undefined ? null : snapshotOf(job);
  }

  /** 最近的在前 */
  list(limit = 20): JobSnapshot[] {
    return [...this.jobs.values()]
      .slice()
      .reverse()
      .slice(0, Math.max(0, limit))
      .map(snapshotOf);
  }

  private prune(): void {
    while (this.jobs.size > MAX_JOBS) {
      const oldest = this.jobs.keys().next().value;
      if (oldest === undefined) {
        return;
      }
      this.jobs.delete(oldest);
    }
  }
}

interface MutableJob {
  readonly id: string;
  readonly kind: JobKind;
  status: JobStatus;
  readonly created_at: string;
  finished_at: string | null;
  readonly progress: JobProgressEvent[];
  result?: unknown;
  error?: string;
}

function snapshotOf(job: MutableJob): JobSnapshot {
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    created_at: job.created_at,
    finished_at: job.finished_at,
    progress: [...job.progress],
    ...(job.result === undefined ? {} : { result: job.result }),
    ...(job.error === undefined ? {} : { error: job.error }),
  };
}
