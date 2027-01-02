/**
 * 课 7 切片 7 · Recall 回归门控（DEV_SPEC H5 L3096~3103）
 *
 * 只做一件事：**在真实语料上跑一遍 golden set，卡 DEV_SPEC 4.3 L1216 的达标线**
 * （Hit Rate@K ≥ 0.90 / MRR ≥ 0.80 / NDCG@K ≥ 0.85）。阈值读 `settings.evaluation.thresholds`
 * （调参是日常动作，写死在测试里等于每次调阈值都要改测试）。
 *
 * 为什么**必须门控**（默认 skip）：
 *  - 要真 embedding（硅基流动 `BAAI/bge-m3`，花钱且要联网）；
 *  - 依赖仓库里已有的 `data/`（`golden` 集合 = `docs/lessons/*.md` 摄取产物，`data/` 已 gitignore）。
 * 没 ingest 过就没有可评的对象 —— 门控测试不能假装通过（同课 5 的 `RUN_MCP_CORPUS_TESTS`）。
 *
 * 跑法：
 *   pnpm ingest --collection golden --path docs/lessons   # 只需一次（真 embedding，~2s / 93 chunk）
 *   RUN_EVAL_TESTS=1 pnpm exec vitest run tests/e2e/recall.test.ts
 */
import { describe, expect, it } from 'vitest';

import { EvalRunner } from '@/core/evaluation/eval_runner';
import { loadGoldenTestSet } from '@/core/evaluation/golden_test_set';
import { evaluateThresholds } from '@/core/evaluation/thresholds';
import { createQueryEngine } from '@/core/query_engine/query_engine';
import { loadSettings } from '@/core/settings';
import { createEvaluators } from '@/libs/evaluator/evaluator_factory';

/** 真实 golden set（ground truth 只用 expected_sources，文件名稳定） */
const GOLDEN_SET_PATH = 'tests/fixtures/golden_test_set.real.json';
/** 被评的集合（= `docs/lessons/*.md` 的摄取产物） */
const COLLECTION = 'golden';

describe.skipIf(!process.env.RUN_EVAL_TESTS)('课 7 · 真实语料回归门控（Hit@K / MRR / NDCG@K）', () => {
  it('golden 集合上达到 DEV_SPEC 4.3 的达标线（不是「差不多」→ 逐项比阈值）', async () => {
    // 配置层不猜默认路径（loadSettings 必传）：这里就是要读仓库真实配置（含 local 的 embedding 凭据）
    const settings = loadSettings('config/settings.yaml');
    const testSet = loadGoldenTestSet(GOLDEN_SET_PATH);

    const engine = await createQueryEngine(settings);
    const evaluators = await createEvaluators(settings.evaluation, {});

    const runner = new EvalRunner({
      engine,
      evaluators,
      collection: COLLECTION,
      topK: settings.rerank.top_k, // = 5：Hit@5 / MRR@5 / NDCG@5
    });
    const run = await runner.run(testSet);

    // 真机输出打到 stderr（vitest 默认显示 console），便于判断「检索差」还是「样本写得不对」
    const metrics = run.reports
      .flatMap((report) => report.metrics)
      .map((metric) => `${metric.metric}=${metric.value.toFixed(4)}`)
      .join('  ');
    console.error(`[recall] ${run.caseCount} 条样本 @${COLLECTION}: ${metrics}`);
    for (const item of run.perQuery.filter((query) => query.matchedRank !== 1)) {
      console.error(
        `[recall] 未排第 1：${item.query} → rank=${String(item.matchedRank)} 召回=${item.retrievedSources.join(',')}`,
      );
    }

    const verdict = evaluateThresholds(run.reports, settings.evaluation.thresholds);

    // 分别断言：先看「有没有漏算」，再看「哪项没过」，最后看整体
    expect(verdict.missing).toEqual([]);
    expect(verdict.failures).toEqual([]);
    expect(verdict.passed).toBe(true);
  }, 120_000);
});
