/**
 * B5 · Reranker 抽象接口（DEV_SPEC 3.3.x Rerank Backend / B5；课 4 的 D2~D6 使用）
 *
 * 职责边界（和 VectorStore 一样要先划清）：
 *   - **不做召回**：Dense/Sparse/RRF 是课 4 D2~D5 的活；
 *   - **不做截断**：`settings.rerank.top_k` 由课 4 的 CoreReranker 用（本层只负责排序）；
 *   - **不做超时回退**：失败就抛 `LibsError`，要不要回退到 `none` 由课 4 core 决定并标记 fallback；
 *   - 这里只做一件事：**给候选逐条打分 → 归一化到 [0,1] → 按分数重排**。
 *
 * 为什么必须有这一层：
 *   三种后端成本/延迟/精度完全不同 —— `none`（零成本，沿用融合排序）、
 *   `cross_encoder`（本地模型逐对打分，稳定但要下模型）、`llm`（成本最高、语义最强、候选数必须小）。
 *   业务层只该看到 `rerank(query, candidates)`，后端由 `settings.rerank.backend` 决定。
 *
 * 契约（`tests/fixtures/reranker.ts` 的 runRerankerContract 逐条钉死，三个实现跑同一份）：
 *  1. **空候选集短路**：`candidates = []` → 返回 `[]`，且**一次后端调用都不发**（LLM 不打、scorer 不跑）
 *  2. **不丢不重**：输出 id 集合 == 输入 id 集合；`rank` 从 1 到 n 连续
 *  3. **分数归一化到 `[0,1]`**；打分型后端（llm / cross_encoder）输出按 score 降序、同分保持输入相对顺序
 *  4. **不改调用方数据**：入参是 `readonly`，实现不许原地 sort（测试用 `Object.freeze` 断言）
 *  5. **确定性**：同样输入跑两次，结果一致
 *  6. `text` 为空 / `id` 重复 → `LibsError`（基类 `validateCandidates` 统一挡）
 */
import { LibsError } from '@/libs/errors';

/** 一个待重排的候选（课 4 由 RetrievalResult 投影成它） */
export interface RerankCandidate {
  /** chunk id（课 4 用它把重排结果映射回原对象） */
  readonly id: string;
  /** 参与打分的文本 */
  readonly text: string;
  /** 上游（融合）分数：`none` 后端原样带回；缺省 0 */
  readonly score?: number;
}

/** 重排结果（永远是一个新数组，index 0 就是新的 Top-1） */
export interface RerankResult {
  /** 原候选对象引用（`candidate.id` 即原 id） */
  readonly candidate: RerankCandidate;
  /** 归一化到 [0,1] 的相关度 */
  readonly score: number;
  /** 新排名，1-based */
  readonly rank: number;
}

/** 把任意数值夹到 [0,1]（LLM 打分越界、sigmoid 浮点误差都靠它兜底） */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

export abstract class BaseReranker {
  /** 后端名，与 `settings.rerank.backend` 一致：'none' | 'llm' | 'cross_encoder' */
  abstract readonly backend: string;

  /**
   * 给候选打分并重排。
   * @param query 用户问题（cross-encoder / llm 都要用它判断相关性）
   * @returns 归一化分数 + 新排名的完整列表（不截断）
   */
  abstract rerank(query: string, candidates: readonly RerankCandidate[]): Promise<RerankResult[]>;

  /**
   * 候选集自洽性校验（**共享实现**：子类入口都调它）。
   * 位置与理由同 BaseVectorStore.validateRecords：契约只写一份，子类不会各自漏。
   */
  protected validateCandidates(candidates: readonly RerankCandidate[]): void {
    const seen = new Set<string>();
    for (const [index, candidate] of candidates.entries()) {
      if (candidate.id.trim() === '') {
        throw new LibsError(`第 ${index} 个候选的 id 为空：id 用来把重排结果映射回原对象`);
      }
      if (candidate.text.trim() === '') {
        throw new LibsError(`候选 "${candidate.id}" 的 text 为空：没有文本无法判断相关性`);
      }
      if (seen.has(candidate.id)) {
        throw new LibsError(`候选 id 重复："${candidate.id}"：重排结果会无法对应`);
      }
      seen.add(candidate.id);
    }
  }

  /**
   * 把「与 candidates 一一对应的分数」变成 RerankResult[]：
   * 按 score 降序 + `rank` 从 1 连续编号（**共享实现**：所有打分型后端都走它，
   * 所以排序口径、并列顺序在全项目只有一处）。
   * JS 的 `Array.prototype.sort` 是稳定排序 → 同分时保持输入相对顺序。
   */
  protected toRanked(
    candidates: readonly RerankCandidate[],
    scores: readonly number[],
  ): RerankResult[] {
    return candidates
      .map((candidate, index) => ({ candidate, score: clamp01(scores[index] ?? 0) }))
      .sort((a, b) => b.score - a.score)
      .map((entry, index) => ({ ...entry, rank: index + 1 }));
  }
}
