/**
 * 课 7 切片 1 · golden test set 的契约与加载（DEV_SPEC H3 L3058~3080）
 *
 * 为什么先钉这一层：golden set 是**唯一的人工标注资产**（spec 4.3 L1206「初期人工标注核心场景」），
 * 它写错了不会报错 —— 只会让指标默默变好看或变难看。所以「什么样的样本才算合法」
 * 必须是 fail-fast 的契约，而不是「大概能读进来就行」。
 *
 * 契约（每条一个用例）：
 *  1. 读仓库夹具 → 3 条样本；缺省的数组字段补成 `[]`（不返回 undefined）；
 *  2. `parseGoldenTestSet` 是**纯函数**（不碰磁盘）→ 默认值归一，测试与 CLI 共用同一份校验；
 *  3. 文件不存在 / 坏 JSON → `GoldenTestSetError`，消息带**路径**（排障第一句话就是「哪个文件」）；
 *  4. 一条样本既没有 `expected_chunk_ids` 也没有 `expected_sources` → 抛错并指出**第几条**；
 *  5. `query` 为空 → 抛错（报告要能定位到具体问题）；
 *  6. `test_cases` 为空 → 抛错（没有样本算不了平均，同 Evaluator 契约 1）；
 *  7. 顶层不是对象 / 缺 `test_cases` → 抛错。
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  GoldenTestSetError,
  loadGoldenTestSet,
  parseGoldenTestSet,
} from '@/core/evaluation/golden_test_set';

const FIXTURE = 'tests/fixtures/golden_test_set.json';

const tempDir = async (): Promise<string> => await mkdtemp(join(tmpdir(), 'rag-golden-test-'));

/** 写一个临时 JSON 文件，返回路径 */
async function writeJson(name: string, content: unknown): Promise<string> {
  const dir = await tempDir();
  const file = join(dir, name);
  await writeFile(file, JSON.stringify(content), 'utf8');
  return file;
}

describe('课 7 切片 1 · golden test set', () => {
  it('读仓库夹具：3 条样本，缺省的数组字段补成空数组', () => {
    const set = loadGoldenTestSet(FIXTURE);

    expect(set.test_cases).toHaveLength(3);
    expect(set.test_cases[1]).toMatchObject({
      query: 'BM25 的 k1 和 b 分别控制什么？',
      expected_chunk_ids: [],
      expected_sources: ['lesson-04.md'],
    });
    expect(set.test_cases[2]?.expected_keywords).toEqual([]);
  });

  it('parseGoldenTestSet 是纯函数：不碰磁盘，只做校验 + 默认值归一', () => {
    const set = parseGoldenTestSet({
      test_cases: [{ query: '只有 chunk id 也可以', expected_chunk_ids: ['a'] }],
    });

    expect(set.test_cases).toEqual([
      {
        query: '只有 chunk id 也可以',
        expected_chunk_ids: ['a'],
        expected_sources: [],
        expected_keywords: [],
      },
    ]);
  });

  it('文件不存在 → GoldenTestSetError，消息里带路径', async () => {
    const dir = await tempDir();
    const missing = join(dir, 'nope.json');

    expect(() => loadGoldenTestSet(missing)).toThrow(GoldenTestSetError);
    expect(() => loadGoldenTestSet(missing)).toThrow(/nope\.json/);
  });

  it('坏 JSON → GoldenTestSetError，并保留 cause（不是裸的 SyntaxError）', async () => {
    const dir = await tempDir();
    const broken = join(dir, 'broken.json');
    await writeFile(broken, '{ "test_cases": [ ', 'utf8');

    expect(() => loadGoldenTestSet(broken)).toThrow(GoldenTestSetError);
    expect(() => loadGoldenTestSet(broken)).toThrow(/不是合法 JSON/);
    try {
      loadGoldenTestSet(broken);
    } catch (error) {
      expect((error as Error).cause).toBeInstanceOf(SyntaxError);
    }
  });

  it('ground truth 全空（既没 chunk id 也没 source）→ 抛错并指出第几条', () => {
    expect(() =>
      parseGoldenTestSet({
        test_cases: [
          { query: 'ok', expected_chunk_ids: ['a'] },
          { query: '没有 ground truth 的样本' },
        ],
      }),
    ).toThrow(/第 1 条/);
  });

  it('query 为空 → 抛错', () => {
    expect(() =>
      parseGoldenTestSet({ test_cases: [{ query: '  ', expected_chunk_ids: ['a'] }] }),
    ).toThrow(GoldenTestSetError);
  });

  it('test_cases 为空数组 → 抛错（没有样本算不了平均）', async () => {
    expect(() => parseGoldenTestSet({ test_cases: [] })).toThrow(/没有测试样本/);

    const file = await writeJson('empty.json', { test_cases: [] });
    expect(() => loadGoldenTestSet(file)).toThrow(GoldenTestSetError);
  });

  it('顶层不是对象 / 缺 test_cases → 抛错', () => {
    expect(() => parseGoldenTestSet([])).toThrow(GoldenTestSetError);
    expect(() => parseGoldenTestSet({})).toThrow(GoldenTestSetError);
  });
});
