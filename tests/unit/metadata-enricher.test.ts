/**
 * C6 · MetadataEnricher（DEV_SPEC C6 / 行 2520-2529）
 *
 * 为什么要有「规则兜底 + LLM 增强」两层：
 *  - title / summary / tags 是检索侧用来展示与过滤的字段（MCP 返回里就有），
 *    所以**必须保证非空**；
 *  - 但 LLM 会挂、会返回垃圾 JSON，一旦失败不能让 ingestion 崩，也不能让这三个字段
 *    变成空值（下游 Dashboard / MCP 都会读）。
 *  → 规则层保证「有」，LLM 层负责「好」，失败就退回规则层并留下原因。
 *
 * 验收标准（spec）：
 *  - 规则模式：输出含 `title/summary/tags`（至少非空）
 *  - LLM 模式：真实调用（这里用高质量 Mock）+ 生成语义化 metadata
 *  - 降级：LLM 失败回退规则结果，可在 metadata 标降级原因，不抛致命异常
 */
import { describe, expect, it } from 'vitest';

import { TraceContext } from '@/core/trace/trace_context';
import {
  MetadataEnricher,
  createMetadataEnricher,
} from '@/ingestion/transform/metadata_enricher';
import { LibsError } from '@/libs/errors';

import { makeChunk, makeChunks } from '../fixtures/chunk';
import { FakeLLM } from '../fixtures/llm';

const ruleOnly = (): MetadataEnricher => new MetadataEnricher({ useLlm: false });

const CHUNK_TEXT = '## 安装步骤\n\n先安装依赖，然后运行测试。安装依赖使用 pnpm。';

describe('C6 · 规则模式（兜底，永远有 title / summary / tags）', () => {
  it('title 取 chunk 里的第一个 Markdown 标题', async () => {
    const [chunk] = await ruleOnly().transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['title']).toBe('安装步骤');
  });

  it('文档级 title 不丢：挪到 doc_title（原字段来自 loader）', async () => {
    const [chunk] = await ruleOnly().transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['doc_title']).toBe('sample');
  });

  it('没有 Markdown 标题 → title 退回文档级 title', async () => {
    const [chunk] = await ruleOnly().transform(
      makeChunks(['这是一段没有标题的普通正文。']),
      new TraceContext(),
    );

    expect(chunk?.metadata['title']).toBe('sample');
  });

  it('连文档级 title 都没有 → 退回正文首行（截断 40 字），保证非空', async () => {
    const [chunk] = await ruleOnly().transform(
      [makeChunk(`${'很长的一句话'.repeat(20)}`, { metadata: { title: undefined } })],
      new TraceContext(),
    );

    const title = String(chunk?.metadata['title']);
    expect(title.length).toBeGreaterThan(0);
    expect(title.length).toBeLessThanOrEqual(41);
  });

  it('summary 非空；超长正文截断到 120 字并加省略号', async () => {
    const body = `## 摘要测试\n\n${'这是一段用于验证摘要截断的长正文。'.repeat(20)}`;

    const [chunk] = await ruleOnly().transform(makeChunks([body]), new TraceContext());

    const summary = String(chunk?.metadata['summary']);
    expect(summary.length).toBeGreaterThan(0);
    expect(summary.length).toBeLessThanOrEqual(121);
    expect(summary.endsWith('…')).toBe(true);
  });

  it('tags 非空、去重、都是非空字符串（最多 5 个）', async () => {
    const [chunk] = await ruleOnly().transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    const tags = chunk?.metadata['tags'] as string[];
    expect(Array.isArray(tags)).toBe(true);
    expect(tags.length).toBeGreaterThan(0);
    expect(tags.length).toBeLessThanOrEqual(5);
    expect(new Set(tags).size).toBe(tags.length);
    expect(tags.every((tag) => typeof tag === 'string' && tag.trim() !== '')).toBe(true);
  });

  it('空文本 chunk 也不崩：title / summary / tags 仍然非空', async () => {
    const [chunk] = await ruleOnly().transform(makeChunks(['']), new TraceContext());

    expect(String(chunk?.metadata['title']).length).toBeGreaterThan(0);
    expect(String(chunk?.metadata['summary']).length).toBeGreaterThan(0);
    expect((chunk?.metadata['tags'] as string[]).length).toBeGreaterThan(0);
  });

  it('标记 enriched_by = rule，且不改 chunk.text / id / offset', async () => {
    const chunks = makeChunks([CHUNK_TEXT]);
    const [chunk] = await ruleOnly().transform(chunks, new TraceContext());

    expect(chunk?.metadata['enriched_by']).toBe('rule');
    expect(chunk?.text).toBe(CHUNK_TEXT);
    expect(chunk?.id).toBe(chunks[0]?.id);
    expect(chunk?.start_offset).toBe(chunks[0]?.start_offset);
  });

  it('文档级已有的 tags 会被沿用（不再瞎抽关键词）', async () => {
    const [chunk] = await ruleOnly().transform(
      [makeChunk(CHUNK_TEXT, { metadata: { tags: ['人工标注', 'RAG'] } })],
      new TraceContext(),
    );

    expect(chunk?.metadata['tags']).toEqual(['人工标注', 'RAG']);
  });
});

describe('C6 · LLM 模式（FakeLLM 返回 JSON）', () => {
  const PROMPT = '为下面的片段生成 title / summary / tags，输出 JSON。\n\n{text}';
  const llmEnricher = (llm: FakeLLM): MetadataEnricher =>
    new MetadataEnricher({ useLlm: true, llm, promptTemplate: PROMPT });

  const GOOD_REPLY = JSON.stringify({
    title: 'pnpm 安装与测试流程',
    summary: '先装依赖再跑测试，依赖管理用 pnpm。',
    tags: ['pnpm', '安装', '测试'],
  });

  it('合法 JSON → 采用 LLM 结果，标 enriched_by = llm', async () => {
    const llm = new FakeLLM(GOOD_REPLY);

    const [chunk] = await llmEnricher(llm).transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['title']).toBe('pnpm 安装与测试流程');
    expect(chunk?.metadata['summary']).toBe('先装依赖再跑测试，依赖管理用 pnpm。');
    expect(chunk?.metadata['tags']).toEqual(['pnpm', '安装', '测试']);
    expect(chunk?.metadata['enriched_by']).toBe('llm');
    expect(chunk?.metadata['enrich_fallback_reason']).toBeUndefined();
  });

  it('prompt 里带着 chunk 正文（否则 LLM 无从下手）', async () => {
    const llm = new FakeLLM(GOOD_REPLY);

    await llmEnricher(llm).transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(llm.lastUserPrompt).toContain('## 安装步骤');
    expect(llm.lastUserPrompt.startsWith('为下面的片段生成')).toBe(true);
  });

  it('答案被 ```json 围栏包住 → 也能解析（LLM 常见坏毛病）', async () => {
    const llm = new FakeLLM(`\`\`\`json\n${GOOD_REPLY}\n\`\`\``);

    const [chunk] = await llmEnricher(llm).transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['title']).toBe('pnpm 安装与测试流程');
    expect(chunk?.metadata['enriched_by']).toBe('llm');
  });

  it('tags 去重、丢空串、超 5 个截断', async () => {
    const llm = new FakeLLM(
      JSON.stringify({ title: 't', summary: 's', tags: ['a', 'a', '  ', 'b', 'c', 'd', 'e', 'f'] }),
    );

    const [chunk] = await llmEnricher(llm).transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['tags']).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('**降级**：不是 JSON → 回退规则结果 + 原因', async () => {
    const llm = new FakeLLM('我觉得这段文字讲的是安装步骤。');

    const [chunk] = await llmEnricher(llm).transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['title']).toBe('安装步骤'); // 规则结果
    expect(chunk?.metadata['enriched_by']).toBe('rule');
    expect(String(chunk?.metadata['enrich_fallback_reason'])).toContain('JSON');
  });

  it('**降级**：JSON 合法但字段不合格（tags 不是数组）→ 回退规则结果', async () => {
    const llm = new FakeLLM(JSON.stringify({ title: 't', summary: 's', tags: 'pnpm' }));

    const [chunk] = await llmEnricher(llm).transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['title']).toBe('安装步骤');
    expect(chunk?.metadata['enriched_by']).toBe('rule');
    expect(chunk?.metadata['enrich_fallback_reason']).toBeDefined();
  });

  it('**降级**：title 是空白串 → 回退规则结果（展示字段不能变空）', async () => {
    const llm = new FakeLLM(JSON.stringify({ title: '   ', summary: 's', tags: ['a'] }));

    const [chunk] = await llmEnricher(llm).transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['title']).toBe('安装步骤');
    expect(chunk?.metadata['enriched_by']).toBe('rule');
  });

  it('**降级**：LLM 抛错 → 回退规则结果 + 原因（不阻塞 ingestion）', async () => {
    const llm = new FakeLLM(new Error('connect ECONNREFUSED'));

    const [chunk] = await llmEnricher(llm).transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['title']).toBe('安装步骤');
    expect(chunk?.metadata['enriched_by']).toBe('rule');
    expect(String(chunk?.metadata['enrich_fallback_reason'])).toContain('ECONNREFUSED');
  });

  it('每块一次 chat；某块失败只影响自己（其他块仍是 llm）', async () => {
    let call = 0;
    const llm = new FakeLLM(() => (++call === 2 ? new Error('第二条挂了') : GOOD_REPLY));
    const trace = new TraceContext();

    const chunks = makeChunks([CHUNK_TEXT, CHUNK_TEXT, CHUNK_TEXT]);
    const refined = await llmEnricher(llm).transform(chunks, trace);

    expect(llm.calls).toHaveLength(3);
    expect(refined.map((chunk) => chunk.metadata['enriched_by'])).toEqual(['llm', 'rule', 'llm']);
    const stage = trace.toDict().stages.find((record) => record.stage === 'metadata_enricher.llm');
    expect(stage?.data).toEqual({ llm_calls: 3, llm_fallbacks: 1 });
  });

  it('use_llm: false 时即使注入了 llm 也一次 chat 都不发', async () => {
    const llm = new FakeLLM('不该被调用');

    const [chunk] = await new MetadataEnricher({
      useLlm: false,
      llm,
      promptTemplate: PROMPT,
    }).transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(llm.calls).toHaveLength(0);
    expect(chunk?.metadata['enriched_by']).toBe('rule');
  });
});

describe('C6 · 配置与工厂', () => {
  it('use_llm: false 时不读 prompt 文件', async () => {
    const enricher = await createMetadataEnricher(
      { use_llm: false },
      { promptPath: '/definitely/not/here/metadata_enrichment.txt' },
    );

    const [chunk] = await enricher.transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['title']).toBe('安装步骤');
  });

  it('use_llm: true 但没注入 llm → 构造期报错（fail fast）', async () => {
    await expect(createMetadataEnricher({ use_llm: true })).rejects.toBeInstanceOf(LibsError);
  });

  it('use_llm: true 时从 config/prompts/metadata_enrichment.txt 加载模板', async () => {
    const llm = new FakeLLM(JSON.stringify({ title: 't', summary: 's', tags: ['a'] }));
    const enricher = await createMetadataEnricher({ use_llm: true }, { llm });

    await enricher.transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(llm.lastUserPrompt).toContain('JSON');
    expect(llm.lastUserPrompt).toContain('## 安装步骤');
  });

  it('模板缺 {text} → 构造期报错', () => {
    expect(
      () =>
        new MetadataEnricher({ useLlm: true, llm: new FakeLLM('{}'), promptTemplate: '没有占位符' }),
    ).toThrow(LibsError);
  });

  it('prompt 文件不存在 → 内置兜底模板，不抛错', async () => {
    const llm = new FakeLLM(
      JSON.stringify({ title: '兜底', summary: '兜底摘要', tags: ['兜底'] }),
    );
    const enricher = await createMetadataEnricher(
      { use_llm: true },
      { llm, promptPath: '/definitely/not/here/metadata_enrichment.txt' },
    );

    const [chunk] = await enricher.transform(makeChunks([CHUNK_TEXT]), new TraceContext());

    expect(chunk?.metadata['title']).toBe('兜底');
    expect(llm.lastUserPrompt).toContain('## 安装步骤');
  });
});
