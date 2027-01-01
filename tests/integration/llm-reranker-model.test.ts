/**
 * B7.7 · LLMReranker 真 LLM 端到端（**门控**：只有设了 RUN_LLM_TESTS=1 才跑）
 *
 * 为什么门控：
 *  - 真调一次 LLM 要花钱、要网络、还取决于 model 的随机性 → 不能挂在默认 `pnpm test` 里；
 *  - 默认单测走 Fake LLM（tests/unit/llm-reranker.test.ts），零网络、零费用。
 *
 * 跑法：
 *   RUN_LLM_TESTS=1 pnpm exec vitest run tests/integration/llm-reranker-model.test.ts
 *
 * 前置：`config/settings.yaml` 的 `llm.provider / llm.model / llm.api_key` 要填成可用的值
 * （注意别把真实 key 提交进 git）。
 *
 * 验证的事：真模型能按我们的 prompt + 输出格式说明，返回可被解析的 JSON，
 * 并且**对题的候选排第一** —— 即「prompt 模板 + OUTPUT_FORMAT_HINT」这套东西在真模型上可用。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadSettings } from '@/core/settings';
import { createLLM } from '@/libs/llm/llm_factory';
import { LLMReranker } from '@/libs/reranker/llm_reranker';
import { DEFAULT_RERANK_PROMPT_PATH } from '@/libs/reranker/reranker_factory';

const enabled = process.env.RUN_LLM_TESTS === '1';

describe.skipIf(!enabled)('B7.7 · LLMReranker 真 LLM 端到端', () => {
  it(
    '真模型按 prompt 返回 JSON 并能把相关片段排到第一',
    async () => {
      const settings = loadSettings(resolve(process.cwd(), 'config/settings.yaml'));
      const llm = await createLLM(settings.llm);
      const promptTemplate = readFileSync(DEFAULT_RERANK_PROMPT_PATH, 'utf8');

      const reranker = new LLMReranker({ llm, promptTemplate });

      const results = await reranker.rerank('苹果有什么营养？', [
        { id: 'c1', text: '香蕉的种植需要充足阳光和疏松土壤，通常在热带地区栽培。' },
        { id: 'c2', text: '苹果富含维生素 C 与膳食纤维，其中的果胶有助于肠道健康。' },
        { id: 'c3', text: '汽车发动机的保养周期通常是每 5000 公里更换机油。' },
      ]);

      expect(results).toHaveLength(3);
      expect(results[0]?.candidate.id).toBe('c2');
      for (const result of results) {
        expect(result.score).toBeGreaterThanOrEqual(0);
        expect(result.score).toBeLessThanOrEqual(1);
      }
    },
    120_000, // 真 LLM 可能慢，给 2 分钟
  );
});
