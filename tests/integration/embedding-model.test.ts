/**
 * B7.3 · Embedding 真机端到端（**门控**：只有设了 RUN_EMBEDDING_TESTS=1 才跑）
 *
 * 为什么门控：真调 embedding API 要花钱、要网络；默认 `pnpm test` 走 stub-fetch 单测。
 *
 * 跑法（配置写在 `config/settings.local.yaml` 的 `embedding:` 段）：
 *   RUN_EMBEDDING_TESTS=1 pnpm exec vitest run tests/integration/embedding-model.test.ts
 *
 * 本仓库当前的接法（DEV_SPEC 的枚举只有 openai / azure / ollama，所以用
 * **OpenAI 兼容实现** + `base_url` 指到第三方平台）：
 *   embedding:
 *     provider: openai
 *     model: BAAI/bge-m3                                  # 硅基流动，1024 维
 *     api_key: sk-xxxx
 *     base_url: https://api.siliconflow.cn/v1
 *
 * 验证的事（契约在真机上也成立）：
 *  1. 3 条文本 → 3 条向量，维度一致且 > 0；
 *  2. **语义相近的两条 cosine 更近**（否则说明「向量化」是假的）；
 *  3. 同一段文本跑两次 → **几乎同向**（实测不是逐位一致：元素级抖动 ~3e-4，批次/服务端浮点顺序都会影响）。
 */
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadSettings } from '@/core/settings';
import { createEmbedding } from '@/libs/embedding/embedding_factory';

const enabled = process.env.RUN_EMBEDDING_TESTS === '1';

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

describe.skipIf(!enabled)('B7.3 · Embedding 真机端到端', () => {
  it(
    '3 条文本 → 维度一致；语义相近的 cosine 更近；同文本两次几乎同向',
    async () => {
      const settings = loadSettings(resolve(process.cwd(), 'config/settings.yaml'));
      const embedding = await createEmbedding(settings.embedding);

      const texts = [
        '苹果富含维生素 C 与膳食纤维',
        '苹果的营养价值主要来自维生素和果胶',
        '汽车发动机每 5000 公里需要更换机油',
      ];

      const vectors = await embedding.embed(texts);

      // 1) 条数与维度
      expect(vectors).toHaveLength(texts.length);
      const dim = vectors[0]!.length;
      expect(dim).toBeGreaterThan(0);
      for (const vector of vectors) {
        expect(vector).toHaveLength(dim);
      }

      // 2) 语义相近的更近
      const similar = cosineSimilarity(vectors[0]!, vectors[1]!);
      const unrelated = cosineSimilarity(vectors[0]!, vectors[2]!);
      expect(similar).toBeGreaterThan(unrelated);

      // 3) 稳定性：同一段文本再打一次分
      //    ⚠️ 实测（SiliconFlow / BAAI/bge-m3）：两次调用**不是逐位相同**，
      //    元素级抖动约 3e-4（批次大小、服务端浮点顺序都会影响）。
      //    所以断言「几乎同向」而不是「完全相等」—— 对检索而言同向就够了。
      const again = await embedding.embed([texts[0]!]);
      expect(again).toHaveLength(1);
      const repeatCosine = cosineSimilarity(again[0]!, vectors[0]!);
      expect(repeatCosine).toBeGreaterThan(0.999);
    },
    120_000, // 真 API 可能慢，给 2 分钟
  );
});
