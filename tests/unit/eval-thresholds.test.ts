/**
 * 课 7 切片 4 · 阈值门控（DEV_SPEC 4.3 L1216 的达标线）
 *
 * spec 原文的「达标线」：检索指标 Hit Rate@K ≥ 90%、MRR ≥ 0.8、NDCG@K ≥ 0.85。
 * 为什么做成一个**纯函数**（`evaluateThresholds`）而不是写死在测试里：
 *  - 调阈值是评估的日常动作（同 `retrieval.k1/b` 的先例）→ 放 `settings.evaluation.thresholds`；
 *  - 门控测试、`pnpm evaluate` CLI、将来 Dashboard 都要拿同一个判定，写两份必然漂移。
 *
 * 三条语义（都在这里钉死）：
 *  1. **`>=` 语义**：刚好等于阈值算达标（阈值是「底线」不是「要超过」）；
 *  2. 阈值表里有、报告里没有的指标 → 进 `missing` 且**整体不通过**：
 *     配了 `ndcg` 阈值却没算 ndcg = 这道闸门根本没关上（不能默认放行）；
 *  3. 报告里有、阈值表里没有的指标（如 `context_precision`）→ 不参与门控（不算失败）。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_EVAL_THRESHOLDS,
  evaluateThresholds,
} from '@/core/evaluation/thresholds';
import { loadSettings } from '@/core/settings';
import { LibsError } from '@/libs/errors';
import type { EvalReport } from '@/libs/evaluator/base_evaluator';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 快速造一份报告：只关心指标名与聚合值 */
function report(backend: string, values: Record<string, number>): EvalReport {
  return {
    backend,
    caseCount: 3,
    metrics: Object.entries(values).map(([metric, value]) => ({
      metric,
      value,
      details: [{ query: 'q', value }],
    })),
  };
}

const TEMPLATE_WITH_THRESHOLDS = `
llm:
  provider: openai
  model: gpt-4o
embedding:
  provider: openai
  model: text-embedding-3-small
vector_store:
  backend: lancedb
  persist_directory: ./data/db/lancedb
retrieval: {}
rerank: {}
evaluation:
  thresholds:
    mrr: 0.7
observability: {}
ingestion: {}
`;

/** 同一份配置，但 evaluation 段留空（验证默认值来源） */
const TEMPLATE_WITHOUT_THRESHOLDS = TEMPLATE_WITH_THRESHOLDS.replace(
  'evaluation:\n  thresholds:\n    mrr: 0.7\n',
  'evaluation: {}\n',
);

function writeTempConfig(yamlContent: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-eval-thresholds-'));
  tempDirs.push(dir);
  const file = join(dir, 'settings.yaml');
  writeFileSync(file, yamlContent, 'utf8');
  return file;
}

describe('课 7 切片 4 · 阈值门控', () => {
  it('全部达标 → passed，且逐项给出 actual / threshold', () => {
    const verdict = evaluateThresholds([report('custom_metrics', { hit_rate: 0.95, mrr: 0.85, ndcg: 0.9 })]);

    expect(verdict.passed).toBe(true);
    expect(verdict.failures).toEqual([]);
    expect(verdict.missing).toEqual([]);
    expect(verdict.checks.map((check) => check.metric)).toEqual(['hit_rate', 'mrr', 'ndcg']);
    expect(verdict.checks[0]).toMatchObject({ metric: 'hit_rate', actual: 0.95, threshold: 0.9 });
  });

  it('一项不达标 → passed=false，failures 只列不达标的那项', () => {
    const verdict = evaluateThresholds([report('custom_metrics', { hit_rate: 0.5, mrr: 0.85, ndcg: 0.9 })]);

    expect(verdict.passed).toBe(false);
    expect(verdict.failures.map((failure) => failure.metric)).toEqual(['hit_rate']);
    expect(verdict.failures[0]).toMatchObject({ actual: 0.5, threshold: 0.9 });
  });

  it('刚好等于阈值算达标（>= 语义）', () => {
    const verdict = evaluateThresholds([report('custom_metrics', { hit_rate: 0.9, mrr: 0.8, ndcg: 0.85 })]);

    expect(verdict.passed).toBe(true);
    expect(verdict.checks.every((check) => check.passed)).toBe(true);
  });

  it('阈值表里有、报告里没有 → 进 missing 且整体不通过（没关上的闸门不能放行）', () => {
    const verdict = evaluateThresholds(
      [report('custom_metrics', { hit_rate: 0.95 })],
      { hit_rate: 0.9, ndcg: 0.85 },
    );

    expect(verdict.passed).toBe(false);
    expect(verdict.missing).toEqual(['ndcg']);
    expect(verdict.failures).toEqual([]);
  });

  it('报告里有、阈值表里没有的指标（context_precision）不参与门控', () => {
    const verdict = evaluateThresholds(
      [report('llm_judge', { context_precision: 0.2 }), report('custom_metrics', { hit_rate: 0.95 })],
      { hit_rate: 0.9 },
    );

    expect(verdict.passed).toBe(true);
    expect(verdict.checks.map((check) => check.metric)).toEqual(['hit_rate']);
    expect(verdict.missing).toEqual([]);
  });

  it('空阈值表 → 不门控（passed=true 且没有任何 check）；不传阈值参数 = 用默认达标线', () => {
    const verdict = evaluateThresholds([report('custom_metrics', { hit_rate: 0 })], {});

    expect(verdict).toMatchObject({ passed: true, failures: [], missing: [] });
    expect(verdict.checks).toEqual([]);

    // 不传 thresholds → 默认 0.9 / 0.8 / 0.85（hit_rate=0 必然不过）
    const withDefaults = evaluateThresholds([
      report('custom_metrics', { hit_rate: 0, mrr: 1, ndcg: 1 }),
    ]);
    expect(withDefaults.passed).toBe(false);
    expect(withDefaults.failures.map((failure) => failure.metric)).toEqual(['hit_rate']);
  });

  it('阈值非法（> 1 或负数）→ LibsError', () => {
    expect(() => evaluateThresholds([], { hit_rate: 1.5 })).toThrow(LibsError);
    expect(() => evaluateThresholds([], { hit_rate: -0.1 })).toThrow(LibsError);
    expect(() => evaluateThresholds([], { hit_rate: Number.NaN })).toThrow(LibsError);
  });

  it('默认阈值 = spec 4.3 L1216 的达标线（0.9 / 0.8 / 0.85）', () => {
    expect(DEFAULT_EVAL_THRESHOLDS).toEqual({ hit_rate: 0.9, mrr: 0.8, ndcg: 0.85 });
  });

  it('settings.evaluation.thresholds：evaluation 留空 → 全默认；只给一项 → 其余仍是默认', () => {
    const defaults = loadSettings(writeTempConfig(TEMPLATE_WITHOUT_THRESHOLDS));
    expect(defaults.evaluation.thresholds).toEqual(DEFAULT_EVAL_THRESHOLDS);

    const partial = loadSettings(writeTempConfig(TEMPLATE_WITH_THRESHOLDS));
    expect(partial.evaluation.thresholds).toEqual({ hit_rate: 0.9, mrr: 0.7, ndcg: 0.85 });
  });

  it('仓库模板配置里 thresholds 是 [0,1] 的数值（模板改了也不会静默变非法）', () => {
    const settings = loadSettings(resolve(process.cwd(), 'config/settings.yaml'));

    for (const value of Object.values(settings.evaluation.thresholds)) {
      expect(typeof value).toBe('number');
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    expect(Object.keys(settings.evaluation.thresholds).sort()).toEqual(['hit_rate', 'mrr', 'ndcg']);
  });
});
