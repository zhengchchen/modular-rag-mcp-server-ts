/**
 * 课 3 · 分词口径（C6 高频词 + C9 稀疏编码共用）
 *
 * 为什么要单独一个文件 + 单独一层：BM25 的 tf 是「**词项**出现次数」，
 * 词项怎么切直接决定检索行为（切错了，索引里全是单字或整句）。
 * 把口径收在一处，C9 建索引、课 4 查索引、C6 提 tags 用的是同一份规则，
 * 不会出现「建索引用一种切法、查询用另一种」这种永远查不中的经典事故。
 *
 * 中文不能按空格切（`知识库检索` 是一个整串），Node 24 内置的
 * `Intl.Segmenter('zh', { granularity: 'word' })` 就是 ICU 的中文词典分词，
 * 零依赖、够用（对比 Python 原版的 jieba：JS 侧没有同等的纯 JS 实现）。
 */
import { describe, expect, it } from 'vitest';

import { tokenize } from '@/core/tokenizer';

describe('课 3 · tokenize（文本 → 词项）', () => {
  it('英文按词切并统一小写（大小写不同的同一个词必须被检索到一起）', () => {
    expect(tokenize('Hello World HELLO')).toEqual(['hello', 'world', 'hello']);
  });

  it('中文按词切（不是按字），且保留顺序', () => {
    const tokens = tokenize('知识库检索系统 支持 检索');

    expect(tokens.length).toBeGreaterThan(1); // 不是整串一个 token
    expect(tokens.every((token) => token.length >= 2)).toBe(true); // 单字被丢掉
    expect(tokens.at(-1)).toBe('检索'); // 顺序保持：最后一个词在最后
  });

  it('单字不成词：minLength 默认 2', () => {
    expect(tokenize('a b c')).toEqual([]);
    expect(tokenize('的 了 在')).toEqual([]);
  });

  it('纯数字 token 被丢掉（年份 / 编号不该进 BM25 倒排）', () => {
    expect(tokenize('MCP 2026 协议')).toEqual(['mcp', '协议']);
  });

  it('中英混排：两类词都拿到', () => {
    const tokens = tokenize('MCP Server 是知识库协议');

    expect(tokens).toContain('mcp');
    expect(tokens).toContain('server');
    expect(tokens.some((token) => token !== 'mcp' && token !== 'server')).toBe(true);
  });

  it('默认剔除 `[IMAGE: id]` 占位符（否则 "image" 和 hash 串会进索引）', () => {
    const tokens = tokenize('销售分析[IMAGE: 3f2a1b_a1_0]如下');

    expect(tokens).not.toContain('image');
    expect(tokens.some((token) => token.includes('3f2a1b'))).toBe(false);
    expect(tokens.length).toBeGreaterThan(0);
  });

  it('可以关掉占位符剔除（要索引占位符本身时）', () => {
    const tokens = tokenize('正文[IMAGE: 3f2a1b_a1_0]结束', { stripPlaceholders: false });

    expect(tokens).toContain('image');
  });

  it('minLength / dropNumeric 可覆盖（单字与数字能留下来）', () => {
    expect(tokenize('a 2026 中文', { minLength: 1, dropNumeric: false })).toEqual([
      'a',
      '2026',
      '中文',
    ]);
  });

  it('空串 / 纯空白 / 纯符号 → []（不崩，也不产生空 token）', () => {
    expect(tokenize('')).toEqual([]);
    expect(tokenize('   \n\t  ')).toEqual([]);
    expect(tokenize('!!! ??? ——')).toEqual([]);
  });

  it('任何 token 都来自原文（只是做了小写化，不做同义词 / 词形还原）', () => {
    const text = 'MCP Server 与 VectorStore 的对接';
    const lowered = text.toLowerCase();

    for (const token of tokenize(text)) {
      expect(lowered).toContain(token);
    }
  });
});
