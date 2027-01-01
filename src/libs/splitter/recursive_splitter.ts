/**
 * B7.5 · Recursive Splitter 默认实现（封装 @langchain/textsplitters 的
 * RecursiveCharacterTextSplitter）
 *
 * 为什么用递归字符切分作为默认：
 *  它按「分隔符层级」从粗到细尝试（标题 → 段落 → 换行 → 空格 → 单字符），
 *  在不超过 chunk_size 的前提下尽量落在语义边界上 —— 对 Markdown 特别合适。
 *
 * 我们在 LangChain 之上补了两件事（这也是这个文件存在的意义）：
 *  1. **分隔符表**：用 LangChain 的 markdown 表，并补上 `"\n# "`（它的表从 `## ` 开始，
 *     不含一级标题）；`keepSeparator: true` 让标题留在自己那一段开头。
 *  2. **代码块保护**：LangChain 不知道"围栏里不能切"。做法是切之前把每个
 *     ```...``` 块替换成等长占位符（无分隔符 → 不会被切开），切完再还原。
 *     代价：含代码块的 chunk 可能超过 chunk_size（契约第 3 条的显式例外：
 *     「单个不可再分片段本身就超长」）。
 */
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';

import type { SplitterSettings } from '@/libs/splitter/splitter_factory';
import { BaseSplitter } from '@/libs/splitter/base_splitter';

/** 分隔符优先级：一级标题 → LangChain 的 markdown 表（##/###/####/… → 段落 → 换行 → 空格 → 单字符） */
export const MARKDOWN_SEPARATORS: string[] = [
  '\n# ',
  ...RecursiveCharacterTextSplitter.getSeparatorsForLanguage('markdown'),
];

/** 匹配一个完整的 ``` 围栏块（非贪婪：到最近的闭合围栏为止） */
const FENCED_BLOCK_RE = /```[\s\S]*?```/g;
const PLACEHOLDER_RE = /\u0000CODEBLOCK(\d+)\u0000/g;

/** 把代码围栏块换成占位符（占位符里没有分隔符 → 递归切分不会切到它） */
function protectCodeBlocks(text: string): { masked: string; blocks: string[] } {
  const blocks: string[] = [];
  const masked = text.replace(FENCED_BLOCK_RE, (match) => {
    const index = blocks.length;
    blocks.push(match);
    return `\u0000CODEBLOCK${index}\u0000`;
  });
  return { masked, blocks };
}

/** 切完把占位符还原成原来的代码块文本 */
function restoreCodeBlocks(text: string, blocks: readonly string[]): string {
  return text.replace(PLACEHOLDER_RE, (_match, index: string) => blocks[Number(index)] ?? '');
}

export class RecursiveSplitter extends BaseSplitter {
  readonly strategy = 'recursive';

  private readonly splitter: RecursiveCharacterTextSplitter;

  constructor(cfg: SplitterSettings, separators: string[] = MARKDOWN_SEPARATORS) {
    // 基类构造器统一校验 chunk_size / chunk_overlap（不合法直接抛 LibsError）
    super(cfg.chunk_size, cfg.chunk_overlap);

    this.splitter = new RecursiveCharacterTextSplitter({
      chunkSize: this.chunkSize,
      chunkOverlap: this.chunkOverlap,
      separators,
      keepSeparator: true, // 分隔符（标题）留在后一段的开头，语义不丢
    });
  }

  async splitText(text: string): Promise<string[]> {
    if (this.isEmpty(text)) {
      return [];
    }

    const { masked, blocks } = protectCodeBlocks(text);
    const chunks = await this.splitter.splitText(masked);

    return chunks
      .map((chunk) => restoreCodeBlocks(chunk, blocks).trim())
      .filter((chunk) => chunk !== '');
  }
}

export function createRecursiveSplitter(cfg: SplitterSettings): RecursiveSplitter {
  return new RecursiveSplitter(cfg);
}
