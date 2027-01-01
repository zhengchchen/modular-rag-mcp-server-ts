/**
 * 课 4 · D1 QueryProcessor（查询预处理：keywords + filters）
 *
 * 为什么这一层值得单独存在（而不是「检索前随手 split 一下」）：
 *  1. **同一份分词口径**：BM25 的 tf 是「词项」次数。C9 建索引用 `core/tokenizer`，
 *     查询端必须用**同一份**（否则 `知识库` vs `知识`+`库` 永远对不上，表现为「明明有这个词却查不到」）。
 *     所以这里默认注入 `tokenize`，测试里换成「按空格切」把断言从 ICU 的切分结果上解耦。
 *  2. **dense 与 sparse 吃的东西不一样**：sparse 要关键词（去重、小写），dense 要**原始问句**
 *     （embedding 模型自己懂语义，去词 / 改写反而丢信息）→ 所以 `ProcessedQuery` 同时给 `original` 与 `keywords`。
 *  3. **filters 是「结构」不是「语义」**：本层只负责校验 + 拷贝，不解释字段含义
 *     （哪些键可过滤、怎么过滤是 D5 HybridSearch 后置过滤的事）。
 *
 * 停用词表**故意不做**（决定记录在 AGENTS.md）：`tokenizer` 的 `minLength=2` + 丢纯数字
 * 已经挡掉绝大多数噪声；词表要么靠猜、要么要数据 —— 等课 6 有评估指标再决定。
 */
import { describe, expect, it } from 'vitest';

import { QueryProcessor } from '@/core/query_engine/query_processor';
import { LibsError } from '@/libs/errors';

/** 注入的分词器：按空白切 + 小写化（让断言与 ICU 的切分结果解耦，同 C9 SparseEncoder 的做法） */
const bySpace = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token !== '');

describe('课 4 · D1 QueryProcessor（keywords）', () => {
  it('关键词去重且保序（同一个词问两遍只算一次，顺序按首次出现）', () => {
    const processor = new QueryProcessor({ tokenize: bySpace });

    const processed = processor.process('BM25 RRF BM25 融合 RRF');

    expect(processed.keywords).toEqual(['bm25', 'rrf', '融合']);
  });

  it('original 原样保留（dense 检索用的是问句本身，不去词、不 trim、不改大小写）', () => {
    const processor = new QueryProcessor({ tokenize: bySpace });
    const query = '  如何配置 Azure OpenAI？  ';

    const processed = processor.process(query);

    expect(processed.original).toBe(query);
  });

  it('默认分词器 = core/tokenizer：中文问句能被切出多个词项，大小写归一', () => {
    const processor = new QueryProcessor();

    const processed = processor.process('MCP Server 的 RAG 检索流程');

    expect(processed.keywords).toContain('mcp');
    expect(processed.keywords).toContain('server');
    expect(processed.keywords.length).toBeGreaterThan(2); // 中文不是整句一个 token
    expect(new Set(processed.keywords).size).toBe(processed.keywords.length); // 无重复
  });

  it('`[IMAGE: id]` 占位符不进关键词（那是给检索侧看的标记，不是语义内容）', () => {
    const processor = new QueryProcessor();

    const processed = processor.process('销售分析[IMAGE: 3f2a1b_a1_0]怎么做');

    expect(processed.keywords).not.toContain('image');
    expect(processed.keywords.some((keyword) => keyword.includes('3f2a1b'))).toBe(false);
    expect(processed.keywords.length).toBeGreaterThan(0);
  });

  it('空串 / 纯空白 / 纯标点 → keywords 为空数组，**不抛错**（交给上层决定怎么提示用户）', () => {
    const processor = new QueryProcessor();

    for (const query of ['', '   \n\t ', '??? —— !!!']) {
      const processed = processor.process(query);

      expect(processed.keywords).toEqual([]);
      expect(processed.original).toBe(query); // 原文照样带着，便于上层回显
    }
  });

  it('maxKeywords 生效：只留前 N 个（防止把整篇文档当查询词扫索引）', () => {
    const processor = new QueryProcessor({ tokenize: bySpace, maxKeywords: 2 });

    const processed = processor.process('一 二 三 四 五');

    expect(processed.keywords).toEqual(['一', '二']);
  });

  it('maxKeywords 必须在构造期就是正整数（非法值 fail-fast，不静默取默认）', () => {
    expect(() => new QueryProcessor({ maxKeywords: 0 })).toThrow(LibsError);
    expect(() => new QueryProcessor({ maxKeywords: -1 })).toThrow(LibsError);
  });
});

describe('课 4 · D1 QueryProcessor（filters）', () => {
  it('不传 filters → 空对象（上层不用判空）', () => {
    const processor = new QueryProcessor();

    expect(processor.process('问题').filters).toEqual({});
    expect(processor.process('问题', null).filters).toEqual({});
  });

  it('filters 内容原样透传（本层不解释键的含义）', () => {
    const processor = new QueryProcessor();

    const processed = processor.process('问题', { collection: 'corpus', doc_type: 'pdf' });

    expect(processed.filters).toEqual({ collection: 'corpus', doc_type: 'pdf' });
  });

  it('filters 是**浅拷贝**：改返回的对象不会污染调用方传进来的那份', () => {
    const processor = new QueryProcessor();
    const filters = { collection: 'corpus' };

    const processed = processor.process('问题', filters);
    processed.filters['doc_type'] = 'md';

    expect(filters).toEqual({ collection: 'corpus' });
    expect(processed.filters).not.toBe(filters);
  });

  it('filters 不是键值对（数组 / 字符串 / 数字）→ LibsError（错误消息说清收到了什么）', () => {
    const processor = new QueryProcessor();

    expect(() => processor.process('问题', ['corpus'] as never)).toThrow(LibsError);
    expect(() => processor.process('问题', 'corpus' as never)).toThrow(/filters/);
    expect(() => processor.process('问题', 42 as never)).toThrow(LibsError);
  });

  it('实例可复用：多次 process 互不串味（关键词 / filters 都不共享状态）', () => {
    const processor = new QueryProcessor({ tokenize: bySpace });

    const first = processor.process('alpha beta', { collection: 'a' });
    const second = processor.process('beta gamma');

    expect(first.keywords).toEqual(['alpha', 'beta']);
    expect(second.keywords).toEqual(['beta', 'gamma']);
    expect(second.filters).toEqual({});
  });
});
