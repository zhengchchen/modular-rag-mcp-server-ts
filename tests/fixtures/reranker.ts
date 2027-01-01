/**
 * Reranker 契约测试夹具
 *
 * 一份 `runRerankerContract()`，三个实现（none / llm / cross_encoder）都跑它 ——
 * 和 VectorStore 那边同样的思路：**契约只写一次**，实现差异由各自的测试文件补。
 *
 * 两个注意点：
 *  1. 固定候选的 `score` 特意**不是降序**（0.9 / 0.4 / 0.7），
 *     这样才能区分「none 保持输入顺序」和「打分型后端按分数重排」；
 *  2. 「空候选集不调用后端」这条，靠调用方传进来的 **会抛错的 Fake LLM / Fake scorer** 来证明
 *     （被调用了测试就炸）。
 */
import { describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import { BaseReranker, type RerankCandidate } from '@/libs/reranker/base_reranker';

export const CONTRACT_QUERY = '苹果有什么营养';

export const CONTRACT_CANDIDATES: readonly RerankCandidate[] = [
  { id: 'c1', text: '苹果富含维生素和膳食纤维', score: 0.9 },
  { id: 'c2', text: '香蕉的种植方法与气候要求', score: 0.4 },
  { id: 'c3', text: '苹果派的烘焙步骤与温度', score: 0.7 },
];

export type RerankerFactory = () => Promise<BaseReranker>;

export interface RerankerContractOptions {
  /** 打分型后端（llm / cross_encoder）= true；none = false */
  readonly sorted: boolean;
}

export function runRerankerContract(
  label: string,
  makeReranker: RerankerFactory,
  options: RerankerContractOptions,
): void {
  describe(`Reranker 契约 · ${label}`, () => {
    it('契约 1：空候选集 → 返回 [] 且不调用后端', async () => {
      const reranker = await makeReranker();

      expect(await reranker.rerank(CONTRACT_QUERY, [])).toEqual([]);
    });

    it('契约 2：不丢不重，rank 从 1 连续编号', async () => {
      const reranker = await makeReranker();

      const results = await reranker.rerank(CONTRACT_QUERY, CONTRACT_CANDIDATES);

      expect(results).toHaveLength(CONTRACT_CANDIDATES.length);
      expect(results.map((r) => r.candidate.id).sort()).toEqual(['c1', 'c2', 'c3']);
      expect(results.map((r) => r.rank)).toEqual([1, 2, 3]);
    });

    it('契约 3：分数归一化到 [0,1]', async () => {
      const reranker = await makeReranker();

      const results = await reranker.rerank(CONTRACT_QUERY, CONTRACT_CANDIDATES);

      for (const result of results) {
        expect(result.score).toBeGreaterThanOrEqual(0);
        expect(result.score).toBeLessThanOrEqual(1);
      }
    });

    it('契约 4：不原地修改调用方传进来的数组（frozen 断言）', async () => {
      const reranker = await makeReranker();
      const frozen = Object.freeze(CONTRACT_CANDIDATES.map((c) => Object.freeze({ ...c })));

      const results = await reranker.rerank(CONTRACT_QUERY, frozen);

      expect(frozen.map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
      expect(results).toHaveLength(3);
    });

    it('契约 5：确定性（同样输入跑两次结果一致）', async () => {
      const reranker = await makeReranker();

      const first = await reranker.rerank(CONTRACT_QUERY, CONTRACT_CANDIDATES);
      const second = await reranker.rerank(CONTRACT_QUERY, CONTRACT_CANDIDATES);

      const fingerprint = (items: typeof first): string[] =>
        items.map((r) => `${r.candidate.id}:${r.score}:${r.rank}`);
      expect(fingerprint(second)).toEqual(fingerprint(first));
    });

    it('契约 6：空 text / 重复 id → LibsError（基类共享校验）', async () => {
      const reranker = await makeReranker();

      await expect(reranker.rerank(CONTRACT_QUERY, [{ id: 'x', text: '   ' }])).rejects.toThrow(
        LibsError,
      );
      await expect(
        reranker.rerank(CONTRACT_QUERY, [
          { id: 'dup', text: '第一条' },
          { id: 'dup', text: '第二条' },
        ]),
      ).rejects.toThrow(/候选 id 重复/);
    });

    if (options.sorted) {
      it('契约 7（打分型）：输出按 score 降序', async () => {
        const reranker = await makeReranker();

        const scores = (await reranker.rerank(CONTRACT_QUERY, CONTRACT_CANDIDATES)).map(
          (r) => r.score,
        );

        expect([...scores].sort((a, b) => b - a)).toEqual(scores);
      });
    } else {
      it('契约 7（none）：不改变输入顺序，score 透传上游（缺省 0）', async () => {
        const reranker = await makeReranker();

        const results = await reranker.rerank(CONTRACT_QUERY, CONTRACT_CANDIDATES);

        expect(results.map((r) => r.candidate.id)).toEqual(['c1', 'c2', 'c3']);
        expect(results.map((r) => r.score)).toEqual([0.9, 0.4, 0.7]);
      });
    }
  });
}
