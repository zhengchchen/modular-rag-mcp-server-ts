/**
 * C5 · ChunkRefiner（DEV_SPEC C5 / 行 2445-2518）
 *
 * 两层：**规则去噪**（永远跑，确定性、离线）+ **LLM 增强**（可选，失败回退到规则）。
 * 为什么要有规则层：它既是 LLM 关闭时的默认行为，也是 LLM 挂掉时的兜底；
 * 只做 LLM 的话，一次 502 就能让整次摄取产出全是噪声的 chunk。
 *
 * 验收标准（spec）→ 本文件的分组：
 *  - 规则模式对 fixtures 噪声样例去噪正确      → 『8 个噪声场景』
 *  - 保留能力：代码块 / Markdown 结构不被破坏  → 『保留能力』
 *  - LLM 模式：mock LLM 调用 + `refined_by: llm` → 『LLM 模式』
 *  - 降级：LLM 失败回退规则 + `refined_by: rule` + 原因 → 『LLM 模式』
 *  - 配置开关 `ingestion.chunk_refiner.use_llm` → 『配置与工厂』
 *  - 单块异常不影响其他块                     → transform-contract.test.ts（模板方法的共享行为）
 */
import { describe, expect, it } from 'vitest';

import { TraceContext } from '@/core/trace/trace_context';
import { parseChunk } from '@/core/types';
import { ChunkRefiner, createChunkRefiner } from '@/ingestion/transform/chunk_refiner';
import { LibsError } from '@/libs/errors';

import { makeChunk, makeChunks } from '../fixtures/chunk';
import { FakeLLM } from '../fixtures/llm';
import noisyChunks from '../fixtures/noisy_chunks.json';

interface NoiseScenario {
  description: string;
  text: string;
  expected: string;
}

const SCENARIOS = Object.entries(noisyChunks as Record<string, NoiseScenario>);

/** 规则版（LLM 关闭）—— 大多数用例只需要它 */
const ruleOnly = (): ChunkRefiner => new ChunkRefiner({ useLlm: false });

describe('C5 · 规则去噪：8 个噪声场景（tests/fixtures/noisy_chunks.json）', () => {
  it.each(SCENARIOS)('场景 %s：清理结果与 fixture 的 expected 一致', (_name, scenario) => {
    expect(ruleOnly().refineText(scenario.text)).toBe(scenario.expected);
  });

  it('幂等：清理两次结果相同（规则版必须确定性，否则每次重跑都生成新内容）', () => {
    const refiner = ruleOnly();
    for (const [, scenario] of SCENARIOS) {
      const once = refiner.refineText(scenario.text);
      expect(refiner.refineText(once)).toBe(once);
    }
  });
});

describe('C5 · 保留能力（不许过度清理）', () => {
  it('代码块内部一个字节都不改（占位符先藏后放），且输出不泄漏占位符', () => {
    const scenario = (noisyChunks as Record<string, NoiseScenario>)['code_blocks']!;

    const refined = ruleOnly().refineText(scenario.text);

    expect(refined).toContain('```ts\nfunction add(a: number, b: number) {\n\n\n  return a + b;   \n}\n```');
    expect(refined).not.toContain('\u0000');
  });

  it('行内代码也保护：`pnpm install` 不会被空白规整动到', () => {
    const scenario = (noisyChunks as Record<string, NoiseScenario>)['clean_text']!;

    expect(ruleOnly().refineText(scenario.text)).toContain('`pnpm install`');
  });

  it('Markdown 结构（标题 / 有序列表 / 引用）完整保留', () => {
    const scenario = (noisyChunks as Record<string, NoiseScenario>)['clean_text']!;

    const refined = ruleOnly().refineText(scenario.text);

    expect(refined).toContain('## 安装步骤');
    expect(refined).toContain('1. 安装依赖');
    expect(refined).toContain('> 注意：Node 版本要求 24。');
  });

  it('空文本 / 纯空白 → 原样返回（不产出空 chunk 文本）', () => {
    expect(ruleOnly().refineText('')).toBe('');
    expect(ruleOnly().refineText('   \n\n\t ')).toBe('   \n\n\t ');
  });

  it('整块都是噪声（只剩页码与分隔线）→ 保留原文，宁可留噪声也不凭空清空', () => {
    const onlyNoise = '第 1 页\n\n---\n\n- 2 -';

    // 规则清理的结果是空串 → 回退原文
    expect(ruleOnly().refineText(onlyNoise)).toBe(onlyNoise);
  });

  it('OCR 错字不修（改字就是编造）：错误文本原样留下，交给 LLM', () => {
    const scenario = (noisyChunks as Record<string, NoiseScenario>)['ocr_errors']!;

    expect(ruleOnly().refineText(scenario.text)).toContain('Machine Leaming');
    expect(ruleOnly().refineText(scenario.text)).toContain('具中');
  });
});

// ---------------------------------------------------------------------------
// 页眉为什么单独一组：**单块看不出它是页眉**。
// 「RAG 技术白皮书 | 内部资料」形状合法、不像页码，规则正则无从下手；
// 但它在每一页的同一位置重复出现 —— 所以判定要跨块统计（transform 拿到全部 chunk）。
// ---------------------------------------------------------------------------
describe('C5 · 页眉判定（跨块重复行统计）', () => {
  const HEADER = 'RAG 技术白皮书 | 内部资料';
  const trace = (): TraceContext => new TraceContext();

  it('同一短行在 ≥2 个 chunk 里重复出现 → 判为页眉，逐块删掉', async () => {
    const chunks = makeChunks([
      `${HEADER}\n\n第一页的正文内容。\n\n第 3 页 / 共 10 页`,
      `${HEADER}\n\n第二页的正文内容。\n\n第 4 页 / 共 10 页`,
      `${HEADER}\n\n第三页的正文内容。`,
    ]);

    const refined = await ruleOnly().transform(chunks, trace());

    expect(refined.map((chunk) => chunk.text)).toEqual([
      '第一页的正文内容。',
      '第二页的正文内容。',
      '第三页的正文内容。',
    ]);
  });

  it('只出现一次的短行不算页眉 → 保留（否则会把普通的一句话删掉）', async () => {
    const chunks = makeChunks([`${HEADER}\n\n第一页正文。`, '第二页正文。']);

    const refined = await ruleOnly().transform(chunks, trace());

    expect(refined[0]?.text).toContain(HEADER);
  });

  it('重复的 Markdown 结构行（标题）不当页眉删', async () => {
    const chunks = makeChunks(['## 小结\n\n第一块正文。', '## 小结\n\n第二块正文。']);

    const refined = await ruleOnly().transform(chunks, trace());

    expect(refined.every((chunk) => chunk.text.startsWith('## 小结'))).toBe(true);
  });

  it('重复的超长行（> 60 字符）保留：那可能是正常的重复段落，不是页眉', async () => {
    const longLine = `这是一段很长的重复说明文字，用来确认跨块重复统计不会误删正文段落：${'细节'.repeat(20)}`;
    const chunks = makeChunks([`${longLine}\n\n第一块正文。`, `${longLine}\n\n第二块正文。`]);

    const refined = await ruleOnly().transform(chunks, trace());

    expect(refined[0]?.text).toContain(longLine);
  });
});

describe('C5 · transform 契约', () => {
  it('数量 / 顺序 / id 不变，且每块仍能过 zod 的 parseChunk', async () => {
    const chunks = makeChunks(['第一块。   ', '第 1 页\n\n第二块。', '第三块。']);
    const refined = await ruleOnly().transform(chunks, new TraceContext());

    expect(refined.map((chunk) => chunk.id)).toEqual(chunks.map((chunk) => chunk.id));
    expect(refined.map((chunk) => chunk.metadata['chunk_index'])).toEqual([0, 1, 2]);
    for (const chunk of refined) {
      expect(() => parseChunk(chunk)).not.toThrow();
    }
  });

  it('不修改入参 chunk（深拷贝后再改）', async () => {
    const chunks = makeChunks(['第一块。   ']);
    const snapshot = JSON.stringify(chunks);

    await ruleOnly().transform(chunks, new TraceContext());

    expect(JSON.stringify(chunks)).toBe(snapshot);
  });

  it('metadata 标记 refined_by = rule，并记下删了多少字符', async () => {
    const [chunk] = await ruleOnly().transform(makeChunks(['正文。   \n\n\n\n']), new TraceContext());

    expect(chunk?.text).toBe('正文。');
    expect(chunk?.metadata['refined_by']).toBe('rule');
    expect(chunk?.metadata['refined_chars_removed']).toBe('正文。   \n\n\n\n'.length - '正文。'.length);
  });

  it('offset / source_ref 保持原样：id 与 offset 锚的是「切分时的原文」', async () => {
    const [chunk] = await ruleOnly().transform(makeChunks(['正文。   \n\n\n\n']), new TraceContext());

    expect(chunk?.id).toBe('doc1234_0000_00000000');
    expect(chunk?.start_offset).toBe(0);
    expect(chunk?.source_ref).toBe('doc1234');
  });

  it('空输入 → []，且不产生 trace 阶段记录', async () => {
    const trace = new TraceContext();

    await expect(ruleOnly().transform([], trace)).resolves.toEqual([]);
    expect(trace.toDict().stages).toEqual([]);
  });

  it('trace 记一条 chunk_refiner，data 里有 chunk_count', async () => {
    const trace = new TraceContext();

    await ruleOnly().transform(makeChunks(['一。', '二。']), trace);

    const stage = trace.toDict().stages.find((record) => record.stage === 'chunk_refiner');
    expect(stage).toBeDefined();
    expect(stage?.data?.['chunk_count']).toBe(2);
    expect(stage?.error).toBeUndefined();
  });
});

describe('C5 · LLM 模式（FakeLLM，不联网）', () => {
  const PROMPT = '清理下面的文本，只输出正文。\n\n{text}';
  const llmRefiner = (llm: FakeLLM): ChunkRefiner =>
    new ChunkRefiner({ useLlm: true, llm, promptTemplate: PROMPT });

  it('成功：text = 模型回答，metadata 标 refined_by = llm', async () => {
    const llm = new FakeLLM('LLM 清理后的正文。');

    const [chunk] = await llmRefiner(llm).transform(makeChunks(['正文。']), new TraceContext());

    expect(chunk?.text).toBe('LLM 清理后的正文。');
    expect(chunk?.metadata['refined_by']).toBe('llm');
    expect(chunk?.metadata['refine_fallback_reason']).toBeUndefined();
  });

  it('LLM 吃的是「规则清洗后的文本」：prompt 里不该再出现页脚', async () => {
    const llm = new FakeLLM('ok');

    await llmRefiner(llm).transform(
      makeChunks(['第 3 页 / 共 10 页\n\n正文内容。   \n\n\n\n']),
      new TraceContext(),
    );

    expect(llm.lastUserPrompt).toContain('正文内容。');
    expect(llm.lastUserPrompt).not.toContain('第 3 页');
    expect(llm.lastUserPrompt.startsWith('清理下面的文本')).toBe(true);
  });

  it('每个 chunk 一次 chat，输出顺序与输入一致', async () => {
    let call = 0;
    const llm = new FakeLLM(() => `第${++call}块精炼`);

    const refined = await llmRefiner(llm).transform(
      makeChunks(['甲。', '乙。', '丙。']),
      new TraceContext(),
    );

    expect(llm.calls).toHaveLength(3);
    expect(refined.map((chunk) => chunk.text)).toEqual(['第1块精炼', '第2块精炼', '第3块精炼']);
  });

  it('**降级**：LLM 抛错 → 回退规则结果，标 refined_by = rule + 原因', async () => {
    const llm = new FakeLLM(new Error('余额不足'));

    const [chunk] = await llmRefiner(llm).transform(
      makeChunks(['正文。   \n\n\n\n']),
      new TraceContext(),
    );

    expect(chunk?.text).toBe('正文。'); // 规则结果，不是原文
    expect(chunk?.metadata['refined_by']).toBe('rule');
    expect(String(chunk?.metadata['refine_fallback_reason'])).toContain('余额不足');
  });

  it('**降级**：LLM 返回空白 → 也按失败处理（不能拿空串覆盖内容）', async () => {
    const llm = new FakeLLM('   \n  ');

    const [chunk] = await llmRefiner(llm).transform(makeChunks(['正文。']), new TraceContext());

    expect(chunk?.text).toBe('正文。');
    expect(chunk?.metadata['refined_by']).toBe('rule');
    expect(chunk?.metadata['refine_fallback_reason']).toBeDefined();
  });

  it('trace 记 chunk_refiner.llm：调用次数与降级次数（部分失败也要看得出来）', async () => {
    let call = 0;
    const llm = new FakeLLM(() => (++call === 2 ? new Error('第二条挂了') : `第${call}条成功`));
    const trace = new TraceContext();

    const refined = await llmRefiner(llm).transform(makeChunks(['一。', '二。', '三。']), trace);

    expect(refined.map((chunk) => chunk.metadata['refined_by'])).toEqual(['llm', 'rule', 'llm']);
    const stage = trace.toDict().stages.find((record) => record.stage === 'chunk_refiner.llm');
    expect(stage?.data).toEqual({ llm_calls: 3, llm_fallbacks: 1 });
  });

  it('use_llm: false 时即使注入了 llm 也一次 chat 都不发（配置开关是唯一权威）', async () => {
    const llm = new FakeLLM('不该被调用');

    const [chunk] = await new ChunkRefiner({ useLlm: false, llm, promptTemplate: PROMPT }).transform(
      makeChunks(['正文。']),
      new TraceContext(),
    );

    expect(llm.calls).toHaveLength(0);
    expect(chunk?.metadata['refined_by']).toBe('rule');
  });
});

describe('C5 · 配置与工厂', () => {
  it('use_llm: false 时不读 prompt 文件（路径不存在也无所谓）', async () => {
    const refiner = await createChunkRefiner(
      { use_llm: false },
      { promptPath: '/definitely/not/here/chunk_refinement.txt' },
    );

    expect(refiner.refineText('正文。   ')).toBe('正文。');
  });

  it('use_llm: true 但没注入 llm → 构造期报错（接线错了要 fail fast）', async () => {
    await expect(createChunkRefiner({ use_llm: true })).rejects.toBeInstanceOf(LibsError);
  });

  it('use_llm: true 时从 config/prompts/chunk_refinement.txt 加载模板', async () => {
    const llm = new FakeLLM('ok');
    const refiner = await createChunkRefiner({ use_llm: true }, { llm });

    await refiner.transform(makeChunks(['正文。']), new TraceContext());

    // 模板内容来自文件（含 {text}），渲染后带着 chunk 文本
    expect(llm.lastUserPrompt).toContain('不改变事实');
    expect(llm.lastUserPrompt).toContain('正文。');
  });

  it('模板里没有 {text} 占位符 → 构造期报错（否则永远只发指令不发文本）', () => {
    expect(
      () => new ChunkRefiner({ useLlm: true, llm: new FakeLLM('ok'), promptTemplate: '没有占位符' }),
    ).toThrow(LibsError);
  });

  it('prompt 文件不存在 → 用内置兜底模板（warn 一条），不抛错', async () => {
    const llm = new FakeLLM('兜底模板也能跑');
    const refiner = await createChunkRefiner(
      { use_llm: true },
      { llm, promptPath: '/definitely/not/here/chunk_refinement.txt' },
    );

    const [chunk] = await refiner.transform(makeChunks(['正文。']), new TraceContext());

    expect(chunk?.text).toBe('兜底模板也能跑');
    expect(llm.lastUserPrompt).toContain('正文。');
  });
});
