/**
 * 课 3 · 分词口径（C6 高频词 / C9 稀疏编码 / 课 4 的 BM25 查询共用一份）
 *
 * 为什么必须只有一份：BM25 的 tf 是「**词项**出现次数」。如果建索引用一种切法、
 * 查询用另一种切法，两端永远对不上（`知识库` vs `知识` + `库`），表现为「明明有这个词却查不到」——
 * 这是最容易被误判成「索引坏了」的 bug。把口径收成一处，两端天然一致。
 *
 * 为什么用 `Intl.Segmenter`（而不是按空格切、也不是 jieba）：
 *  - 中文没有空格，按空格切等于把整段当一个词 —— 检索直接废掉；
 *  - `Intl.Segmenter('zh', {granularity:'word'})` 是 Node 24 内置 ICU 的词典分词，
 *    **零依赖**（Python 原版用 jieba，JS 侧没有同等的纯 JS 实现；`@node-rs/jieba`
 *    是 Rust 预编译包，要多一个原生依赖，等真需要更高质量时再上）；
 *  - 代价：ICU 词典对新词 / 专业术语的切分不如 jieba 稳，且不同 Node 版本的词典
 *    可能略有差异 —— 所以**测试不锁具体切分结果**，只锁规则（长度、顺序、过滤）。
 *
 * 三条规则（都可覆盖）：
 *  1. 小写化（`MCP` / `mcp` 必须统计到同一个词）；
 *  2. 单字不成词（默认 minLength=2）：中文单字（`的`/`了`）噪声太大；
 *  3. 纯数字丢掉（年份、编号不该进倒排）。
 * 另外默认剔除 `[IMAGE: id]` 占位符：那是给检索侧看的标记，不是语义内容
 * （`image` 和 12 位 hash 串进词表只会污染 BM25 的词频）。
 */
import { stripImagePlaceholders } from '@/core/types';

export interface TokenizeOptions {
  /** 剔除 `[IMAGE: id]` 占位符，默认 true */
  readonly stripPlaceholders?: boolean;
  /** 最短词长（字符数），默认 2（单字丢弃） */
  readonly minLength?: number;
  /** 丢掉纯数字 token，默认 true */
  readonly dropNumeric?: boolean;
}

/** 共享的词典分词器（构造一次复用：Segmenter 的创建有成本） */
const WORD_SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' });

/**
 * 把文本切成词项列表（**保留顺序与重复** —— 去重 / 计数是调用方的事）。
 */
export function tokenize(text: string, options: TokenizeOptions = {}): string[] {
  const { stripPlaceholders = true, minLength = 2, dropNumeric = true } = options;
  const source = stripPlaceholders ? stripImagePlaceholders(text) : text;

  const tokens: string[] = [];
  for (const segment of WORD_SEGMENTER.segment(source)) {
    // isWordLike 为 false 的是标点 / 空白 / 换行 —— 不进词表
    if (segment.isWordLike !== true) {
      continue;
    }
    const token = segment.segment.trim().toLowerCase();
    if (token.length < minLength) {
      continue;
    }
    if (dropNumeric && /^\d+$/.test(token)) {
      continue;
    }
    tokens.push(token);
  }
  return tokens;
}
