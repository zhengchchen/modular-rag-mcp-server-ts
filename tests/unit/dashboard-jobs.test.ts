/**
 * 课 8 · JobRegistry（长任务的「任务 + 轮询」）
 *
 * 三条约定（`tests/unit/dashboard-jobs.test.ts` 钉住）：
 *  1. `start()` **立刻返回**（不等任务跑完）—— 否则 HTTP 请求会挂几分钟；
 *  2. 进度事件按顺序累积（页面画进度条就是读它）；
 *  3. 任务体抛错 → `status: 'failed'` + `error`，**不会变成 unhandled rejection**。
 */
import { describe, expect, it } from 'vitest';

import { JobRegistry, MAX_JOBS } from '@/dashboard/jobs';

const tick = async (ms = 0): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms));

describe('课 8 · JobRegistry', () => {
  it('start() 立刻返回 running 快照（不等任务体跑完）', async () => {
    const jobs = new JobRegistry();
    let finished = false;

    const snapshot = jobs.start('ingest', async () => {
      await tick(10);
      finished = true;
    });

    expect(snapshot.status).toBe('running');
    expect(finished).toBe(false);
    expect(snapshot.finished_at).toBeNull();
  });

  it('进度事件按顺序累积，跑完后状态变 succeeded 并带 result', async () => {
    const jobs = new JobRegistry();

    const { id } = jobs.start('ingest', async (handle) => {
      handle.progress({ stage: 'load', current: 0, total: 1 });
      handle.progress({ stage: 'load', current: 1, total: 1 });
      return { chunk_count: 3 };
    });
    await tick();

    const job = jobs.get(id);
    expect(job?.status).toBe('succeeded');
    expect(job?.progress.map((event) => [event.stage, event.current])).toEqual([
      ['load', 0],
      ['load', 1],
    ]);
    expect(job?.result).toEqual({ chunk_count: 3 });
    expect(typeof job?.finished_at).toBe('string');
  });

  it('任务体抛错 → failed + error（不是 unhandled rejection）', async () => {
    const jobs = new JobRegistry();

    const { id } = jobs.start('evaluation', async () => {
      throw new Error('golden set 读不到');
    });
    await tick();

    const job = jobs.get(id);
    expect(job?.status).toBe('failed');
    expect(job?.error).toContain('golden set 读不到');
  });

  it('get() 找不到 → null；list() 最近的在前', async () => {
    const jobs = new JobRegistry();
    jobs.start('ingest', async () => 1);
    const second = jobs.start('ingest', async () => 2);
    await tick();

    expect(jobs.get('nope')).toBeNull();
    expect(jobs.list()[0]?.id).toBe(second.id);
  });

  it(`只保留最近 ${MAX_JOBS} 个（长期跑不涨内存）`, () => {
    const jobs = new JobRegistry();

    for (let index = 0; index < MAX_JOBS + 5; index += 1) {
      jobs.start('ingest', async () => index);
    }

    expect(jobs.list(1000)).toHaveLength(MAX_JOBS);
  });
});
