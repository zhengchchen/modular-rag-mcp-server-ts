/**
 * 课 4 · D4 RRF 融合（DEV_SPEC D4 / 行 2722-2728）
 *
 *   score(d) = Σ_lists 1 / (k + rank_i(d))       rank 从 1 开始
 *
 * 为什么不加权求和原始分数：dense 的 cosine ∈ [0,1]，BM25 没有上界（随语料规模与查询词
 * 个数长大），**量纲不可比**。硬要加权，权重只能靠拍脑袋。RRF 只问「你在我这排第几」，
 * 天然免疫量纲问题，这也是它成为业界默认 fusion 的原因。
 *
 * 为什么 k=60：RRF 原论文（Cormack et al. 2009）的经验值。k 越大，头部名次的差距被压得
 * 越平（更保守、更不容易被单路的第 1 名绑住）；可配置 → 它是 `settings.retrieval.rrf_k`。
 *
 * 两处刻意的约定（课 6 的评估要可复现）：
 *  1. 同分按 `chunk_id` 升序（`<`/`>` 码位比较，不用 localeCompare —— 那个随环境语言变）；
 *  2. 同一路里重复出现的 chunk_id **只按最好名次计一次**，但名次仍按位置累进
 *     （重复项占掉的那个位置不会「让位」给后面的 chunk）。
 *
 * 三个「不做」：
 *  - **不截断**：`top_k` 是 D5 的事（`settings.retrieval.fusion_top_k`）；这里返回两路并集。
 *  - **不吃原始分数**：输入里的 `score` 一律忽略（有测试钉住「改分数不改顺序」）。
 *  - **不实现 weighted_sum**：`settings.retrieval.fusion_algorithm` 目前只支持 rrf
 *    （另一个取值留给「评测出更好的融合策略」时再落地，不先写没数据支撑的分支）。
 */
import { parseRetrievalResult, type RetrievalResult } from '@/core/types';
import { LibsError } from '@/libs/errors';

/** RRF 的平滑常数默认值（原论文取值，`settings.retrieval.rrf_k` 的默认也是它） */
export const DEFAULT_RRF_K = 60;

export interface RrfFusionOptions {
  /** 平滑常数 k（必须正整数）；越大 → 头部名次差异越不重要 */
  readonly k?: number;
}

interface Accumulated {
  score: number;
  result: RetrievalResult;
}

/**
 * 倒数排名融合。
 *
 * @param lists 已排好序的候选列表（例：`[dense, sparse]`）；顺序即「谁先出现谁的 text/metadata 胜出」
 * @param options k 可覆盖；默认 60
 * @returns 融合后的统一排序（分数降序，同分按 chunk_id 升序）
 * @throws LibsError k 不是正整数
 */
export function rrfFuse(
  lists: readonly (readonly RetrievalResult[])[],
  options: RrfFusionOptions = {},
): RetrievalResult[] {
  const k = options.k ?? DEFAULT_RRF_K;
  if (!Number.isInteger(k) || k <= 0) {
    throw new LibsError(`RRF 的 k 必须是正整数，收到 ${String(k)}`);
  }

  const accumulated = new Map<string, Accumulated>();

  for (const list of lists) {
    const seenInThisList = new Set<string>();

    list.forEach((item, index) => {
      if (seenInThisList.has(item.chunk_id)) {
        return; // 同一路里重复出现：只按最好名次（第一次出现）计一次
      }
      seenInThisList.add(item.chunk_id);

      const contribution = 1 / (k + index + 1); // rank 从 1 开始
      const existing = accumulated.get(item.chunk_id);
      if (existing === undefined) {
        accumulated.set(item.chunk_id, { score: contribution, result: item });
      } else {
        existing.score += contribution; // text/metadata 保留先出现那一路的
      }
    });
  }

  return [...accumulated.values()]
    .map((entry) => parseRetrievalResult({ ...entry.result, score: entry.score }))
    .sort((left, right) =>
      right.score !== left.score
        ? right.score - left.score
        : left.chunk_id < right.chunk_id
          ? -1
          : left.chunk_id > right.chunk_id
            ? 1
            : 0,
    );
}
