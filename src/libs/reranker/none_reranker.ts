/**
 * B5 · NoneReranker —— 「关闭精排」（`settings.rerank.backend` 的默认值就是 none）
 *
 * 注意它不是「静默兜底」：这是**配置里显式写的** `backend: none`，
 * 与「未知 backend 抛 UnsupportedProviderError」不冲突（ADR 已记）。
 *
 * 它的语义是「不做任何重排」：
 *  - 保持输入顺序（上游 RRF 已经排过序了）；
 *  - `score` 原样透传上游融合分数（缺省 0）—— **不伪造分数**，否则 trace 里看不出真实情况；
 *  - 因此它**不走** `toRanked()`（那个会按分数重排）。
 */
import { BaseReranker, clamp01, type RerankCandidate, type RerankResult } from '@/libs/reranker/base_reranker';

export class NoneReranker extends BaseReranker {
  readonly backend = 'none';

  override async rerank(
    _query: string,
    candidates: readonly RerankCandidate[],
  ): Promise<RerankResult[]> {
    this.validateCandidates(candidates);
    return candidates.map((candidate, index) => ({
      candidate,
      score: clamp01(candidate.score ?? 0),
      rank: index + 1,
    }));
  }
}
