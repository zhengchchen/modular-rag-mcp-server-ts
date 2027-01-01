/**
 * B7.5 · Recursive Splitter 默认实现（对应 spec 的 tests/unit/test_recursive_splitter_lib.py）
 *
 * 验收标准（DEV_SPEC B7.5）：
 *  - splitText 能正确处理 Markdown 结构（标题 / 代码块不被打断）
 *
 * 另外把 BaseSplitter 的 4 条契约在这个真实实现上再验一遍：
 *  空输入 → []；每个 chunk 是原文子串；每块 ≤ chunk_size（代码块例外）；
 *  overlap 生效。
 *
 * 说明：涉及「标题开头」「代码块完整」的断言都用 chunk_overlap = 0，
 * 因为 overlap > 0 时下一块的开头是上一块的尾巴，标题会落在块中间（这是重叠的正常现象）。
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_IMAGE_CAPTIONING, DEFAULT_INGESTION_PATHS } from '@/core/settings';
import { RecursiveSplitter } from '@/libs/splitter/recursive_splitter';
import type { SplitterSettings } from '@/libs/splitter/splitter_factory';

function splitterSettings(overrides: Partial<SplitterSettings> = {}): SplitterSettings {
  return {
    chunk_size: 120,
    chunk_overlap: 0,
    splitter: 'recursive',
    batch_size: 100,
    chunk_refiner: { use_llm: false },
    metadata_enricher: { use_llm: false },
    image_captioning: DEFAULT_IMAGE_CAPTIONING, // 课 3 C7（切分用不到，类型要求补齐）
    paths: DEFAULT_INGESTION_PATHS, // 课 3 新增的落盘路径（切分本身用不到，但类型要求补齐）
    ...overrides,
  };
}

/** 一段没有空白的中文长文本（避免 trim 影响断言） */
const LONG_TEXT = Array.from({ length: 30 }, (_, i) => `第${i + 1}句用于验证切分边界。`).join('');

const sumLength = (chunks: readonly string[]): number =>
  chunks.reduce((total, chunk) => total + chunk.length, 0);

describe('B7.5 · RecursiveSplitter 基本契约', () => {
  it('空文本 / 纯空白 → []（契约 1）', async () => {
    const splitter = new RecursiveSplitter(splitterSettings());

    await expect(splitter.splitText('')).resolves.toEqual([]);
    await expect(splitter.splitText('   \n\n\t ')).resolves.toEqual([]);
  });

  it('短文本 → 单个 chunk，内容完整', async () => {
    const splitter = new RecursiveSplitter(splitterSettings());
    const text = '这是一段很短的文本。';

    const chunks = await splitter.splitText(text);

    expect(chunks).toEqual([text]);
  });

  it('长文本 → 切成多块，每块 ≤ chunk_size，且每块都是原文子串（契约 2/3）', async () => {
    const splitter = new RecursiveSplitter(splitterSettings({ chunk_size: 120, chunk_overlap: 0 }));

    const chunks = await splitter.splitText(LONG_TEXT);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(120);
      expect(LONG_TEXT).toContain(chunk); // 不增不删：是原文的连续片段
    }
  });

  it('chunk_overlap 生效：相邻块共享片段，总长度大于无重叠时', async () => {
    const withOverlap = await new RecursiveSplitter(
      splitterSettings({ chunk_size: 120, chunk_overlap: 20 }),
    ).splitText(LONG_TEXT);
    const withoutOverlap = await new RecursiveSplitter(
      splitterSettings({ chunk_size: 120, chunk_overlap: 0 }),
    ).splitText(LONG_TEXT);

    // 重叠 → 同样的原文需要更多字符来装
    expect(sumLength(withOverlap)).toBeGreaterThan(sumLength(withoutOverlap));
    // 而且下一块确实以「上一块的尾巴」开头
    expect(withOverlap[1]?.startsWith(withOverlap[0]?.slice(-20) ?? '')).toBe(true);
  });
});

describe('B7.5 · RecursiveSplitter 的 Markdown 处理', () => {
  it('标题不被切半：块边界落在 `## ` 处，标题留在自己那一段开头', async () => {
    const splitter = new RecursiveSplitter(splitterSettings({ chunk_size: 100, chunk_overlap: 0 }));
    const markdown = [
      '## 第一节',
      '这是第一节的内容。'.repeat(6),
      '',
      '## 第二节',
      '这是第二节的内容。'.repeat(6),
    ].join('\n');

    const chunks = await splitter.splitText(markdown);

    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.startsWith('## 第一节')).toBe(true);
    expect(chunks[1]?.startsWith('## 第二节')).toBe(true);
  });

  it('代码块不被拦腰截断：围栏成对出现，且完整代码块在同一个 chunk 里', async () => {
    const splitter = new RecursiveSplitter(splitterSettings({ chunk_size: 120, chunk_overlap: 0 }));
    const codeLines = Array.from({ length: 20 }, (_, i) => `const line${i} = ${i};`).join('\n');
    const markdown = [
      '## 代码示例',
      '这是说明文字。',
      '```ts',
      codeLines,
      '```',
      '这是结尾说明文字。',
    ].join('\n');

    const chunks = await splitter.splitText(markdown);

    // 每个 chunk 里的 ``` 出现次数必须是偶数（0 次或成对出现 → 没有"单边围栏"）
    for (const chunk of chunks) {
      expect((chunk.split('```').length - 1) % 2).toBe(0);
    }

    // 有一块同时含开头围栏、代码最后一行、闭合围栏 → 代码块完整
    const codeChunk = chunks.find(
      (chunk) => chunk.includes('```ts') && chunk.includes('const line19 = 19;') && chunk.includes('```'),
    );
    expect(codeChunk).toBeDefined();
    // 这一块会超过 chunk_size —— 契约第 3 条的显式例外（不可再分片段本身超长）
    expect((codeChunk ?? '').length).toBeGreaterThan(120);
  });

  it('占位符全部还原：chunk 里不会残留 \\u0000 标记', async () => {
    const splitter = new RecursiveSplitter(splitterSettings({ chunk_size: 120, chunk_overlap: 0 }));
    const markdown = ['开头说明。', '```js', 'console.log(1);', '```', '结尾说明。'].join('\n');

    const chunks = await splitter.splitText(markdown);

    for (const chunk of chunks) {
      expect(chunk).not.toContain('\u0000');
    }
    expect(chunks.join('\n')).toContain('```js');
  });
});
