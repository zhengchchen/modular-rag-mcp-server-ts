/**
 * B7.7 · LLMReranker（DEV_SPEC：候选 M ≤ 20、一次调用、严格结构化输出）
 *
 * 用 Fake LLM（记录 messages + 固定回答），**零网络**。
 * 重点覆盖「LLM 输出不可信」的容错：围栏 / 裸数组 / 漏 id / 幻觉 id / 重复 id / 越界分数 / 崩掉。
 */
import { describe, expect, it } from 'vitest';

import { LibsError } from '@/libs/errors';
import { BaseLLM, type ChatMessage, type ChatOptions, type ChatResponse } from '@/libs/llm/base_llm';
import {
  DEFAULT_MAX_CANDIDATES,
  LLMReranker,
  buildUserPrompt,
  extractJsonBody,
} from '@/libs/reranker/llm_reranker';

/** 记录 messages 的 Fake LLM */
class RecordingLLM extends BaseLLM {
  readonly provider = 'recording';
  readonly model = 'recording-model';
  readonly calls: (readonly ChatMessage[])[] = [];
  private readonly reply: string;

  constructor(reply: string) {
    super();
    this.reply = reply;
  }

  override async chat(
    messages: readonly ChatMessage[],
    _options?: ChatOptions,
  ): Promise<ChatResponse> {
    this.calls.push(messages.map((m) => ({ ...m })));
    return { content: this.reply, model: this.model };
  }
}

/** 被调用就抛错的 Fake LLM：用来证明「一次都没发请求」 */
class ThrowingLLM extends BaseLLM {
  readonly provider = 'throwing';
  readonly model = 'throwing-model';

  override async chat(): Promise<ChatResponse> {
    throw new Error('不应该调用 LLM');
  }
}

const PROMPT = '为每个候选片段给出 0-10 的相关度分数。';

const CANDIDATES = [
  { id: 'c1', text: '苹果富含维生素和膳食纤维', score: 0.9 },
  { id: 'c2', text: '香蕉的种植方法与气候要求', score: 0.4 },
  { id: 'c3', text: '苹果派的烘焙步骤与温度', score: 0.7 },
];

const RANKING_REPLY = JSON.stringify({
  ranking: [
    { id: 'c1', score: 9 },
    { id: 'c3', score: 7 },
    { id: 'c2', score: 2 },
  ],
});

function setup(reply = RANKING_REPLY, options: { maxCandidates?: number } = {}) {
  const llm = new RecordingLLM(reply);
  return { llm, instance: new LLMReranker({ llm, promptTemplate: PROMPT, ...options }) };
}

describe('B7.7 · LLMReranker 正常路径', () => {
  it('按 0-10 分数重排，并归一化到 [0,1]', async () => {
    const { instance } = setup();

    const results = await instance.rerank('苹果有什么营养', CANDIDATES);

    expect(results.map((r) => r.candidate.id)).toEqual(['c1', 'c3', 'c2']);
    expect(results.map((r) => r.score)).toEqual([0.9, 0.7, 0.2]);
    expect(results.map((r) => r.rank)).toEqual([1, 2, 3]);
  });

  it('只发一次 chat：system 带模板 + 输出格式，user 带问题与全部候选 id', async () => {
    const { llm, instance } = setup();

    await instance.rerank('苹果有什么营养', CANDIDATES);

    expect(llm.calls).toHaveLength(1);
    const messages = llm.calls[0]!;
    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).toContain(PROMPT);
    expect(messages[0]?.content).toContain('"ranking"'); // 输出格式说明在代码里
    expect(messages[1]?.role).toBe('user');
    const user = messages[1]?.content ?? '';
    expect(user).toContain('苹果有什么营养');
    for (const candidate of CANDIDATES) {
      expect(user).toContain(`id=${candidate.id}`);
    }
  });

  it('空候选集：一次 chat 都不发', async () => {
    const instance = new LLMReranker({ llm: new ThrowingLLM(), promptTemplate: PROMPT });

    expect(await instance.rerank('问题', [])).toEqual([]);
  });

  it('空的 prompt 模板 → 构造期 LibsError（fail-fast）', () => {
    expect(() => new LLMReranker({ llm: new ThrowingLLM(), promptTemplate: '   ' })).toThrow(
      LibsError,
    );
  });

  it('默认候选上限 20（DEV_SPEC：LLM rerank 的 M ≤ 20）', () => {
    expect(DEFAULT_MAX_CANDIDATES).toBe(20);
  });
});

describe('B7.7 · LLMReranker 对不可信输出的容错', () => {
  it('能剥掉 ```json 围栏', async () => {
    const { instance } = setup(`\`\`\`json\n${RANKING_REPLY}\n\`\`\``);

    const results = await instance.rerank('问题', CANDIDATES);

    expect(results[0]?.candidate.id).toBe('c1');
  });

  it('也接受裸数组形式 [{"id","score"}]', async () => {
    const { instance } = setup(
      JSON.stringify([
        { id: 'c1', score: 9 },
        { id: 'c3', score: 7 },
        { id: 'c2', score: 2 },
      ]),
    );

    const results = await instance.rerank('问题', CANDIDATES);

    expect(results.map((r) => r.candidate.id)).toEqual(['c1', 'c3', 'c2']);
  });

  it('模型漏掉的候选记 0 分、排最后，但仍在结果里（不丢候选）', async () => {
    const { instance } = setup(
      JSON.stringify({
        ranking: [
          { id: 'c1', score: 9 },
          { id: 'c3', score: 7 },
        ],
      }),
    );

    const results = await instance.rerank('问题', CANDIDATES);

    expect(results).toHaveLength(3);
    expect(results.map((r) => r.candidate.id)).toEqual(['c1', 'c3', 'c2']);
    expect(results.find((r) => r.candidate.id === 'c2')?.score).toBe(0);
  });

  it('幻觉 id（不在候选里）被忽略', async () => {
    const { instance } = setup(
      JSON.stringify({
        ranking: [
          { id: 'hallucinated', score: 10 },
          { id: 'c1', score: 9 },
          { id: 'c3', score: 7 },
          { id: 'c2', score: 2 },
        ],
      }),
    );

    const results = await instance.rerank('问题', CANDIDATES);

    expect(results.map((r) => r.candidate.id)).toEqual(['c1', 'c3', 'c2']);
  });

  it('同一 id 重复出现 → 取第一次的分数', async () => {
    const { instance } = setup(
      JSON.stringify({
        ranking: [
          { id: 'c1', score: 1 },
          { id: 'c1', score: 10 },
          { id: 'c3', score: 7 },
          { id: 'c2', score: 2 },
        ],
      }),
    );

    const results = await instance.rerank('问题', CANDIDATES);

    expect(results.find((r) => r.candidate.id === 'c1')?.score).toBe(0.1);
  });

  it('分数越界（12 / -3）被夹到 [0,1]', async () => {
    const { instance } = setup(
      JSON.stringify({
        ranking: [
          { id: 'c1', score: 12 },
          { id: 'c2', score: -3 },
          { id: 'c3', score: 5 },
        ],
      }),
    );

    const results = await instance.rerank('问题', CANDIDATES);

    expect(results.find((r) => r.candidate.id === 'c1')?.score).toBe(1);
    expect(results.find((r) => r.candidate.id === 'c2')?.score).toBe(0);
    expect(results.find((r) => r.candidate.id === 'c3')?.score).toBe(0.5);
  });
});

describe('B7.7 · LLMReranker 崩掉时抛 LibsError（课 4 据此 fallback）', () => {
  it('回答不是 JSON → LibsError（消息带原文片段）', async () => {
    const { instance } = setup('我觉得 c1 最相关，其次是 c3。');

    await expect(instance.rerank('问题', CANDIDATES)).rejects.toThrow(/不是合法 JSON/);
  });

  it('JSON 形状不对（score 是字符串）→ LibsError', async () => {
    const { instance } = setup(JSON.stringify({ ranking: [{ id: 'c1', score: 'high' }] }));

    await expect(instance.rerank('问题', CANDIDATES)).rejects.toThrow(/不符合格式/);
  });

  it('一个有效 id 都没有（全是幻觉）→ LibsError', async () => {
    const { instance } = setup(JSON.stringify({ ranking: [{ id: 'nope', score: 5 }] }));

    await expect(instance.rerank('问题', CANDIDATES)).rejects.toThrow(/没有给出任何有效候选的分数/);
  });
});

describe('B7.7 · LLMReranker 候选上限与 prompt 拼装', () => {
  it('候选超过 maxCandidates：只把前 N 个送进 prompt，其余记 0 分但仍返回', async () => {
    const { llm, instance } = setup(RANKING_REPLY, { maxCandidates: 2 });

    const results = await instance.rerank('问题', CANDIDATES);

    const user = llm.calls[0]?.[1]?.content ?? '';
    expect(user).toContain('id=c1');
    expect(user).toContain('id=c2');
    expect(user).not.toContain('id=c3');
    expect(results).toHaveLength(3);
    expect(results.find((r) => r.candidate.id === 'c3')?.score).toBe(0);
  });

  it('buildUserPrompt：超长候选文本被截断（省 token）', () => {
    const prompt = buildUserPrompt('问题', [{ id: 'a', text: 'x'.repeat(700) }], 10);

    expect(prompt).toContain('xxxxxxxxxx…');
    expect(prompt).not.toContain('x'.repeat(11));
    expect(prompt).toContain('问题');
  });

  it('extractJsonBody：剥围栏 + 抠出 JSON 主体', () => {
    expect(extractJsonBody('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJsonBody('好的：{"a":1} 以上')).toBe('{"a":1}');
    expect(extractJsonBody('[1,2]')).toBe('[1,2]');
    expect(extractJsonBody('没有 JSON')).toBe('没有 JSON');
  });
});
