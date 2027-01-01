/**
 * B5 · BaseReranker 契约（三个后端跑**同一份**契约函数）
 *
 * `runRerankerContract` 在 `tests/fixtures/reranker.ts`：
 *  - NoneReranker：sorted=false（不重排，透传上游分数）
 *  - LLMReranker：sorted=true（Fake LLM 固定返回 → 断言可预测）
 *  - CrossEncoderReranker：sorted=true（注入 Fake scorer）
 *
 * 另外补基类共享校验（validateCandidates / clamp01）与「抽象类不能 new」守卫。
 */
import { describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import type { ChatMessage, ChatOptions, ChatResponse } from '@/libs/llm/base_llm';
import { BaseLLM } from '@/libs/llm/base_llm';
import { BaseReranker, clamp01 } from '@/libs/reranker/base_reranker';
import { CrossEncoderReranker } from '@/libs/reranker/cross_encoder_reranker';
import { LLMReranker } from '@/libs/reranker/llm_reranker';
import { NoneReranker } from '@/libs/reranker/none_reranker';

import { runRerankerContract } from '../fixtures/reranker';

/** 固定回答的 Fake LLM（契约候选固定 → 固定分数即可） */
class CannedLLM extends BaseLLM {
  readonly provider = 'canned';
  readonly model = 'canned-model';

  override async chat(_messages: readonly ChatMessage[], _options?: ChatOptions): Promise<ChatResponse> {
    return {
      content: JSON.stringify({
        ranking: [
          { id: 'c1', score: 9 },
          { id: 'c3', score: 7 },
          { id: 'c2', score: 2 },
        ],
      }),
      model: this.model,
    };
  }
}

const PROMPT = '为每个候选片段给出 0-10 的相关度分数。';

runRerankerContract('NoneReranker', async () => new NoneReranker(), { sorted: false });

runRerankerContract(
  'LLMReranker（Fake LLM）',
  async () => new LLMReranker({ llm: new CannedLLM(), promptTemplate: PROMPT }),
  { sorted: true },
);

runRerankerContract(
  'CrossEncoderReranker（Fake scorer）',
  async () =>
    new CrossEncoderReranker({
      scorer: async (_query, texts) => texts.map((text) => (text.includes('苹果') ? 3 : -3)),
    }),
  { sorted: true },
);

describe('B5 · BaseReranker 基类共享件', () => {
  it('抽象类不能被 new（由 tsc 守）', () => {
    const attempt = (): unknown => {
      // @ts-expect-error BaseReranker 是抽象类，不能直接实例化
      return new BaseReranker();
    };
    expect(typeof attempt).toBe('function');
  });

  it('候选 id 为空 → LibsError（消息指出第几个）', async () => {
    const reranker = new NoneReranker();
    await expect(reranker.rerank('问题', [{ id: '  ', text: '甲' }])).rejects.toThrow(
      /第 0 个候选的 id 为空/,
    );
  });

  it('空 text → LibsError（消息带 id）', async () => {
    const reranker = new NoneReranker();
    await expect(reranker.rerank('问题', [{ id: 'a', text: ' \n ' }])).rejects.toThrow(
      /候选 "a" 的 text 为空/,
    );
  });

  it('重复 id → LibsError', async () => {
    const reranker = new NoneReranker();
    await expect(
      reranker.rerank('问题', [
        { id: 'dup', text: '甲' },
        { id: 'dup', text: '乙' },
      ]),
    ).rejects.toThrow(LibsError);
  });

  it('clamp01：越界 / NaN 都夹到 [0,1]', () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);
    expect(clamp01(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clamp01(0.5)).toBe(0.5);
  });
});
