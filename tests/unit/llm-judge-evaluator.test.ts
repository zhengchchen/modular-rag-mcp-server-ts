/**
 * 课 7 切片 5 · LlmJudgeEvaluator（DEV_SPEC H1 L3033 的 TS 替代品）
 *
 * 原 spec 要的是封装 **Ragas**（Python 生态），TS 里没有等价物 → `LEARNING_PLAN §4` 定的路线是
 * 「自研指标 + LLM-as-judge」。所以这里实现一个**只依赖 BaseLLM** 的评估后端：
 *
 *  - 指标 `context_precision`（最常用的 RAG 无参考指标）：每条样本把「问题 + 召回的 k 个片段」
 *    交给 LLM 逐条判「相关 / 不相关」，分值 = 相关数 / 总数，再对全样本取平均。
 *  - **不做** `faithfulness` / `answer_relevancy`：它们要「答案」，而我们这条链路只返回片段
 *    （不生成回答）——没有答案就没法评答案。这一点在文件头写清，避免「以为评了」。
 *
 * 纪律（与课 2 的 LLMReranker 同一套）：
 *  1. **一次 chat 评完一条样本的全部片段**（不是每片段一次请求）→ 省 token、省延迟；
 *  2. **扣分项要打日志**：LLM 漏评的 index 当「不相关」，幻觉 index 直接忽略；
 *  3. 输出格式不合法 → 抛 `LibsError`（**不静默给 0 分** —— 0 分和「解析失败」混起来就没法用了）；
 *  4. 没有片段可评（`retrievedIds` 为空）→ 直接 0 分，**一次 LLM 都不调**（一分钱不该花）。
 */
import { describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import type { EvalCase } from '@/libs/evaluator/base_evaluator';
import { LlmJudgeEvaluator } from '@/libs/evaluator/llm_judge_evaluator';
import { BaseLLM, type ChatMessage, type ChatResponse } from '@/libs/llm/base_llm';

import { CONTRACT_CASES, runEvaluatorContract } from '../fixtures/evaluator';

/** 桩 LLM：按调用次数回不同的内容，并记下收到的 prompt */
class StubJudgeLLM extends BaseLLM {
  readonly provider = 'stub';
  readonly model = 'stub-judge';
  readonly prompts: string[] = [];

  private readonly reply: (callIndex: number) => string;

  constructor(reply: (callIndex: number) => string) {
    super();
    this.reply = reply;
  }

  override async chat(messages: readonly ChatMessage[]): Promise<ChatResponse> {
    const index = this.prompts.length;
    this.prompts.push(messages.map((message) => message.content).join('\n'));
    return { content: this.reply(index), model: this.model };
  }
}

const TEMPLATE = '判断下面这些片段与问题的相关性。\n{text}';

function caseOf(texts: readonly string[], ids: readonly string[] = texts.map((_, i) => `c${i + 1}`)): EvalCase {
  return {
    query: '混合检索是怎么做的？',
    expectedIds: ['c1'],
    retrievedIds: ids,
    retrievedTexts: texts,
  };
}

const judge = (reply: (callIndex: number) => string): { evaluator: LlmJudgeEvaluator; llm: StubJudgeLLM } => {
  const llm = new StubJudgeLLM(reply);
  return { evaluator: new LlmJudgeEvaluator({ llm, promptTemplate: TEMPLATE }), llm };
};

describe('课 7 切片 5 · LlmJudgeEvaluator（context_precision）', () => {
  it('2 个片段里 1 个相关 → context_precision = 0.5，且只调一次 LLM', async () => {
    const { evaluator, llm } = judge(() =>
      JSON.stringify({ judgments: [{ index: 1, relevant: true }, { index: 2, relevant: false }] }),
    );

    const report = await evaluator.evaluate([caseOf(['片段一', '片段二'])]);

    expect(report.backend).toBe('llm_judge');
    expect(report.metrics.find((m) => m.metric === 'context_precision')?.value).toBe(0.5);
    expect(llm.prompts).toHaveLength(1);
    expect(llm.prompts[0]).toContain('片段一');
    expect(llm.prompts[0]).toContain('片段二');
    expect(llm.prompts[0]).toContain('混合检索是怎么做的？');
  });

  it('一条样本都没召回 → 0 分，且一次 LLM 都不调（不花钱）', async () => {
    const { evaluator, llm } = judge(() => '不该被调用');

    const report = await evaluator.evaluate([
      { query: 'q', expectedIds: ['a'], retrievedIds: [] },
    ]);

    expect(report.metrics.find((m) => m.metric === 'context_precision')?.value).toBe(0);
    expect(llm.prompts).toHaveLength(0);
  });

  it('缺 retrievedTexts（或为空数组）→ LibsError：LLM-as-judge 必须有正文才能判', async () => {
    const { evaluator, llm } = judge(() => '{}');

    await expect(
      evaluator.evaluate([
        { query: 'q', expectedIds: ['a'], retrievedIds: ['c1'], retrievedTexts: [] },
      ]),
    ).rejects.toThrow(/retrievedTexts/);
    expect(llm.prompts).toHaveLength(0);
  });

  it('retrievedTexts 与 retrievedIds 数量不一致 → LibsError', async () => {
    const { evaluator } = judge(() => '{}');

    await expect(
      evaluator.evaluate([
        { query: 'q', expectedIds: ['a'], retrievedIds: ['c1', 'c2'], retrievedTexts: ['只有一段'] },
      ]),
    ).rejects.toThrow(/数量不一致/);
  });

  it('LLM 输出不是合法 JSON / 格式不符 → LibsError（不静默给 0 分）', async () => {
    const garbage = judge(() => '我觉得都挺相关的');
    await expect(garbage.evaluator.evaluate([caseOf(['片段一'])])).rejects.toThrow(LibsError);

    const wrongShape = judge(() => JSON.stringify({ scores: [1, 2] }));
    await expect(wrongShape.evaluator.evaluate([caseOf(['片段一'])])).rejects.toThrow(/judgments/);
  });

  it('围栏 JSON 也能解析（模型爱包 ```json）；裸数组也认', async () => {
    const fenced = judge(() => '```json\n{"judgments":[{"index":1,"relevant":true}]}\n```');
    const fencedReport = await fenced.evaluator.evaluate([caseOf(['片段一'])]);
    expect(fencedReport.metrics.find((m) => m.metric === 'context_precision')?.value).toBe(1);

    const bare = judge(() => JSON.stringify([{ index: 1, relevant: false }]));
    const bareReport = await bare.evaluator.evaluate([caseOf(['片段一'])]);
    expect(bareReport.metrics.find((m) => m.metric === 'context_precision')?.value).toBe(0);
  });

  it('漏评的 index 当不相关、幻觉 index 忽略：3 段里只有 1 段被判 relevant → 1/3', async () => {
    const { evaluator } = judge(() =>
      JSON.stringify({
        judgments: [
          { index: 1, relevant: true },
          { index: 99, relevant: true }, // 幻觉 id：忽略
        ],
      }),
    );

    const report = await evaluator.evaluate([caseOf(['一', '二', '三'])]);

    expect(report.metrics.find((m) => m.metric === 'context_precision')?.value).toBeCloseTo(1 / 3, 10);
  });

  it('多条样本取平均：1.0 与 0.5 → 0.75；details 逐条对齐', async () => {
    const { evaluator, llm } = judge((callIndex) =>
      callIndex === 0
        ? JSON.stringify({ judgments: [{ index: 1, relevant: true }] })
        : JSON.stringify({
            judgments: [
              { index: 1, relevant: true },
              { index: 2, relevant: false },
            ],
          }),
    );

    const report = await evaluator.evaluate([caseOf(['一']), caseOf(['一', '二'])]);

    const metric = report.metrics.find((m) => m.metric === 'context_precision');
    expect(metric?.value).toBeCloseTo(0.75, 10);
    expect(metric?.details.map((detail) => detail.value)).toEqual([1, 0.5]);
    expect(llm.prompts).toHaveLength(2);
  });

  it('片段文本超长会被截断（不让一条长 chunk 顶爆 prompt）', async () => {
    const { evaluator, llm } = judge(() =>
      JSON.stringify({ judgments: [{ index: 1, relevant: true }] }),
    );

    const long = `${'甲'.repeat(50)}__TAIL__`;

    await new LlmJudgeEvaluator({
      llm,
      promptTemplate: TEMPLATE,
      maxChunkChars: 20,
    }).evaluate([caseOf([long])]);

    expect(llm.prompts[0]).not.toContain('__TAIL__');
    expect(llm.prompts[0]).not.toContain('甲'.repeat(21));
    expect(evaluator).toBeDefined();
  });

  it('只支持 context_precision：别的指标名 → 构造期 LibsError（不静默跳过）', () => {
    expect(
      () => new LlmJudgeEvaluator({ llm: new StubJudgeLLM(() => '{}'), promptTemplate: TEMPLATE, metrics: ['hit_rate'] }),
    ).toThrow(LibsError);
  });

  it('空 prompt 模板 → 构造期 LibsError', () => {
    expect(
      () => new LlmJudgeEvaluator({ llm: new StubJudgeLLM(() => '{}'), promptTemplate: '   ' }),
    ).toThrow(LibsError);
  });
});

// 同一份契约（6 条）也要跑：桩 LLM 永远说「都相关」→ 每条样本都 1 分
runEvaluatorContract(
  'LlmJudgeEvaluator',
  async () =>
    new LlmJudgeEvaluator({
      llm: new StubJudgeLLM(() => JSON.stringify({ judgments: [{ index: 1, relevant: true }] })),
      promptTemplate: TEMPLATE,
    }),
  { metrics: ['context_precision'] },
);
