/**
 * B6 · Evaluator 抽象接口（DEV_SPEC 3.3.4 L573~591 / B6 L2202~2209）
 *
 * 作用边界（先划清，避免把「评估」做成大杂烩）：
 *  - **不做检索、不做生成**：只吃「标准答案 + 系统返回的 chunk id 列表」算分；
 *  - **不做聚合调度**：读 `golden_test_set.json`、跑一遍检索管线是课 6 的 EvalRunner（H3 L3058）；
 *    多后端并行汇总是课 6 的 CompositeEvaluator（H2 L3046）；
 *  - **不做阈值门禁**：4.3 L1216 的「Hit Rate@K ≥ 90% / MRR ≥ 0.8」是课 6 的 E2E 回归（H5 L3096）。
 *
 * 与 spec 接口签名的关系：
 *  - spec 3.3.4 L578 写的是单条签名
 *    `evaluate(query, retrieved_chunks, generated_answer, ground_truth) -> metrics`；
 *  - 这里改成**批量**签名：hit_rate / MRR 本质是**集合平均**，聚合必须放在 libs 层，
 *    否则课 6 的 EvalRunner 要把指标算法重写一遍。spec 的单条签名等价于 `evaluate([oneCase])`。
 *
 * 输入就是「系统的最终输出」，所以同一份算法也能评任意中间环节：
 * 喂 dense 的结果就是评 dense，喂 rerank 后的结果就是评 rerank（DEV_SPEC Dashboard 的
 * 「Rerank 前后对比」L807 就是这么用的）。
 *
 * 契约（`tests/fixtures/evaluator.ts` 的 runEvaluatorContract 逐条钉死）：
 *  1. 空 cases → `LibsError`（没有样本算不了平均）
 *  2. **`retrievedIds` 为空是合法输入**（系统一条都没召回）→ 评出 0 分，不报错
 *  3. `expectedIds` 为空 / 全空白 → `LibsError`（没有 ground truth 算不了命中）
 *  4. `query` 为空 → `LibsError`（报告要能定位是哪条样本）
 *  5. 报告结构：`backend` 对、`caseCount == cases.length`、
 *     每个 metric 的 `value ∈ [0,1]`、`details` 与 case 一一对应
 *  6. 确定性：同样输入跑两次结果一致
 */
import { LibsError } from '@/libs/errors';

/** 一条评测样本：标准答案（哪些 chunk 相关）+ 系统的检索结果（按排名） */
export interface EvalCase {
  /** 用户问题 */
  readonly query: string;
  /** ground truth：相关 chunk 的 id（对应 golden_test_set 的 expected_chunk_ids，L3075） */
  readonly expectedIds: readonly string[];
  /** 系统返回的 chunk id，**按排名先后**（就是被测链路的最终输出） */
  readonly retrievedIds: readonly string[];
  /**
   * 与 `retrievedIds` **同序**的 chunk 正文（课 7 新增，可选）。
   * 为什么需要：`llm_judge` 后端（LLM-as-judge）判「这段与问题相关吗」必须看正文，
   * 光有 id 是判不了的；纯计算指标（hit_rate / mrr / ndcg）直接忽略它。
   * 为什么不设成必填：课 2 已定的契约 + 一堆测试与 Fake 只给 id，填了反而变噪音。
   */
  readonly retrievedTexts?: readonly string[];
}

/** 单条 case 的指标明细（课 6 的 dashboard / trace 用定位坏 case） */
export interface MetricDetail {
  readonly query: string;
  /** 该 case 的指标值（hit_rate 是 0/1；mrr 是 1/rank） */
  readonly value: number;
  /** MRR 用：第一个命中的排名（1-based）；没命中则没有这个字段 */
  readonly firstHitRank?: number;
}

export interface MetricScore {
  /** 指标名：'hit_rate' | 'mrr' | … */
  readonly metric: string;
  /** 聚合值（所有 case 的平均），∈ [0,1] */
  readonly value: number;
  readonly details: readonly MetricDetail[];
}

export interface EvalReport {
  /** 后端名，与 `settings.evaluation.backends` 里的命名一致（'custom_metrics'） */
  readonly backend: string;
  readonly caseCount: number;
  readonly metrics: readonly MetricScore[];
}

export interface EvalOptions {
  /** 覆写本次要算的指标（默认用构造时的）；空数组 = 用默认 */
  readonly metrics?: readonly string[];
  /** 只看每个 case 前 K 条 retrieved（Hit@K / MRR@K）；不传 = 全部看 */
  readonly topK?: number;
}

export abstract class BaseEvaluator {
  /** 后端名：'custom_metrics'（课 6 还会注册 'ragas' / 'deepeval'） */
  abstract readonly backend: string;

  /**
   * 对一批 case 打分并聚合。
   * @returns 每个指标一个 `MetricScore`（含逐 case 明细），顺序与请求的 metrics 一致
   */
  abstract evaluate(cases: readonly EvalCase[], options?: EvalOptions): Promise<EvalReport>;

  /**
   * 样本自洽性校验（**共享实现**：子类入口都调它）。
   * 位置与理由同 `BaseVectorStore.validateRecords` / `BaseReranker.validateCandidates`。
   */
  protected validateCases(cases: readonly EvalCase[]): void {
    if (cases.length === 0) {
      throw new LibsError('没有评测样本（cases 为空）：无法计算平均指标');
    }
    for (const [index, item] of cases.entries()) {
      if (item.query.trim() === '') {
        throw new LibsError(`第 ${index} 条样本的 query 为空：评估报告需要能定位到具体问题`);
      }
      if (item.expectedIds.length === 0 || item.expectedIds.every((id) => id.trim() === '')) {
        throw new LibsError(
          `第 ${index} 条样本（query="${item.query}"）的 expectedIds 为空：没有标准答案无法计算 hit_rate / MRR`,
        );
      }
    }
  }
}
