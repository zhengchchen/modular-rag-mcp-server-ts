/**
 * 课 4 · D6 CoreReranker（DEV_SPEC D6 / 行 2747-2754）
 *
 * Core 层对 `libs.reranker` 的编排，只做三件事：
 *  1. 把 `RetrievalResult[]` 投影成 `RerankCandidate[]`（`chunk_id` → `id`），调后端；
 *  2. **截断 `top_k`** —— libs 层契约第 2 条是「只排序不截断」，截断归这儿（`settings.rerank.top_k`）；
 *  3. **失败 / 超时回退融合排序**，并打上 `fallback: true` + 原因。
 *
 * 为什么回退必须显式标记（而不是悄悄用原顺序）：
 *  用户看到的是同一条结果，但「这是精排还是融合」决定了它可信到什么程度；
 *  没有标记的话，线上后端挂了三天也没人知道。所以返回的是
 *  `{results, fallback, fallback_reason?, backend}` 而不是裸数组。
 *
 * 为什么超时也要算回退：LLM rerank 是**串在用户请求路径上**的一跳，
 * 它慢 30 秒就等于整个检索慢 30 秒；宁可给融合排序，也别把请求挂死。
 * （`settings.rerank` 目前只有 backend / model / top_k —— 没有 timeout 字段，
 *   所以 `timeoutMs` 是构造参数，由调用方按场景给；不给就完全依赖后端自己的超时。）
 */
import { describe, expect, it } from 'vitest';

import { CoreReranker, DEFAULT_RERANK_TOP_K } from '@/core/query_engine/reranker';
import { TraceContext } from '@/core/trace/trace_context';
import type { RetrievalResult } from '@/core/types';
import { LibsError } from '@/libs/errors';
import {
  BaseReranker,
  type RerankCandidate,
  type RerankResult,
} from '@/libs/reranker/base_reranker';
import { NoneReranker } from '@/libs/reranker/none_reranker';

/** 融合后的三条候选（RRF 分数都很小，量纲和 rerank 的 [0,1] 完全不同） */
function fused(): RetrievalResult[] {
  return [
    { chunk_id: 'a', score: 2 / 61, text: 'a 的正文', metadata: { collection: 'docs', doc_type: 'md' } },
    { chunk_id: 'b', score: 1 / 62, text: 'b 的正文', metadata: { collection: 'docs', doc_type: 'md' } },
    { chunk_id: 'c', score: 1 / 63, text: 'c 的正文', metadata: { collection: 'docs', doc_type: 'pdf' } },
  ];
}

/** 按给定分数排序的替身（走基类的 `toRanked`，与真后端同一套排序口径） */
class ScoringReranker extends BaseReranker {
  readonly backend = 'scoring';
  calls = 0;

  constructor(private readonly scores: readonly number[]) {
    super();
  }

  override async rerank(
    _query: string,
    candidates: readonly RerankCandidate[],
  ): Promise<RerankResult[]> {
    this.validateCandidates(candidates);
    this.calls += 1;
    return this.toRanked(candidates, this.scores);
  }
}

/** 永远抛错的后端（模拟 401 / 429 / 模型没下） */
class ThrowingReranker extends BaseReranker {
  readonly backend = 'boom';

  override async rerank(): Promise<RerankResult[]> {
    throw new LibsError('后端 500：rate limited');
  }
}

/** 永远不 resolve 的后端（模拟「慢到等于挂了」） */
class HangingReranker extends BaseReranker {
  readonly backend = 'hanging';

  override async rerank(): Promise<RerankResult[]> {
    return await new Promise<RerankResult[]>(() => {
      /* 永不 settle */
    });
  }
}

/** 返回「不认识的 id」的后端（说明后端和候选集不同源 → 结果不可信） */
class GhostReranker extends BaseReranker {
  readonly backend = 'ghost';

  override async rerank(): Promise<RerankResult[]> {
    return [{ candidate: { id: 'ghost', text: '我没有在这批候选里' }, score: 1, rank: 1 }];
  }
}

const ids = (results: readonly RetrievalResult[]): string[] => results.map((item) => item.chunk_id);

describe('课 4 · D6 CoreReranker', () => {
  it('正常重排：按后端分数重排 + 分数换成后端的（[0,1]）', async () => {
    const backend = new ScoringReranker([0.2, 0.5, 0.9]); // a→0.2 / b→0.5 / c→0.9
    const reranker = new CoreReranker({ reranker: backend, topK: 3 });

    const outcome = await reranker.rerank('怎么融合两路', fused());

    expect(outcome.fallback).toBe(false);
    expect(outcome.backend).toBe('scoring');
    expect(ids(outcome.results)).toEqual(['c', 'b', 'a']);
    expect(outcome.results.map((item) => item.score)).toEqual([0.9, 0.5, 0.2]);
    expect(backend.calls).toBe(1);
  });

  it('截断 top_k 在 Core 层做（libs 层只排序不截断）', async () => {
    const reranker = new CoreReranker({ reranker: new ScoringReranker([0.2, 0.5, 0.9]), topK: 2 });

    const outcome = await reranker.rerank('怎么融合两路', fused());

    expect(ids(outcome.results)).toEqual(['c', 'b']);
  });

  it('调用时可以覆盖 top_k（默认取 settings.rerank.top_k）', async () => {
    const reranker = new CoreReranker({ reranker: new NoneReranker(), topK: 3 });

    const outcome = await reranker.rerank('问题', fused(), { topK: 1 });

    expect(ids(outcome.results)).toEqual(['a']);
  });

  it('默认 top_k = DEFAULT_RERANK_TOP_K（= settings 的默认 5）', async () => {
    expect(DEFAULT_RERANK_TOP_K).toBe(5);
    const reranker = new CoreReranker({ reranker: new NoneReranker() });

    const outcome = await reranker.rerank('问题', fused());

    expect(outcome.results).toHaveLength(3); // 候选只有 3 条 → 全给
  });

  it('后端抛错 → 回退融合排序，fallback=true 且带原因（结果不受影响）', async () => {
    const reranker = new CoreReranker({ reranker: new ThrowingReranker(), topK: 2 });

    const outcome = await reranker.rerank('怎么融合两路', fused());

    expect(outcome.fallback).toBe(true);
    expect(outcome.fallback_reason).toContain('rate limited');
    expect(outcome.backend).toBe('boom');
    expect(ids(outcome.results)).toEqual(['a', 'b']); // 融合顺序的前 2 条
    expect(outcome.results[0]?.text).toBe('a 的正文');
  });

  it('后端超时 → 同样回退，且不会一直挂着', async () => {
    const reranker = new CoreReranker({
      reranker: new HangingReranker(),
      topK: 3,
      timeoutMs: 20,
    });

    const outcome = await reranker.rerank('怎么融合两路', fused());

    expect(outcome.fallback).toBe(true);
    expect(outcome.fallback_reason).toContain('超时');
    expect(ids(outcome.results)).toEqual(['a', 'b', 'c']);
  });

  it('后端返回不认识的 id → 视为异常并回退（不让「不同源」的结果流出去）', async () => {
    const reranker = new CoreReranker({ reranker: new GhostReranker(), topK: 3 });

    const outcome = await reranker.rerank('怎么融合两路', fused());

    expect(outcome.fallback).toBe(true);
    expect(outcome.fallback_reason).toContain('ghost');
    expect(ids(outcome.results)).toEqual(['a', 'b', 'c']);
  });

  it('backend=none（默认配置）→ 顺序不变、分数沿用融合分数、不算 fallback', async () => {
    const candidates = fused();
    const reranker = new CoreReranker({ reranker: new NoneReranker(), topK: 3 });

    const outcome = await reranker.rerank('问题', candidates);

    expect(outcome.fallback).toBe(false);
    expect(outcome.backend).toBe('none');
    expect(ids(outcome.results)).toEqual(ids(candidates));
    expect(outcome.results.map((item) => item.score)).toEqual(candidates.map((item) => item.score));
  });

  it('空候选 → 立即返回 []，一次后端调用都不发', async () => {
    const backend = new ScoringReranker([]);
    const reranker = new CoreReranker({ reranker: backend, topK: 5 });

    const outcome = await reranker.rerank('问题', []);

    expect(outcome.results).toEqual([]);
    expect(outcome.fallback).toBe(false);
    expect(backend.calls).toBe(0);
  });

  it('不丢不重：输出的 chunk_id 集合 == 输入集合（截断前）', async () => {
    const reranker = new CoreReranker({ reranker: new ScoringReranker([0.2, 0.5, 0.9]), topK: 99 });

    const outcome = await reranker.rerank('问题', fused());

    expect([...ids(outcome.results)].sort()).toEqual(['a', 'b', 'c']);
  });

  it('metadata / text 原样带回（只换 score 与顺序）', async () => {
    const reranker = new CoreReranker({ reranker: new ScoringReranker([0.2, 0.5, 0.9]), topK: 3 });

    const outcome = await reranker.rerank('问题', fused());
    const top = outcome.results[0];

    expect(top?.chunk_id).toBe('c');
    expect(top?.text).toBe('c 的正文');
    expect(top?.metadata).toEqual({ collection: 'docs', doc_type: 'pdf' });
  });

  it('topK 非法（0 / 负数 / 小数）→ LibsError', async () => {
    expect(() => new CoreReranker({ reranker: new NoneReranker(), topK: 0 })).toThrow(LibsError);
    const reranker = new CoreReranker({ reranker: new NoneReranker(), topK: 2 });
    await expect(reranker.rerank('问题', fused(), { topK: 1.5 })).rejects.toThrow(LibsError);
  });

  it('确定性：同样输入跑两次，结果一致', async () => {
    const reranker = new CoreReranker({ reranker: new ScoringReranker([0.2, 0.5, 0.9]), topK: 3 });

    const first = await reranker.rerank('问题', fused());
    const second = await reranker.rerank('问题', fused());

    expect(ids(first.results)).toEqual(ids(second.results));
  });

  it('trace：留下 rerank.rank 段（带 backend 与候选数）', async () => {
    const trace = new TraceContext({ traceType: 'query' });
    const reranker = new CoreReranker({ reranker: new ScoringReranker([0.2, 0.5, 0.9]), topK: 3 });

    await reranker.rerank('问题', fused(), { trace });
    const section = trace.toDict().stages.find((stage) => stage.stage === 'rerank.rank');

    expect(section?.data?.['backend']).toBe('scoring');
    expect(section?.data?.['candidates']).toBe(3);
  });

  it('课 8 · trace：before / after 排名快照（「Rerank 到底改了谁的排名」有据可查）', async () => {
    const trace = new TraceContext({ traceType: 'query' });
    const reranker = new CoreReranker({ reranker: new ScoringReranker([0.2, 0.5, 0.9]), topK: 3 });

    const outcome = await reranker.rerank('问题', fused(), { trace });
    const section = trace.toDict().stages.find((stage) => stage.stage === 'rerank.rank');

    // before = 融合顺序（a,b,c）；after = 精排后（分数高的 c 排第一）
    const round6 = (value: number): number => Number(value.toFixed(6));
    expect(section?.data?.['before']).toEqual([
      { chunk_id: 'a', score: round6(2 / 61) },
      { chunk_id: 'b', score: round6(1 / 62) },
      { chunk_id: 'c', score: round6(1 / 63) },
    ]);
    expect(section?.data?.['after']).toEqual([
      { chunk_id: 'c', score: 0.9 },
      { chunk_id: 'b', score: 0.5 },
      { chunk_id: 'a', score: 0.2 },
    ]);
    expect(outcome.results.map((result) => result.chunk_id)).toEqual(['c', 'b', 'a']);
  });

  it('课 8 · 回退时不留 after（没精排就没排名；builder 抛错不调 → 整段 data 都没有，同课 6 契约）', async () => {
    const trace = new TraceContext({ traceType: 'query' });
    const reranker = new CoreReranker({ reranker: new ThrowingReranker(), topK: 3 });

    const outcome = await reranker.rerank('问题', fused(), { trace });
    const section = trace.toDict().stages.find((stage) => stage.stage === 'rerank.rank');

    expect(outcome.fallback).toBe(true);
    expect(section?.data).toBeUndefined(); // 不留半截假数据（页面用 fusion.top 当 before）
    expect(section?.error).toContain('rate limited');
  });
});
