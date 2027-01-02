/**
 * 课 7 切片 1 · golden test set 的契约与加载（DEV_SPEC H3 L3058~3080）
 *
 * golden set 是这个项目里**唯一的人工标注资产**（spec 4.3 L1206「初期人工标注核心场景」）：
 * 它写错了不会报错，只会让指标默默变好看或变难看 —— 所以「什么算合法样本」必须 fail-fast。
 *
 * ── 为什么 ground truth 有「两条轨」而不是只有 chunk id ────────────────────
 * spec H3 L3075 给的格式是 `expected_chunk_ids`；但我们的 chunk id 是
 * `{doc_id}_{index:04d}_{hash8}`（课 3 C4）—— **内容或 chunk_size 一改，id 就变**，
 * 写死 chunk id 的 golden set 等于「调一次 chunk_size，全部样本变红」（那不是回归，是噪音）。
 * 所以再加一条**稳定**轨：`expected_sources`（文件名，来自 chunk metadata 的 source_path）。
 * 判命中时两条轨取并集（见 `tests/fixtures/evaluator.ts` 与后续 `EvalRunner`）：
 *  - chunk id 轨：精确，适合「我就是要这一块」的回归样本；
 *  - source 轨：稳，适合「相关的那篇文档有没有被召回」。
 * 两条轨都空 = 没有标准答案 → 直接抛错（同 Evaluator 契约 3：不猜、不静默给 0 分）。
 *
 * ── 为什么 `loadGoldenTestSet` 是同步的 ────────────────────────────────────
 * 同 `loadSettings(path)`：这是一次性的小 JSON 读取，同步让 CLI / 测试 / 将来的
 * Dashboard 页面都能直接拿到值，不用为「读个 5KB 的 JSON」到处缠 await。
 */
import { readFileSync } from 'node:fs';

import { z } from 'zod';

/** 一条金样本（字段名与 spec H3 L3072~3078 对齐，snake_case） */
export const GoldenTestCaseSchema = z
  .object({
    /**
     * 用户问题。
     * 为什么 `.trim()` 在 `.min(1)` 前面：`'  '` 也是「长度 2」的字符串，
     * 只判 `min(1)` 会让一条空白问题通过校验，然后在报告里变成一个定位不到的样本
     * （同 `BaseEvaluator.validateCases` 的 `query.trim() === ''` 口径）。
     */
    query: z.string().trim().min(1, 'query 不能为空'),
    /** 精确 ground truth：相关 chunk 的 id（会随重新切块而变） */
    expected_chunk_ids: z.array(z.string().min(1)).default([]),
    /** 稳定 ground truth：文件名（source_path 的文件名部分） */
    expected_sources: z.array(z.string().min(1)).default([]),
    /** 可选：命中片段里应当出现的关键词（人工标注的「这段确实相关」的旁证） */
    expected_keywords: z.array(z.string().min(1)).default([]),
  })
  .superRefine((testCase, ctx) => {
    const groundTruthCount = testCase.expected_chunk_ids.length + testCase.expected_sources.length;
    if (groundTruthCount === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['expected_chunk_ids'],
        message:
          '每条样本至少要给 expected_chunk_ids 或 expected_sources 之一（没有标准答案就无法判定命中）',
      });
    }
  });

export type GoldenTestCase = z.infer<typeof GoldenTestCaseSchema>;

/** 整个 golden set（spec H3 L3070 的 `{ "test_cases": [...] }`） */
export const GoldenTestSetSchema = z.object({
  test_cases: z.array(GoldenTestCaseSchema),
});

export type GoldenTestSet = z.infer<typeof GoldenTestSetSchema>;

/**
 * golden set 读不了 / 不合法。
 * 为什么单独一个错误类：调用方（CLI / 评估脚本 / 门控测试）要能把
 * 「**评估数据**有问题」（退出码 2 的配置类错误）与「**检索**失败」（退出码 1）分开。
 */
export class GoldenTestSetError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GoldenTestSetError';
  }
}

/**
 * 把 zod 的 issue 翻成人话。
 * 为什么不用 `error.message`：zod 默认输出是一段 JSON 数组，**看不到第几条样本**；
 * 而人工标注资产最常见的错就是「第 2 条漏了 ground truth」—— 得让它一眼看见。
 */
function formatIssue(issue: { path: readonly PropertyKey[]; message: string }): string {
  const [root, index, ...rest] = issue.path;
  if (root === 'test_cases' && typeof index === 'number') {
    const field = rest.length > 0 ? `.${rest.map(String).join('.')}` : '';
    return `第 ${index} 条样本${field}：${issue.message}`;
  }
  const path = issue.path.length > 0 ? issue.path.map(String).join('.') : '（顶层）';
  return `${path}：${issue.message}`;
}

export interface ParseGoldenTestSetOptions {
  /** 错误消息里的来源（文件路径），便于排障时知道是哪个文件 */
  readonly source?: string;
}

/**
 * 纯函数：校验 + 默认值归一。测试与 CLI 共用同一份（**不碰磁盘**，可单测）。
 * @throws GoldenTestSetError 结构不合法 / 没有任何样本
 */
export function parseGoldenTestSet(
  raw: unknown,
  options: ParseGoldenTestSetOptions = {},
): GoldenTestSet {
  const source = options.source ?? 'golden test set';
  const result = GoldenTestSetSchema.safeParse(raw);
  if (!result.success) {
    const detail = result.error.issues.map(formatIssue).join('；');
    throw new GoldenTestSetError(`${source} 校验失败：${detail}`);
  }
  if (result.data.test_cases.length === 0) {
    // 同 Evaluator 契约 1：没有样本算不了平均 —— 空集评出来的「0 分」是假的
    throw new GoldenTestSetError(
      `${source} 里没有测试样本（test_cases 为空）：无法计算平均指标`,
    );
  }
  return result.data;
}

/**
 * 读 golden test set 文件（JSON）。
 * @throws GoldenTestSetError 读不到 / 不是合法 JSON / 校验失败（cause 保留原始异常）
 */
export function loadGoldenTestSet(path: string): GoldenTestSet {
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch (error) {
    throw new GoldenTestSetError(`读不到 golden test set 文件：${path}`, { cause: error });
  }

  let raw: unknown;
  try {
    raw = JSON.parse(content) as unknown;
  } catch (error) {
    throw new GoldenTestSetError(`golden test set 不是合法 JSON：${path}`, { cause: error });
  }

  return parseGoldenTestSet(raw, { source: path });
}
