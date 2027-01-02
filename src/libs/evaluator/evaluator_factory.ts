/**
 * B6 · Evaluator 工厂（DEV_SPEC 3.3.4 L591 / B6 L2202~2209）
 *
 * 用法（课 6 的 EvalRunner 里就这一行）：
 *   const evaluators = await createEvaluators(settings.evaluation, { llm });
 *
 * 与前 6 个工厂的两处不同：
 *  1. **选型键是数组**：`settings.evaluation.backends: [custom_metrics, ragas]`（L591 原文），
 *     所以工厂返回**数组**（顺序与配置一致）。「并行执行 + 汇总」是课 6 的 CompositeEvaluator（H2 L3046），
 *     不在 libs 层做。
 *  2. **全有或全无**：`backends` 里任何一个名字没注册 →
 *     直接抛 `UnsupportedProviderError`（不「部分成功」），避免以为评了 ragas 其实没评。
 *
 * 已注册：`custom_metrics`（课 2 B6）+ `llm_judge`（课 7 切片 5：自研 LLM-as-judge）。
 * 未注册（枚举里有但没实现，配了会 fail-fast）：`ragas`、`deepeval`。
 *   原 spec 的 H1 是封装 Ragas（Python 生态）；TS 没有等价物 → 自研 `llm_judge` 替代，
 *   但枚举值**保留**，好让「配了却没实现」这件事显式报错而不是静默跳过。
 */
import type { Settings } from '@/core/settings';
import { loadPromptTemplate } from '@/ingestion/transform/prompt_template';
import { ProviderConfigError } from '@/libs/errors';
import type { BaseEvaluator } from '@/libs/evaluator/base_evaluator';
import { CustomEvaluator } from '@/libs/evaluator/custom_evaluator';
import {
  CONTEXT_JUDGE_PROMPT_PATH,
  DEFAULT_CONTEXT_JUDGE_PROMPT,
  LlmJudgeEvaluator,
} from '@/libs/evaluator/llm_judge_evaluator';
import type { BaseLLM } from '@/libs/llm/base_llm';
import { ProviderRegistry } from '@/libs/provider_registry';

/** Evaluator 配置段（由 core/settings 的 zod schema 推导） */
export type EvaluationSettings = Settings['evaluation'];

/** 注册表的「配置」是上下文对象：evaluation 段 + 跨段依赖（llm / prompt 模板） */
export interface EvaluatorContext {
  readonly cfg: EvaluationSettings;
  /** LLM-as-judge 用（`llm_judge` 后端缺它就 ProviderConfigError） */
  readonly llm?: BaseLLM;
  /** 测试可直接注入模板；生产从 `config/prompts/context_judge.txt` 读 */
  readonly promptTemplate?: string;
}

/** 调用方注入的依赖 */
export interface EvaluatorDeps {
  readonly llm?: BaseLLM;
  readonly promptTemplate?: string;
}

export function createEvaluatorRegistry(): ProviderRegistry<EvaluatorContext, BaseEvaluator> {
  return new ProviderRegistry<EvaluatorContext, BaseEvaluator>('Evaluator');
}

export const defaultEvaluatorRegistry = createEvaluatorRegistry()
  .register('custom_metrics', (ctx) => new CustomEvaluator({ metrics: ctx.cfg.metrics }))
  .register('llm_judge', async (ctx) => {
    if (ctx.llm === undefined) {
      throw new ProviderConfigError('llm_judge', ['llm']);
    }
    const promptTemplate =
      ctx.promptTemplate ??
      (await loadPromptTemplate({
        path: CONTEXT_JUDGE_PROMPT_PATH,
        fallback: DEFAULT_CONTEXT_JUDGE_PROMPT,
      }));
    return new LlmJudgeEvaluator({ llm: ctx.llm, promptTemplate });
  });

/**
 * 按 `cfg.backends` 逐个造出 Evaluator（去重、保序）。
 * @throws UnsupportedProviderError 任一 backend 未注册（消息里带已支持列表）
 */
export async function createEvaluators(
  cfg: EvaluationSettings,
  deps: EvaluatorDeps = {},
  registry: ProviderRegistry<EvaluatorContext, BaseEvaluator> = defaultEvaluatorRegistry,
): Promise<BaseEvaluator[]> {
  const names = [...new Set(cfg.backends)];
  const evaluators: BaseEvaluator[] = [];
  for (const name of names) {
    evaluators.push(
      await registry.create(name, { cfg, llm: deps.llm, promptTemplate: deps.promptTemplate }),
    );
  }
  return evaluators;
}
