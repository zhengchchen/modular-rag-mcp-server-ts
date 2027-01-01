/**
 * E3 · ResponseBuilder + CitationGenerator（DEV_SPEC E3，课 1 只留了占位）
 *
 * 两件纯函数，职责分得很清（面试可讲「为什么拆两个」）：
 *  - `buildCitations(results)`：`RetrievalResult[]` → `citations[]`（**结构化**，给 Client 解析；
 *    字段与 spec 3.2.5 一致：id / source / page? / chunk_id / text / score）；
 *  - `buildMarkdown(...)`：同一批结果 → **人类可读**的 Markdown，用 `[1] [2]` 标注引用编号，
 *    编号与 citations 的 `id` 严格对应（这是「引用可核对」的前提）。
 *
 * 为什么引用编号从 1 开始：Markdown 里 `[1]` 是给人看的自然编号，0 起会让人以为「这是第 0 条」。
 * 为什么片段要截断：`content[0]` 会被塞进模型上下文，整篇 chunk 直接灌进去既贵又吵。
 */
import { describe, expect, it } from 'vitest';

import type { RetrievalResult } from '@/core/types';
import { buildCitations } from '@/mcp_server/response/citation_generator';
import { buildMarkdown, buildQueryResponse } from '@/mcp_server/response/response_builder';

function hit(
  chunk_id: string,
  score: number,
  metadata: Record<string, unknown> = {},
  text = `${chunk_id} 的正文`,
): RetrievalResult {
  return { chunk_id, score, text, metadata };
}

const RESULTS: RetrievalResult[] = [
  hit('c1', 0.91, { source_path: 'docs/guide.md', page: 3 }),
  hit('c2', 0.55, { source_path: 'docs/api.md' }),
];

describe('E3 · CitationGenerator（结构化引用）', () => {
  it('id 从 1 开始、顺序与输入一致，source 取 metadata.source_path', () => {
    const citations = buildCitations(RESULTS);

    expect(citations).toHaveLength(2);
    expect(citations[0]).toMatchObject({
      id: 1,
      source: 'docs/guide.md',
      page: 3,
      chunk_id: 'c1',
      score: 0.91,
    });
    expect(citations[1]).toMatchObject({ id: 2, source: 'docs/api.md', chunk_id: 'c2' });
    expect(citations[1]?.page).toBeUndefined(); // 没有页码就不编一个
  });

  it('没有 source_path 时退到 title；两个都没有用「未知来源」', () => {
    const citations = buildCitations([
      hit('c1', 0.5, { title: '入门指南' }),
      hit('c2', 0.4, {}),
    ]);

    expect(citations[0]?.source).toBe('入门指南');
    expect(citations[1]?.source).toBe('（未知来源）');
  });

  it('长正文按 maxChars 截断并加省略号（短正文原样保留）', () => {
    const citations = buildCitations([hit('c1', 0.5, {}, 'abcdefghijklmnop'), hit('c2', 0.4, {}, '短')], {
      maxChars: 10,
    });

    expect(citations[0]?.text).toBe('abcdefghij…'); // 10 个字符 + 省略号
    expect(citations[1]?.text).toBe('短');
  });

  it('空结果 → 空数组（不是 undefined）', () => {
    expect(buildCitations([])).toEqual([]);
  });
});

describe('E3 · ResponseBuilder（Markdown + structuredContent）', () => {
  it('Markdown 带 [1] [2] 标注与来源，且编号与 citations 对齐', () => {
    const citations = buildCitations(RESULTS);
    const markdown = buildMarkdown({ query: '怎么做混合检索', results: RESULTS, citations });

    expect(markdown).toContain('怎么做混合检索');
    expect(markdown).toContain('[1]');
    expect(markdown).toContain('[2]');
    expect(markdown).toContain('docs/guide.md');
    expect(markdown).toContain('c1 的正文');
  });

  it('空结果 → 可读的「未找到」提示（含 query 与下一步建议），不抛错', () => {
    const markdown = buildMarkdown({ query: '一个查不到的问题', results: [], citations: [] });

    expect(markdown).toContain('一个查不到的问题');
    expect(markdown).toContain('未找到');
    expect(markdown).toContain('ingest'); // 告诉用户下一步做什么
  });

  it('精排回退时在末尾提示（backend / 原因），不让降级隐形', () => {
    const citations = buildCitations(RESULTS);
    const markdown = buildMarkdown({
      query: 'q',
      results: RESULTS,
      citations,
      rerank: { backend: 'llm', fallback: true, fallback_reason: 'LibsError: 超时' },
    });

    expect(markdown).toContain('精排');
    expect(markdown).toContain('llm');
    expect(markdown).toContain('LibsError: 超时');
  });

  it('buildQueryResponse：content[0] 是 Markdown，structuredContent 带 answer / citations / query / status', () => {
    const citations = buildCitations(RESULTS);

    const response = buildQueryResponse({ query: 'q', results: RESULTS, citations });

    expect(response.content[0]).toMatchObject({ type: 'text' });
    expect(response.structuredContent).toMatchObject({
      query: 'q',
      status: 'ok',
      citations,
    });
    expect(typeof response.structuredContent?.['answer']).toBe('string');
  });

  it('buildQueryResponse：无命中时 status = no_results（Client 可据此分支）', () => {
    const response = buildQueryResponse({ query: 'q', results: [], citations: [] });

    expect(response.structuredContent?.['status']).toBe('no_results');
    expect(response.structuredContent?.['citations']).toEqual([]);
  });
});
