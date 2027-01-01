/**
 * C7 · Vision 真机端到端（**门控**：只有设了 RUN_VISION_TESTS=1 才跑）
 *
 * 为什么门控：Vision 是**按图计费**的，而且多数人本地只配了 `llm` 段没配 `vision`。
 * 默认 `pnpm test` 走 FakeVisionLLM 单测；这里只做一件事 —— 验证配置真的能用：
 * 一张 1×1 的 PNG 送进去，能拿回一段非空描述。
 *
 * 跑法（`config/settings.local.yaml` 里加 `vision:` 段，见 config/settings.yaml 模板）：
 *   RUN_VISION_TESTS=1 pnpm exec vitest run tests/integration/vision-model.test.ts
 */
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadSettings } from '@/core/settings';
import { createVisionLLM } from '@/libs/vision/vision_factory';

const enabled = process.env.RUN_VISION_TESTS === '1';

/**
 * 1×1 的 PNG（最小合法图；只为证明「能调通」，不测画质）。
 *
 * ⚠️ 这张图必须能被服务端**严格解码**：早先用的那串（IDAT 的 Adler-32 校验和对不上，
 * 实测 `zlib.decompress` 报 “incorrect data check”）会被 DeepSeek 拒：
 * `400 ... You have uploaded an invalid image. The image data is corrupted or truncated`。
 * 所以这里改成按 PNG 规范（IHDR + IDAT + IEND，逐块 CRC 正确）现算出来的一张。
 */
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM4YWPzHwAFUAJA1CVDXgAAAABJRU5ErkJggg==';

describe.skipIf(!enabled)('C7 · Vision 真机端到端', () => {
  it(
    '一张图 → 非空描述（验证 settings.vision 配对了）',
    async () => {
      const settings = loadSettings(resolve(process.cwd(), 'config/settings.yaml'));
      expect(settings.vision, 'config/settings.local.yaml 里必须有 vision 段').toBeDefined();

      const vision = await createVisionLLM(settings.vision!);

      const response = await vision.caption([
        {
          role: 'user',
          text: '请用一句话描述这张图片。',
          images: [{ mimeType: 'image/png', dataBase64: TINY_PNG_BASE64 }],
        },
      ]);

      expect(response.content.trim().length).toBeGreaterThan(0);
      expect(response.model.length).toBeGreaterThan(0);
    },
    120_000, // 真 API 可能慢，给 2 分钟
  );
});
