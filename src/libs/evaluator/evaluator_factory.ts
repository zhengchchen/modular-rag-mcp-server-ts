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
 * 已注册：`custom_metrics`（本切片）。
 * 未注册（枚举里有但属课 6）：`ragas`（H1 L3033）、`deepeval`。
 */
import type { Settings } from '@/core/settings';
import type { BaseEvaluator } from '@/libs/evaluator/base_evaluator';
import { CustomEvaluator } from '@/libs/evaluator/custom_evaluator';
import type { BaseLLM } from '@/libs/llm/base_llm';
import { ProviderRegistry } from '@/libs/provider_registry';

/** Evaluator 配置段（由 core/settings 的 zod schema 推导） */
export type EvaluationSettings = Settings['evaluation'];

/** 注册表的「配置」是上下文对象：evaluation 段 + 跨段依赖（llm 预留给课 6 的 LLM-as-judge） */
export interface EvaluatorContext {
  readonly cfg: EvaluationSettings;
  readonly llm?: BaseLLM;
}

/** 调用方注入的依赖 */
export interface EvaluatorDeps {
  readonly llm?: BaseLLM;
}

export function createEvaluatorRegistry(): ProviderRegistry<EvaluatorContext, BaseEvaluator> {
  return new ProviderRegistry<EvaluatorContext, BaseEvaluator>('Evaluator');
}

export const defaultEvaluatorRegistry = createEvaluatorRegistry().register(
  'custom_metrics',
  (ctx) => new CustomEvaluator({ metrics: ctx.cfg.metrics }),
);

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
    evaluators.push(await registry.create(name, { cfg, llm: deps.llm }));
  }
  return evaluators;
}
