/**
 * B5 · NoneReranker（「关闭精排」，`settings.rerank.backend` 的默认值）
 *
 * 它和其它后端的语义差别：**不重排、不打分**，只把上游（RRF）的顺序与分数原样带出来。
 * 契约部分（空输入 / 不丢不重 / frozen / 确定性 / 校验）由 runRerankerContract 覆盖。
 */
import { describe, expect, it } from 'vitest';

import { NoneReranker } from '@/libs/reranker/none_reranker';

import { CONTRACT_CANDIDATES, CONTRACT_QUERY, runRerankerContract } from '../fixtures/reranker';

runRerankerContract('NoneReranker（细测）', async () => new NoneReranker(), { sorted: false });

describe('B5 · NoneReranker 细节', () => {
  it('backend 名就是 settings.rerank.backend 的枚举值 none', () => {
    expect(new NoneReranker().backend).toBe('none');
  });

  it('保持输入顺序，rank 就是输入下标 + 1', async () => {
    const results = await new NoneReranker().rerank(CONTRACT_QUERY, CONTRACT_CANDIDATES);

    expect(results.map((r) => r.candidate.id)).toEqual(['c1', 'c2', 'c3']);
    expect(results.map((r) => r.rank)).toEqual([1, 2, 3]);
  });

  it('上游分数原样透传；没有 score 的候选按 0（不伪造分数）', async () => {
    const results = await new NoneReranker().rerank('问题', [
      { id: 'a', text: '甲' },
      { id: 'b', text: '乙', score: 0.42 },
    ]);

    expect(results.map((r) => r.score)).toEqual([0, 0.42]);
  });

  it('上游分数越界时夹到 [0,1]', async () => {
    const results = await new NoneReranker().rerank('问题', [
      { id: 'a', text: '甲', score: 3.5 },
      { id: 'b', text: '乙', score: -2 },
    ]);

    expect(results.map((r) => r.score)).toEqual([1, 0]);
  });

  it('返回的是新数组（不改调用方传入的数组）', async () => {
    const input = [...CONTRACT_CANDIDATES];
    const results = await new NoneReranker().rerank(CONTRACT_QUERY, input);

    expect(results).not.toBe(input);
    expect(input).toEqual([...CONTRACT_CANDIDATES]);
  });
});
