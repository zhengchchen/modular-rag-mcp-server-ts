/**
 * A2 · 工程骨架冒烟测试（对应 spec 的 tests/unit/test_smoke_imports.py）
 *
 * 目的：只做「关键模块可被导入 + 必需配置文件可读」的校验，
 * 不测任何业务逻辑。它红了 = 工程骨架有问题，先修骨架。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

describe('A2 · 工程骨架冒烟测试', () => {
  it('核心层与可观测性层的模块可被导入', async () => {
    const settingsModule = await import('@/core/settings');
    const loggerModule = await import('@/observability/logger');

    expect(typeof settingsModule.loadSettings).toBe('function');
    expect(typeof settingsModule.validateSettings).toBe('function');
    expect(typeof loggerModule.getLogger).toBe('function');
  });

  it('config/prompts 下三个 prompt 文件存在且可读', () => {
    const promptFiles = [
      'config/prompts/image_captioning.txt',
      'config/prompts/chunk_refinement.txt',
      'config/prompts/rerank.txt',
    ];

    for (const relativePath of promptFiles) {
      const content = readFileSync(resolve(ROOT, relativePath), 'utf8');
      expect(content.trim().length).toBeGreaterThan(0);
    }
  });

  it('tests/fixtures/sample_documents 下有最小样例文档', () => {
    const sample = readFileSync(
      resolve(ROOT, 'tests/fixtures/sample_documents/sample.md'),
      'utf8',
    );
    expect(sample).toContain('Hybrid Search');
  });
});
