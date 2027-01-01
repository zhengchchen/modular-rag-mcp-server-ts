/**
 * B7.8 · CrossEncoderReranker 真模型端到端（**门控**：只有设了 RUN_MODEL_TESTS=1 才跑）
 *
 * 为什么门控：
 *  - 首次运行要从 Hugging Face 下载 ONNX 权重（q8 约 23MB）→ 没网 / 被墙的环境必然失败，
 *    不能挂在默认 `pnpm test` 里拖慢或打断别人；
 *  - 默认单测走**注入 scorer**（tests/unit/cross-encoder-reranker.test.ts），零模型零网络。
 *
 * 跑法（三种，任选其一）：
 *   # 1) 能直连 Hugging Face（有梯子/TUN）
 *   RUN_MODEL_TESTS=1 pnpm exec vitest run tests/integration/cross-encoder-model.test.ts
 *   # 2) 用镜像（HF 直连不通）
 *   RUN_MODEL_TESTS=1 HF_ENDPOINT=https://hf-mirror.com pnpm exec vitest run tests/integration/cross-encoder-model.test.ts
 *   # 3) 完全离线：本仓库已把 q8 权重（23MB，data/ 不入库）放在
 *   #    data/models/Xenova/ms-marco-MiniLM-L-6-v2/，直接指过去即可（实测 112ms 通过）
 *   RUN_MODEL_TESTS=1 CROSS_ENCODER_LOCAL_MODEL_PATH=./data/models pnpm exec vitest run tests/integration/cross-encoder-model.test.ts
 *
 * 干的活：给 3 条候选（1 条对题、2 条跑题）打分，断言**对题的那条排第一**。
 */
import { describe, expect, it } from 'vitest';

import { CrossEncoderReranker } from '@/libs/reranker/cross_encoder_reranker';

const enabled = process.env.RUN_MODEL_TESTS === '1';

describe.skipIf(!enabled)('B7.8 · CrossEncoderReranker 真模型端到端', () => {
  it(
    '相关片段排到第一（真模型 + sigmoid 归一化）',
    async () => {
      const reranker = new CrossEncoderReranker({
        localModelPath: process.env.CROSS_ENCODER_LOCAL_MODEL_PATH,
      });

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
    300_000, // 首次要下载权重，给 5 分钟
  );
});
