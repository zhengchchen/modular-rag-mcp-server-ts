/**
 * B6 · Evaluator 工厂（`settings.evaluation.backends` 是**数组** → 工厂返回数组）
 *
 * 重点：默认表只注册 `custom_metrics`；任一 backend 未注册 → 整体失败（不部分成功）。
 */
import { describe, expect, it } from 'vitest';

import { ProviderConfigError, UnsupportedProviderError } from '@/libs/errors';
import { CustomEvaluator } from '@/libs/evaluator/custom_evaluator';
import { LlmJudgeEvaluator } from '@/libs/evaluator/llm_judge_evaluator';
import {
  createEvaluatorRegistry,
  createEvaluators,
  defaultEvaluatorRegistry,
  type EvaluationSettings,
  type EvaluatorContext,
} from '@/libs/evaluator/evaluator_factory';
import { BaseLLM, type ChatResponse } from '@/libs/llm/base_llm';

import { FakeEvaluator } from '../fixtures/evaluator';

class StubLLM extends BaseLLM {
  readonly provider = 'stub';
  readonly model = 'stub-model';

  override async chat(): Promise<ChatResponse> {
    return { content: 'ok', model: this.model };
  }
}

function evaluationSettings(overrides: Partial<EvaluationSettings> = {}): EvaluationSettings {
  return {
    backends: ['custom_metrics'],
    metrics: ['hit_rate', 'mrr'],
    thresholds: { hit_rate: 0.9, mrr: 0.8, ndcg: 0.85 },
    ...overrides,
  };
}

describe('B6 · EvaluatorFactory', () => {
  it('默认表注册 custom_metrics + llm_judge（ragas / deepeval 未实现、配了会 fail-fast）', () => {
    expect(defaultEvaluatorRegistry.names).toEqual(['custom_metrics', 'llm_judge']);
    expect(defaultEvaluatorRegistry.has('ragas')).toBe(false);
    expect(defaultEvaluatorRegistry.has('deepeval')).toBe(false);
  });

  it('createEvaluatorRegistry() 是空表（供测试注入）', () => {
    expect(createEvaluatorRegistry().names).toEqual([]);
  });

  it('backends: [custom_metrics] → [CustomEvaluator]', async () => {
    const evaluators = await createEvaluators(evaluationSettings());

    expect(evaluators).toHaveLength(1);
    expect(evaluators[0]).toBeInstanceOf(CustomEvaluator);
    expect(evaluators[0]?.backend).toBe('custom_metrics');
  });

  it('cfg.metrics 透传给 CustomEvaluator（只配 mrr 就只算 mrr）', async () => {
    const [evaluator] = await createEvaluators(evaluationSettings({ metrics: ['mrr'] }));

    const report = await evaluator!.evaluate([
      { query: 'q', expectedIds: ['a'], retrievedIds: ['a', 'b'] },
    ]);

    expect(report.metrics.map((item) => item.metric)).toEqual(['mrr']);
  });

  it('backends: [] → 返回 []（显式不评估，不算错）', async () => {
    expect(await createEvaluators(evaluationSettings({ backends: [] }))).toEqual([]);
  });

  it('backends 重复 → 去重（只造一个）', async () => {
    const evaluators = await createEvaluators(
      evaluationSettings({ backends: ['custom_metrics', 'custom_metrics'] }),
    );

    expect(evaluators).toHaveLength(1);
  });

  it('未注册 backend（ragas）→ UnsupportedProviderError，且不「部分成功」', async () => {
    const error = await createEvaluators(
      evaluationSettings({ backends: ['custom_metrics', 'ragas'] }),
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnsupportedProviderError);
    expect((error as UnsupportedProviderError).component).toBe('Evaluator');
    expect((error as UnsupportedProviderError).provider).toBe('ragas');
    expect((error as UnsupportedProviderError).supported).toEqual(['custom_metrics', 'llm_judge']);
  });

  it('backends: [llm_judge] + deps.llm → LlmJudgeEvaluator（prompt 可用 deps 注入，不碰磁盘）', async () => {
    const evaluators = await createEvaluators(
      evaluationSettings({ backends: ['llm_judge'] }),
      { llm: new StubLLM(), promptTemplate: '判断相关性：\n{text}' },
    );

    expect(evaluators[0]).toBeInstanceOf(LlmJudgeEvaluator);
    expect(evaluators[0]?.backend).toBe('llm_judge');
  });

  it('backends: [llm_judge] 但没给 llm → ProviderConfigError（构造期就炸，不等跑评估）', async () => {
    const error = await createEvaluators(
      evaluationSettings({ backends: ['llm_judge'] }),
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderConfigError);
    expect((error as ProviderConfigError).missing).toEqual(['llm']);
  });

  it('注入表不污染默认表', async () => {
    const registry = createEvaluatorRegistry().register(
      'custom_metrics',
      () => new FakeEvaluator(),
    );

    const [injected] = await createEvaluators(evaluationSettings(), {}, registry);
    const [production] = await createEvaluators(evaluationSettings());

    expect(injected).toBeInstanceOf(FakeEvaluator);
    expect(production).toBeInstanceOf(CustomEvaluator);
    expect(defaultEvaluatorRegistry.names).toEqual(['custom_metrics', 'llm_judge']);
  });

  it('deps.llm 进上下文（`llm_judge` 后端就是靠它）', async () => {
    const llm = new StubLLM();
    let seen: EvaluatorContext | undefined;
    const registry = createEvaluatorRegistry().register('custom_metrics', (ctx) => {
      seen = ctx;
      return new FakeEvaluator();
    });

    await createEvaluators(evaluationSettings(), { llm }, registry);

    expect(seen?.llm).toBe(llm);
    expect(seen?.cfg.metrics).toEqual(['hit_rate', 'mrr']);
  });

  it('createEvaluators 是 async（返回 Promise）', async () => {
    const pending = createEvaluators(evaluationSettings());

    expect(pending).toBeInstanceOf(Promise);
    await pending;
  });
});
